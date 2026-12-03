import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  supabaseServer: vi.fn(),
  supabaseAdmin: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ currentUser: mocks.currentUser }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: mocks.supabaseServer }))
vi.mock('@/lib/supabase/admin', () => ({ supabaseAdmin: mocks.supabaseAdmin }))

import { POST as postTaskStatus } from '@/app/api/tasks/[id]/status/route'
import { POST as postArchiveProject } from '@/app/api/projects/[id]/archive/route'
import { PATCH as patchDeveloper } from '@/app/api/developers/[id]/route'
import { POST as postInviteDeveloper } from '@/app/api/developers/invite/route'
import { PATCH as patchProfile } from '@/app/api/profile/route'
import { PATCH as patchCompanySettings } from '@/app/api/settings/company/route'
import { POST as postTimer } from '@/app/api/timer/route'
import { POST as postReport } from '@/app/api/reports/route'
import { POST as postRecord } from '@/app/api/records/route'
import { POST as postAttachment } from '@/app/api/attachments/route'
import { DELETE as deleteAttachment } from '@/app/api/attachments/[id]/route'
import { POST as postAsset } from '@/app/api/assets/route'

const UUID_1 = '11111111-1111-4111-8111-111111111111'
const UUID_2 = '22222222-2222-4222-8222-222222222222'

