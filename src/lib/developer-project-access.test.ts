import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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

import { developerPages } from '@/config/pages'
import { POST as postRecord, PATCH as patchRecord } from '@/app/api/records/route'
import { POST as postTaskStatus } from '@/app/api/tasks/[id]/status/route'
import { GET as getProjectReport } from '@/app/api/projects/[id]/report/route'
import { POST as postArchiveProject } from '@/app/api/projects/[id]/archive/route'
import { POST as postArchiveClient } from '@/app/api/clients/[id]/archive/route'
import { POST as postVerify } from '@/app/api/verify/route'
import { POST as postReport } from '@/app/api/reports/route'
import { GET as getClientReportPdf } from '@/app/api/reports/[id]/pdf/route'
import { POST as postInviteDeveloper } from '@/app/api/developers/invite/route'
import { PATCH as patchCompanySettings } from '@/app/api/settings/company/route'
import { DELETE as deleteCredential } from '@/app/api/projects/[id]/vault/credentials/[credentialId]/route'
import { DELETE as deleteLink } from '@/app/api/projects/[id]/vault/links/[linkId]/route'

const PROJECT_A = '11111111-1111-4111-8111-111111111111'
const PROJECT_B = '22222222-2222-4222-8222-222222222222'
const CLIENT_ID = '33333333-3333-4333-8333-333333333333'
const TASK_ID = '44444444-4444-4444-8444-444444444444'
const CRED_ID = '55555555-5555-4555-8555-555555555555'
const LINK_ID = '66666666-6666-4666-8666-666666666666'
const DEV_ID = '77777777-7777-4777-8777-777777777777'
const OTHER_DEV_ID = '88888888-8888-4888-8888-888888888888'

function makeReq(url: string, init?: RequestInit): NextRequest {
  const req = new Request(url, init) as NextRequest
  Object.defineProperty(req, 'nextUrl', { value: new URL(url) })
  return req
}

