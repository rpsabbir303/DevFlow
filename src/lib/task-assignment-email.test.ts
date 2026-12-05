import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({ currentUser: vi.fn(), supabaseServer: vi.fn(), sendSmtpMail: vi.fn() }))
vi.mock('@/lib/auth', () => ({ currentUser: mocks.currentUser }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: mocks.supabaseServer }))
vi.mock('@/lib/smtp-mailer', () => ({ sendSmtpMail: mocks.sendSmtpMail }))

import { PATCH as editRecord, POST as createRecord } from '@/app/api/records/route'
import { PUT as replaceAssignees } from '@/app/api/tasks/[id]/assignees/route'
import { addedAssigneeIds } from './task-assignment-email'
import { taskDisplayId } from './task-id'

const taskId = '11111111-1111-4111-8111-111111111111'
const developerA = '22222222-2222-4222-8222-222222222222'
const developerB = '33333333-3333-4333-8333-333333333333'
const projectId = '44444444-4444-4444-8444-444444444444'
const admin = { id: '55555555-5555-4555-8555-555555555555', role: 'ADMIN', name: 'Ayesha Admin' }

function database(initial: string[] = []) {
  let assignees = [...initial]
  const db = {
    rpc: vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === 'update_task_assignments') assignees = args.p_developer_ids as string[]
      return { data: name === 'create_task' ? taskId : null, error: null }
    }),
    from: (table: string) => ({
      update: () => ({ eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: { id: taskId }, error: null }) }) }) }),
      select: () => ({
        eq: () => ({
          then: (resolve: (value: unknown) => void) => resolve({ data: assignees.map(developer_id => ({ developer_id })), error: null }),
          single: async () => ({ data: table === 'tasks' ? { id: taskId, title: 'Build API', project_id: projectId, priority: 'HIGH', status: 'ASSIGNED', deadline: '2026-12-20' } : { name: 'Alpha' }, error: null }),
        }),
        in: async () => ({ data: [developerA, developerB].map(id => ({ id, role: 'DEVELOPER', full_name: id === developerA ? 'Ayesha Developer' : 'Bashir Developer', email: `${id === developerA ? 'a' : 'b'}@example.com` })), error: null }),
      }),
    }),
  }
  return db
}

const request = (method: string, body: unknown) => new Request('http://localhost:3000/api/tasks', {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}) as NextRequest

describe('task assignment email', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.currentUser.mockResolvedValue(admin)
    mocks.sendSmtpMail.mockResolvedValue(undefined)
    process.env.NEXT_PUBLIC_SITE_URL = 'https://devflow.example.com'
  })

  it('encodes the complete UUID into a stable unique shorter display ID', () => {
    expect(taskDisplayId(taskId)).toMatch(/^TSK-[0-9A-Z]{25}$/)
    expect(taskDisplayId(taskId)).toBe(taskDisplayId(taskId))
    expect(taskDisplayId(taskId)).not.toBe(taskDisplayId(developerA))
    expect(addedAssigneeIds([developerA], [developerA, developerB, developerB])).toEqual([developerB])
  })

  it('emails a developer on initial task assignment with task details', async () => {
    const db = database()
    mocks.supabaseServer.mockResolvedValue(db)
    const response = await createRecord(request('POST', { kind: 'tasks', values: {
      title: 'Build API', description: 'Implement the endpoint', project_id: projectId,
      assigned_developer_ids: [developerA], priority: 'HIGH', status: 'ASSIGNED',
      estimated_hours: 4, deadline: '2026-12-20',
    } }))
    expect(response.status).toBe(200)
    expect(mocks.sendSmtpMail).toHaveBeenCalledTimes(1)
    expect(mocks.sendSmtpMail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'a@example.com',
      html: expect.stringContaining(`https://devflow.example.com/developer/my-tasks/${taskId}`),
      text: expect.stringContaining(`Task ID: ${taskDisplayId(taskId)}`),
    }))
    const email = mocks.sendSmtpMail.mock.calls[0][0]
    expect(email.html).toContain('Hi Ayesha Developer,')
    expect(email.html).toContain("You've been assigned a new task!")
    expect(email.html).toContain('View Task Details')
    expect(email.html).toContain('Build API')
    expect(email.html).toContain(taskDisplayId(taskId))
    expect(email.html).toContain('Alpha')
    expect(email.html).toContain('HIGH')
    expect(email.html).toContain('Ayesha Admin')
    expect(email.html).toContain('2026')
    expect(email.html).toContain('<!--[if mso]>')
    expect(email.html).toContain('max-width:600px')
  })

  it('emails only the newly assigned developer on reassignment', async () => {
    const db = database([developerA])
    mocks.supabaseServer.mockResolvedValue(db)
    const response = await replaceAssignees(request('PUT', { developer_ids: [developerB] }), { params: Promise.resolve({ id: taskId }) })
    expect(response.status).toBe(200)
    expect(mocks.sendSmtpMail).toHaveBeenCalledTimes(1)
    expect(mocks.sendSmtpMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'b@example.com' }))
  })

  it('does not email when assignees are unchanged', async () => {
    const db = database([developerA])
    mocks.supabaseServer.mockResolvedValue(db)
    const response = await replaceAssignees(request('PUT', { developer_ids: [developerA] }), { params: Promise.resolve({ id: taskId }) })
    expect(response.status).toBe(200)
    expect(mocks.sendSmtpMail).not.toHaveBeenCalled()
  })

  it('does not email for an unrelated task edit that retains the assignee', async () => {
    const db = database([developerA])
    mocks.supabaseServer.mockResolvedValue(db)
    const response = await editRecord(request('PATCH', { kind: 'tasks', id: taskId, values: {
      title: 'Build API v2', description: 'Implement the endpoint', project_id: projectId,
      assigned_developer_ids: [developerA], priority: 'HIGH', status: 'ASSIGNED', estimated_hours: 4,
    } }))
    expect(response.status).toBe(200)
    expect(mocks.sendSmtpMail).not.toHaveBeenCalled()
  })

  it('preserves a successful assignment when SMTP delivery fails', async () => {
    const db = database()
    mocks.supabaseServer.mockResolvedValue(db)
    mocks.sendSmtpMail.mockRejectedValue(new Error('private SMTP diagnostic'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const response = await replaceAssignees(request('PUT', { developer_ids: [developerA] }), { params: Promise.resolve({ id: taskId }) })
      expect(response.status).toBe(200)
      expect(db.rpc).toHaveBeenCalledTimes(1)
      expect(log).toHaveBeenCalledWith('Task assignment email delivery failed', expect.objectContaining({ taskId, developerId: developerA }))
      expect(JSON.stringify(log.mock.calls)).not.toContain('private SMTP diagnostic')
    } finally {
      log.mockRestore()
    }
  })
})