describe('API route authorization, validation, and integration flows (mocked)', () => {
  beforeEach(() => {
    mocks.currentUser.mockReset()
    mocks.supabaseServer.mockReset()
    mocks.supabaseAdmin.mockReset()
  })

  it('rejects unauthenticated callers with 401 across protected endpoints', async () => {
    mocks.currentUser.mockResolvedValue(null)
    const statusRes = await postTaskStatus(
      new Request('http://localhost/api/tasks/1/status', { method: 'POST', body: JSON.stringify({ status: 'IN_PROGRESS' }) }) as unknown as NextRequest,
      { params: Promise.resolve({ id: UUID_1 }) },
    )
    expect(statusRes.status).toBe(401)

    const profileRes = await patchProfile(
      new Request('http://localhost/api/profile', { method: 'PATCH', body: JSON.stringify({ full_name: 'Test User' }) }) as unknown as NextRequest,
    )
    expect(profileRes.status).toBe(401)
  })

  it('prevents developers from calling Admin-only endpoints (403)', async () => {
    mocks.currentUser.mockResolvedValue({ id: UUID_2, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })

    const archiveRes = await postArchiveProject(
      new Request('http://localhost', { method: 'POST', body: '{}' }) as unknown as NextRequest,
      { params: Promise.resolve({ id: UUID_1 }) },
    )
    expect(archiveRes.status).toBe(403)

    const companyRes = await patchCompanySettings(
      new Request('http://localhost', { method: 'PATCH', body: JSON.stringify({ name: 'Acme' }) }) as unknown as NextRequest,
    )
    expect(companyRes.status).toBe(403)

    const devEditRes = await patchDeveloper(
      new Request('http://localhost', { method: 'PATCH', body: JSON.stringify({ full_name: 'Hack' }) }) as unknown as NextRequest,
      { params: Promise.resolve({ id: UUID_2 }) },
    )
    expect(devEditRes.status).toBe(403)

    const taskApproveRes = await postTaskStatus(
      new Request('http://localhost', { method: 'POST', body: JSON.stringify({ status: 'APPROVED' }) }) as unknown as NextRequest,
      { params: Promise.resolve({ id: UUID_1 }) },
    )
    expect(taskApproveRes.status).toBe(403)
  })

  it('allows assigned developers to start tasks via developer_update_task_status RPC', async () => {
    mocks.currentUser.mockResolvedValue({ id: UUID_2, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })
    const rpc = vi.fn().mockResolvedValue({ data: 'IN_PROGRESS', error: null })
    mocks.supabaseServer.mockResolvedValue({ rpc })

    const res = await postTaskStatus(
      new Request('http://localhost', { method: 'POST', body: JSON.stringify({ status: 'IN_PROGRESS' }) }) as unknown as NextRequest,
      { params: Promise.resolve({ id: UUID_1 }) },
    )
    expect(res.status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('developer_update_task_status', { p_task_id: UUID_1, p_status: 'IN_PROGRESS' })
  })

  it('blocks duplicate email invitations with 409 before contacting Auth Admin', async () => {
    mocks.currentUser.mockResolvedValue({ id: UUID_1, email: 'admin@example.com', name: 'Admin', role: 'ADMIN' })
    mocks.supabaseAdmin.mockReturnValue({
      from: () => ({
        select: () => ({
          ilike: () => ({
            limit: () => ({
              maybeSingle: async () => ({ data: { id: UUID_2, status: 'ACTIVE', role: 'DEVELOPER' }, error: null }),
            }),
          }),
        }),
      }),
    })

    const res = await postInviteDeveloper(
      new Request('http://localhost', {
        method: 'POST',
        body: JSON.stringify({ name: 'Existing Dev', email: 'dev@example.com' }),
      }) as unknown as NextRequest,
    )
    expect(res.status).toBe(409)
  })

  it('supports DISCARD action on active timers for developers', async () => {
    mocks.currentUser.mockResolvedValue({ id: UUID_2, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })
    const rpc = vi.fn().mockResolvedValue({ data: { discarded: true }, error: null })
    mocks.supabaseServer.mockResolvedValue({ rpc })

    const res = await postTimer(
      new Request('http://localhost', { method: 'POST', body: JSON.stringify({ action: 'DISCARD' }) }) as unknown as NextRequest,
    )
    expect(res.status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('timer_action', { p_action: 'DISCARD', p_task_id: null, p_notes: '' })
  })

  it('maps overlapping time entries (23P01) to HTTP 409 with a clear message', async () => {
    mocks.currentUser.mockResolvedValue({ id: UUID_2, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })
    mocks.supabaseServer.mockResolvedValue({
      from: () => ({
        insert: () => ({
          select: () => ({
            single: async () => ({ data: null, error: { code: '23P01', message: 'conflicting key value violates exclusion constraint "no_overlapping_time"' } }),
          }),
        }),
      }),
    })

    const res = await postRecord(
      new Request('http://localhost', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'time_entries',
          values: {
            task_id: UUID_1,
            work_date: '2026-12-03',
            started_at: '2026-12-03T10:00',
            ended_at: '2026-12-03T11:30',
            notes: 'API integration work',
          },
        }),
      }) as unknown as NextRequest,
    )
    expect(res.status).toBe(409)
    await expect(res.json()).resolves.toMatchObject({
      error: '23P01: Time entry overlaps an existing recorded time entry.',
    })
  })

  it('rejects invalid reporting periods like 2026-13', async () => {
    mocks.currentUser.mockResolvedValue({ id: UUID_1, email: 'admin@example.com', name: 'Admin', role: 'ADMIN' })
    const res = await postReport(
      new Request('http://localhost', {
        method: 'POST',
        body: JSON.stringify({ client_id: UUID_1, period: '2026-13', notes: '' }),
      }) as unknown as NextRequest,
    )
    expect(res.status).toBe(400)
  })

  it('validates IANA timezones in company settings and allows Admin save', async () => {
    mocks.currentUser.mockResolvedValue({ id: UUID_1, email: 'admin@example.com', name: 'Admin', role: 'ADMIN' })
    const badTz = await patchCompanySettings(
      new Request('http://localhost', {
        method: 'PATCH',
        body: JSON.stringify({ name: 'DevFlow', timezone: 'Mars/Phobos', date_format: 'MMM d, yyyy' }),
      }) as unknown as NextRequest,
    )
    expect(badTz.status).toBe(400)

    const upsert = vi.fn().mockReturnValue({
      select: () => ({
        single: async () => ({ data: { id: true, name: 'DevFlow Agency' }, error: null }),
      }),
    })
    mocks.supabaseServer.mockResolvedValue({ from: () => ({ upsert }) })

    const okRes = await patchCompanySettings(
      new Request('http://localhost', {
        method: 'PATCH',
        body: JSON.stringify({ name: 'DevFlow Agency', timezone: 'Asia/Dhaka', date_format: 'MMM d, yyyy' }),
      }) as unknown as NextRequest,
    )
    expect(okRes.status).toBe(200)
    expect(upsert).toHaveBeenCalled()
  })

  it('strips/never forwards role on self-profile PATCH', async () => {
    mocks.currentUser.mockResolvedValue({ id: UUID_2, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })
    const update = vi.fn().mockReturnValue({
      eq: () => ({
        select: () => ({
          single: async () => ({ data: { id: UUID_2, full_name: 'Dev Updated' }, error: null }),
        }),
      }),
    })
    mocks.supabaseServer.mockResolvedValue({ from: () => ({ update }) })

    const res = await patchProfile(
      new Request('http://localhost', {
        method: 'PATCH',
        body: JSON.stringify({ full_name: 'Dev Updated', role: 'ADMIN', status: 'ACTIVE', skills: ['SQL'] }),
      }) as unknown as NextRequest,
    )
    expect(res.status).toBe(200)
    const passedPayload = update.mock.calls[0]?.[0] as Record<string, unknown>
    expect(passedPayload).not.toHaveProperty('role')
    expect(passedPayload).not.toHaveProperty('status')
    expect(passedPayload).toEqual({
      full_name: 'Dev Updated',
      phone: null,
      job_title: null,
      skills: ['SQL'],
    })
  })

  it('prevents Admin from uploading work attachments as a developer and prevents non-Admin logo uploads', async () => {
    mocks.currentUser.mockResolvedValue({ id: UUID_1, email: 'admin@example.com', name: 'Admin', role: 'ADMIN' })
    const attForm = new FormData()
    attForm.append('parentKind', 'submissions')
    attForm.append('parentId', UUID_2)
    attForm.append('file', new File(['hello'], 'proof.txt', { type: 'text/plain' }))
    const attRes = await postAttachment(new Request('http://localhost', { method: 'POST', body: attForm }) as unknown as NextRequest)
    expect(attRes.status).toBe(403)

    mocks.currentUser.mockResolvedValue({ id: UUID_2, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })
    const logoForm = new FormData()
    logoForm.append('kind', 'logo')
    logoForm.append('file', new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'logo.png', { type: 'image/png' }))
    const logoRes = await postAsset(new Request('http://localhost', { method: 'POST', body: logoForm }) as unknown as NextRequest)
    expect(logoRes.status).toBe(403)
  })

  it('removes DB attachment row before removing storage object on DELETE /api/attachments/[id]', async () => {
    mocks.currentUser.mockResolvedValue({ id: UUID_2, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })
    const remove = vi.fn().mockResolvedValue({ error: null })
    mocks.supabaseServer.mockResolvedValue({
      from: () => ({
        delete: () => ({
          eq: () => ({
            select: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
        }),
      }),
      storage: { from: () => ({ remove }) },
    })

    const res = await deleteAttachment(new Request('http://localhost', { method: 'DELETE' }) as unknown as NextRequest, {
      params: Promise.resolve({ id: UUID_1 }),
    })
    expect(res.status).toBe(404)
    expect(remove).not.toHaveBeenCalled()
  })
})