describe('Developer Full Project-Level Access & Admin Restrictions', () => {
  beforeEach(() => {
    mocks.currentUser.mockReset()
    mocks.supabaseServer.mockReset()
    mocks.supabaseAdmin.mockReset()
  })

  it('allows developers to create & edit tasks and update working statuses inside assigned projects', async () => {
    mocks.currentUser.mockResolvedValue({ id: DEV_ID, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })
    const rpc = vi.fn().mockImplementation(async (name: string) => {
      if (name === 'create_task') return { data: TASK_ID, error: null }
      if (name === 'update_task_assignments') return { data: null, error: null }
      if (name === 'developer_update_task_status') return { data: 'SUBMITTED_FOR_REVIEW', error: null }
      return { data: null, error: null }
    })
    let updatedPayload: Record<string, unknown> | null = null

    mocks.supabaseServer.mockResolvedValue({
      rpc,
      from: (table: string) => {
        if (table === 'tasks') {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: { id: TASK_ID, project_id: PROJECT_A, status: 'IN_PROGRESS' },
                  error: null,
                }),
              }),
            }),
            update: (values: Record<string, unknown>) => {
              updatedPayload = values
              return {
                eq: () => ({
                  select: () => ({
                    maybeSingle: async () => ({ data: { id: TASK_ID }, error: null }),
                  }),
                }),
              }
            },
          }
        }
        if (table === 'task_assignments') {
          return { select: () => ({ eq: async () => ({ data: [], error: null }) }) }
        }
        return {}
      },
    })

    // 0. Developers can never assign developers (to themselves or others) on create or edit
    const selfAssignRes = await postRecord(
      makeReq('http://localhost:3000/api/records', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'tasks',
          values: {
            title: 'Self assigned task',
            description: 'Developers cannot assign themselves',
            project_id: PROJECT_A,
            assigned_developer_ids: [DEV_ID],
            priority: 'HIGH',
            estimated_hours: 1,
          },
        }),
      }),
    )
    expect(selfAssignRes.status).toBe(403)
    expect(rpc).not.toHaveBeenCalled()

    const reassignRes = await patchRecord(
      makeReq('http://localhost:3000/api/records', {
        method: 'PATCH',
        body: JSON.stringify({
          kind: 'tasks',
          id: TASK_ID,
          values: {
            title: 'Reassign attempt',
            description: 'Developers cannot reassign tasks',
            project_id: PROJECT_A,
            assigned_developer_ids: [OTHER_DEV_ID],
            priority: 'HIGH',
            estimated_hours: 1,
          },
        }),
      }),
    )
    expect(reassignRes.status).toBe(403)
    expect(rpc).not.toHaveBeenCalled()

    // 1. Create task in assigned project
    const createRes = await postRecord(
      makeReq('http://localhost:3000/api/records', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'tasks',
          values: {
            title: 'Implement OAuth callback',
            description: 'Add PKCE exchange handling and unit tests',
            project_id: PROJECT_A,
            priority: 'HIGH',
            estimated_hours: 4,
          },
        }),
      }),
    )
    expect(createRes.status).toBe(200)
    expect(rpc).toHaveBeenCalledWith(
      'create_task',
      expect.objectContaining({
        p_payload: expect.objectContaining({ project_id: PROJECT_A, assigned_developer_ids: [] }),
      }),
    )

    // 2. Edit task in assigned project (project_id stripped so task cannot be moved)
    const editRes = await patchRecord(
      makeReq('http://localhost:3000/api/records', {
        method: 'PATCH',
        body: JSON.stringify({
          kind: 'tasks',
          id: TASK_ID,
          values: {
            title: 'Implement OAuth callback v2',
            description: 'Updated acceptance criteria and unit tests',
            project_id: PROJECT_A,
            assigned_developer_ids: [],
            priority: 'URGENT',
            status: 'SUBMITTED_FOR_REVIEW',
            estimated_hours: 5,
          },
        }),
      }),
    )
    expect(editRes.status).toBe(200)
    expect(updatedPayload).not.toHaveProperty('project_id')
    // Developers never touch task assignments (Admin-only workflow).
    expect(rpc).not.toHaveBeenCalledWith('update_task_assignments', expect.anything())

    // 3. Move task status across all developer working statuses
    for (const status of ['BACKLOG', 'ASSIGNED', 'IN_PROGRESS', 'SUBMITTED_FOR_REVIEW', 'REVISION_REQUIRED']) {
      const stRes = await postTaskStatus(
        makeReq(`http://localhost:3000/api/tasks/${TASK_ID}/status`, {
          method: 'POST',
          body: JSON.stringify({ status }),
        }),
        { params: Promise.resolve({ id: TASK_ID }) },
      )
      expect(stRes.status).toBe(200)
    }
  })

  it('allows developers to update working project fields on assigned projects while locking client_id, code, and CANCELLED', async () => {
    mocks.currentUser.mockResolvedValue({ id: DEV_ID, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })
    let savedProjectUpdate: Record<string, unknown> | null = null

    mocks.supabaseServer.mockResolvedValue({
      from: (table: string) => {
        if (table === 'projects') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: PROJECT_A, client_id: CLIENT_ID, code: 'ALP', status: 'ACTIVE' },
                  error: null,
                }),
              }),
            }),
            update: (values: Record<string, unknown>) => {
              savedProjectUpdate = values
              return {
                eq: () => ({
                  select: () => ({
                    maybeSingle: async () => ({ data: { id: PROJECT_A }, error: null }),
                  }),
                }),
              }
            },
          }
        }
        return {}
      },
    })

    const okRes = await patchRecord(
      makeReq('http://localhost:3000/api/records', {
        method: 'PATCH',
        body: JSON.stringify({
          kind: 'projects',
          id: PROJECT_A,
          values: {
            name: 'Alpha Platform',
            code: 'TAMPERED',
            client_id: CLIENT_ID,
            description: 'Updated milestone notes',
            type: 'Web App',
            status: 'ACTIVE',
            priority: 'HIGH',
            notes: 'Sprint 4 underway',
          },
        }),
      }),
    )
    expect(okRes.status).toBe(200)
    expect(savedProjectUpdate).not.toHaveProperty('code')
    expect(savedProjectUpdate).not.toHaveProperty('client_id')

    // Attempting to cancel a project must return 403
    const cancelRes = await patchRecord(
      makeReq('http://localhost:3000/api/records', {
        method: 'PATCH',
        body: JSON.stringify({
          kind: 'projects',
          id: PROJECT_A,
          values: {
            name: 'Alpha Platform',
            code: 'ALP',
            client_id: CLIENT_ID,
            type: 'Web App',
            status: 'CANCELLED',
            priority: 'HIGH',
          },
        }),
      }),
    )
    expect(cancelRes.status).toBe(403)
  })

  it('allows assigned developers to delete teammate-created project credentials and links (with audit log)', async () => {
    mocks.currentUser.mockResolvedValue({ id: DEV_ID, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })
    const auditInsert = vi.fn().mockResolvedValue({ error: null })

    mocks.supabaseServer.mockResolvedValue({
      from: (table: string) => {
        if (table === 'projects') {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: PROJECT_A, name: 'Alpha', code: 'ALP', status: 'ACTIVE' }, error: null }) }) }) }
        }
        if (table === 'project_credentials') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { id: CRED_ID, name: 'Legacy Key', category: 'API Keys', created_by: OTHER_DEV_ID }, error: null }),
                }),
              }),
            }),
            delete: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
          }
        }
        if (table === 'project_links') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({ data: { id: LINK_ID, name: 'Old Docs', category: 'Documentation', created_by: OTHER_DEV_ID }, error: null }),
                }),
              }),
            }),
            delete: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
          }
        }
        if (table === 'project_resource_activity') return { insert: auditInsert }
        return {}
      },
    })

    const delCredRes = await deleteCredential(
      makeReq(`http://localhost:3000/api/projects/${PROJECT_A}/vault/credentials/${CRED_ID}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: PROJECT_A, credentialId: CRED_ID }) },
    )
    expect(delCredRes.status).toBe(200)

    const delLinkRes = await deleteLink(
      makeReq(`http://localhost:3000/api/projects/${PROJECT_A}/vault/links/${LINK_ID}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id: PROJECT_A, linkId: LINK_ID }) },
    )
    expect(delLinkRes.status).toBe(200)
    expect(auditInsert).toHaveBeenCalledTimes(2)
  })

  it('serves project-scoped JSON and PDF reports to assigned developers and blocks unassigned developers (403)', async () => {
    mocks.currentUser.mockResolvedValue({ id: DEV_ID, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })

    // Unassigned project returns 403
    mocks.supabaseServer.mockResolvedValueOnce({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
    })
    const forbiddenReport = await getProjectReport(
      makeReq(`http://localhost:3000/api/projects/${PROJECT_B}/report`),
      { params: Promise.resolve({ id: PROJECT_B }) },
    )
    expect(forbiddenReport.status).toBe(403)

    // Assigned project returns JSON and valid PDF bytes
    const mockAssignedDb = {
      storage: { from: () => ({ download: async () => ({ data: null, error: null }) }) },
      from: (table: string) => {
        if (table === 'projects') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: PROJECT_A, name: 'Alpha', code: 'ALP', type: 'Web', status: 'ACTIVE', priority: 'HIGH', start_date: null, due_date: null, clients: { name: 'Acme', company_name: 'Acme Corp' } },
                  error: null,
                }),
              }),
            }),
          }
        }
        if (table === 'tasks') {
          return {
            select: () => ({
              eq: () => ({
                limit: async () => ({
                  data: [{ id: TASK_ID, title: 'API Auth', status: 'APPROVED', priority: 'HIGH', deadline: null, estimated_hours: 4 }],
                  error: null,
                }),
              }),
            }),
          }
        }
        if (table === 'completed_work') {
          return {
            select: () => ({
              eq: () => ({
                order: () => ({
                  limit: async () => ({ data: [], error: null }),
                }),
              }),
            }),
          }
        }
        if (table === 'submissions') {
          return {
            select: () => ({
              in: () => ({
                order: () => ({
                  limit: async () => ({
                    data: [{ id: 's1', task_id: TASK_ID, title: 'Done API Auth', description: 'Implemented auth', work_date: '2026-12-03', hours: 3.5, status: 'APPROVED', profiles: { full_name: 'Dev' } }],
                    error: null,
                  }),
                }),
              }),
            }),
          }
        }
        if (table === 'time_entries') {
          return {
            select: () => ({
              in: () => ({
                limit: async () => ({
                  data: [{ id: 'te1', task_id: TASK_ID, work_date: '2026-12-03', duration_minutes: 180, source: 'TIMER', developer_id: DEV_ID }],
                  error: null,
                }),
              }),
            }),
          }
        }
        if (table === 'company_settings') {
          return { select: () => ({ limit: () => ({ maybeSingle: async () => ({ data: { name: 'DevFlow' }, error: null }) }) }) }
        }
        return {}
      },
    }

    mocks.supabaseServer.mockResolvedValue(mockAssignedDb)
    const jsonRes = await getProjectReport(
      makeReq(`http://localhost:3000/api/projects/${PROJECT_A}/report?period=2026-12`),
      { params: Promise.resolve({ id: PROJECT_A }) },
    )
    expect(jsonRes.status).toBe(200)
    const payload = await jsonRes.json()
    expect(payload.summary.completion_pct).toBe(100)
    expect(payload.summary.approved_hours).toBe(3.5)
    expect(payload.summary.logged_hours).toBe(3)

    const pdfRes = await getProjectReport(
      makeReq(`http://localhost:3000/api/projects/${PROJECT_A}/report?format=pdf&period=2026-12`),
      { params: Promise.resolve({ id: PROJECT_A }) },
    )
    expect(pdfRes.status).toBe(200)
    expect(pdfRes.headers.get('content-type')).toBe('application/pdf')
    const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer())
    expect(new TextDecoder().decode(pdfBytes.slice(0, 4))).toBe('%PDF')
  })

  it('strictly blocks developers from ALL Admin-only endpoints and unassigned project mutations (403)', async () => {
    mocks.currentUser.mockResolvedValue({ id: DEV_ID, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' })
    mocks.supabaseServer.mockResolvedValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
            single: async () => ({ data: null, error: { code: 'PGRST116', message: 'not found' } }),
          }),
        }),
      }),
    })

    // Global project/client creation blocked
    expect(
      (await postRecord(makeReq('http://localhost/api/records', { method: 'POST', body: JSON.stringify({ kind: 'projects', values: {} }) }))).status,
    ).toBe(403)
    expect(
      (await postRecord(makeReq('http://localhost/api/records', { method: 'POST', body: JSON.stringify({ kind: 'clients', values: {} }) }))).status,
    ).toBe(403)
    expect(
      (await patchRecord(makeReq('http://localhost/api/records', { method: 'PATCH', body: JSON.stringify({ kind: 'clients', id: CLIENT_ID, values: {} }) }))).status,
    ).toBe(403)

    // Editing an unassigned project or unassigned task returns 403
    expect(
      (
        await patchRecord(
          makeReq('http://localhost/api/records', {
            method: 'PATCH',
            body: JSON.stringify({
              kind: 'projects',
              id: PROJECT_B,
              values: { name: 'Secret', code: 'SEC', client_id: CLIENT_ID, type: 'Web', status: 'ACTIVE', priority: 'LOW' },
            }),
          }),
        )
      ).status,
    ).toBe(403)

    // Approving or cancelling tasks blocked
    for (const status of ['APPROVED', 'CANCELLED']) {
      expect(
        (
          await postTaskStatus(
            makeReq(`http://localhost/api/tasks/${TASK_ID}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
            { params: Promise.resolve({ id: TASK_ID }) },
          )
        ).status,
      ).toBe(403)
    }

    // Archiving clients/projects, invitations, company settings, verifications, client-wide reports blocked
    expect((await postArchiveProject(makeReq('http://localhost', { method: 'POST', body: '{}' }), { params: Promise.resolve({ id: PROJECT_A }) })).status).toBe(403)
    expect((await postArchiveClient(makeReq('http://localhost', { method: 'POST', body: '{}' }), { params: Promise.resolve({ id: CLIENT_ID }) })).status).toBe(403)
    expect((await postInviteDeveloper(makeReq('http://localhost', { method: 'POST', body: JSON.stringify({ name: 'X', email: 'x@example.com' }) }))).status).toBe(403)
    expect((await patchCompanySettings(makeReq('http://localhost', { method: 'PATCH', body: JSON.stringify({ name: 'X' }) }))).status).toBe(403)
    expect((await postVerify(makeReq('http://localhost', { method: 'POST', body: JSON.stringify({ kind: 'submissions', id: TASK_ID, status: 'APPROVED' }) }))).status).toBe(403)
    expect((await postReport(makeReq('http://localhost', { method: 'POST', body: JSON.stringify({ client_id: CLIENT_ID, period: '2026-12' }) }))).status).toBe(403)
    expect((await getClientReportPdf(makeReq('http://localhost'), { params: Promise.resolve({ id: TASK_ID }) })).status).toBe(403)
  })

  it('verifies SQL RLS migration enforces project scoping and prevents outside-developer assignment escalation', () => {
    const sql = readFileSync(
      join(process.cwd(), 'supabase', 'migrations', '20261203161927_developer_full_project_access.sql'),
      'utf8',
    )
      .split(/\r?\n/)
      .map(line => line.replace(/--.*$/, ''))
      .join('\n')
      .toLowerCase()

    expect(sql).not.toContain('grant all')
    expect(sql).toContain('create or replace function public.can_access_task(p_task_id uuid)')
    expect(sql).toContain('create or replace function public.can_view_project_profile(p_profile_id uuid)')
    expect(sql).toContain('create or replace function public.protect_project_admin_fields()')
    expect(sql).toContain('create or replace function public.protect_task_admin_fields()')
    expect(sql).toContain('developers can only assign tasks to existing project team members')
    expect(sql).toContain('create policy projects_dev_update on public.projects')
    expect(sql).toContain('create policy tasks_dev_update on public.tasks')
    expect(sql).toContain('create policy project_members_dev_read on public.project_members')
    expect(sql).toContain('create policy completed_dev_insert on public.completed_work')
    expect(sql).toContain('objects.name')
    expect(sql).not.toContain('insufficient_privilege')
  })

  it('exposes full project modules in developer navigation and removes artificial vault role lockouts in UI', () => {
    expect(developerPages.projects).toBeDefined()
    expect(developerPages['my-tasks']?.create).toBe(true)
    expect(developerPages['task-board']).toBeDefined()

    const envPanel = readFileSync(join(process.cwd(), 'src', 'components', 'vault', 'env-vars-panel.tsx'), 'utf8')
    expect(envPanel).not.toContain('Production secrets require Admin access')
    expect(envPanel).not.toContain("userRole === 'ADMIN' || !isProductionEnvironment")
  })
})
