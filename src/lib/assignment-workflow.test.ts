import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  currentUser: vi.fn(),
  supabaseServer: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ currentUser: mocks.currentUser }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: mocks.supabaseServer }))

import { GET as getProjectMembers, PUT as putProjectMembers } from '@/app/api/projects/[id]/members/route'
import { GET as getDeveloperProjects, PUT as putDeveloperProjects } from '@/app/api/developers/[id]/projects/route'
import { GET as getTaskAssignees, PUT as putTaskAssignees } from '@/app/api/tasks/[id]/assignees/route'
import { POST as postRecord, PATCH as patchRecord } from '@/app/api/records/route'
import { GET as getOptions } from '@/app/api/options/route'
import {
  activeAssignmentsAtRisk,
  assignmentErrorStatus,
  diffSelection,
  initialsOf,
  isFinalTaskStatus,
  matchesSearch,
  taskAssigneesOf,
} from '@/lib/project-assignments'

const PROJECT_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_PROJECT_ID = '22222222-2222-4222-8222-222222222222'
const TASK_ID = '44444444-4444-4444-8444-444444444444'
const ADMIN_ID = '99999999-9999-4999-8999-999999999999'
const DEV_ID = '77777777-7777-4777-8777-777777777777'
const OTHER_DEV_ID = '88888888-8888-4888-8888-888888888888'

const admin = { id: ADMIN_ID, email: 'admin@example.com', name: 'Admin', role: 'ADMIN' }
const developer = { id: DEV_ID, email: 'dev@example.com', name: 'Dev', role: 'DEVELOPER' }

function makeReq(url: string, init?: RequestInit): NextRequest {
  const req = new Request(url, init) as NextRequest
  Object.defineProperty(req, 'nextUrl', { value: new URL(url) })
  return req
}

function params<T extends Record<string, string>>(value: T) {
  return { params: Promise.resolve(value) }
}

type Result = { data: unknown; error: { code?: string; message: string } | null }

/** Minimal chainable + awaitable PostgREST query builder mock. */
function query(result: Result) {
  const builder: Record<string, unknown> = {}
  for (const method of ['select', 'eq', 'order', 'limit', 'range', 'ilike']) builder[method] = () => builder
  builder.maybeSingle = async () => result
  builder.single = async () => result
  builder.then = (resolve: (value: Result) => unknown) => Promise.resolve(result).then(resolve)
  return builder
}

function put(url: string, body: unknown) {
  return makeReq(url, { method: 'PUT', body: JSON.stringify(body) })
}

describe('Assignment helpers', () => {
  it('computes added/removed selections without duplicates', () => {
    expect(diffSelection(['a', 'b'], ['b', 'c', 'c'])).toEqual({ added: ['c'], removed: ['a'] })
    expect(diffSelection([], [])).toEqual({ added: [], removed: [] })
  })

  it('searches by name and email case-insensitively', () => {
    expect(matchesSearch('ayesha', 'Ayesha Rahman', 'a@example.com')).toBe(true)
    expect(matchesSearch('EXAMPLE.com', 'Ayesha Rahman', 'a@example.com')).toBe(true)
    expect(matchesSearch('zzz', 'Ayesha Rahman', 'a@example.com')).toBe(false)
    expect(matchesSearch('  ', 'anything')).toBe(true)
  })

  it('flags removed members that still have active task assignments', () => {
    const rows = [
      { id: 'a', label: 'A', active_task_count: 2 },
      { id: 'b', label: 'B', active_task_count: 0 },
    ]
    expect(activeAssignmentsAtRisk(rows, ['a', 'b']).total).toBe(2)
    expect(activeAssignmentsAtRisk(rows, ['b']).total).toBe(0)
  })

  it('treats approved/cancelled tasks as immutable history', () => {
    expect(isFinalTaskStatus('APPROVED')).toBe(true)
    expect(isFinalTaskStatus('CANCELLED')).toBe(true)
    expect(isFinalTaskStatus('IN_PROGRESS')).toBe(false)
  })

  it('maps assignment RPC errors to stable HTTP statuses', () => {
    expect(assignmentErrorStatus({ code: 'P0001', message: 'ACTIVE_TASK_ASSIGNMENTS: 2 active' })).toBe(409)
    expect(assignmentErrorStatus({ code: '42501', message: 'Only Admins can manage project members' })).toBe(403)
    expect(assignmentErrorStatus({ code: 'P0001', message: 'Project not found' })).toBe(404)
    expect(assignmentErrorStatus({ code: '23514', message: 'Developer must be assigned to the project' })).toBe(400)
  })

  it('builds assignee lists and initials', () => {
    expect(taskAssigneesOf({ assignees: [{ id: 'x', name: 'Ayesha Rahman' }] })).toEqual([{ id: 'x', name: 'Ayesha Rahman' }])
    expect(taskAssigneesOf({})).toEqual([])
    expect(initialsOf('Ayesha Rahman')).toBe('AR')
    expect(initialsOf('')).toBe('?')
  })
})

describe('Project membership API (Admin only)', () => {
  beforeEach(() => {
    mocks.currentUser.mockReset()
    mocks.supabaseServer.mockReset()
  })

  it('denies developers and anonymous users on every project-member endpoint', async () => {
    for (const user of [developer, null]) {
      mocks.currentUser.mockResolvedValue(user)
      const rpc = vi.fn()
      mocks.supabaseServer.mockResolvedValue({ rpc, from: vi.fn() })
      expect((await getProjectMembers(makeReq('http://localhost/api'), params({ id: PROJECT_ID }))).status).toBe(403)
      expect(
        (await putProjectMembers(put('http://localhost/api', { developer_ids: [DEV_ID] }), params({ id: PROJECT_ID }))).status,
      ).toBe(403)
      expect(
        (await putDeveloperProjects(put('http://localhost/api', { project_ids: [PROJECT_ID] }), params({ id: DEV_ID }))).status,
      ).toBe(403)
      expect((await getDeveloperProjects(makeReq('http://localhost/api'), params({ id: DEV_ID }))).status).toBe(403)
      expect(
        (await putTaskAssignees(put('http://localhost/api', { developer_ids: [DEV_ID] }), params({ id: TASK_ID }))).status,
      ).toBe(403)
      expect((await getTaskAssignees(makeReq('http://localhost/api'), params({ id: TASK_ID }))).status).toBe(403)
      expect(rpc).not.toHaveBeenCalled()
    }
  })

  it('rejects malformed UUIDs and bodies before touching the database', async () => {
    mocks.currentUser.mockResolvedValue(admin)
    const rpc = vi.fn()
    mocks.supabaseServer.mockResolvedValue({ rpc, from: vi.fn() })

    expect((await putProjectMembers(put('http://localhost/api', { developer_ids: [DEV_ID] }), params({ id: 'nope' }))).status).toBe(400)
    expect(
      (await putProjectMembers(put('http://localhost/api', { developer_ids: ['not-a-uuid'] }), params({ id: PROJECT_ID }))).status,
    ).toBe(400)
    expect((await putProjectMembers(put('http://localhost/api', { wrong: true }), params({ id: PROJECT_ID }))).status).toBe(400)
    expect((await putTaskAssignees(put('http://localhost/api', { developer_ids: ['x'] }), params({ id: TASK_ID }))).status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('lets an Admin assign and remove project members atomically through the RPC (deduplicated)', async () => {
    mocks.currentUser.mockResolvedValue(admin)
    const rpc = vi.fn().mockResolvedValue({ data: { added: [DEV_ID], removed: [] }, error: null })
    mocks.supabaseServer.mockResolvedValue({ rpc })

    const res = await putProjectMembers(
      put('http://localhost/api', { developer_ids: [DEV_ID, DEV_ID, OTHER_DEV_ID] }),
      params({ id: PROJECT_ID }),
    )
    expect(res.status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('set_project_members', {
      p_project_id: PROJECT_ID,
      p_developer_ids: [DEV_ID, OTHER_DEV_ID],
      p_release_active_assignments: false,
    })

    await putProjectMembers(
      put('http://localhost/api', { developer_ids: [], release_active_assignments: true }),
      params({ id: PROJECT_ID }),
    )
    expect(rpc).toHaveBeenLastCalledWith('set_project_members', {
      p_project_id: PROJECT_ID,
      p_developer_ids: [],
      p_release_active_assignments: true,
    })
  })

  it('returns a 409 warning when removing a member with active task assignments without confirmation', async () => {
    mocks.currentUser.mockResolvedValue(admin)
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: 'P0001', message: 'ACTIVE_TASK_ASSIGNMENTS: 3 active task assignment(s) must be released' },
    })
    mocks.supabaseServer.mockResolvedValue({ rpc })

    const res = await putProjectMembers(put('http://localhost/api', { developer_ids: [] }), params({ id: PROJECT_ID }))
    expect(res.status).toBe(409)
    const body = (await res.json()) as { code?: string; error?: string }
    expect(body.code).toBe('ACTIVE_TASK_ASSIGNMENTS')
    expect(body.error).toMatch(/active task assignments/i)
  })

  it('surfaces database authorization failures for non-active developer assignment', async () => {
    mocks.currentUser.mockResolvedValue(admin)
    mocks.supabaseServer.mockResolvedValue({
      rpc: vi.fn().mockResolvedValue({ data: null, error: { code: 'P0001', message: 'Only ACTIVE developers can be assigned to projects' } }),
    })
    const res = await putProjectMembers(put('http://localhost/api', { developer_ids: [DEV_ID] }), params({ id: PROJECT_ID }))
    expect(res.status).toBe(400)
  })

  it('lists project members with active-task counts plus ACTIVE assignable developers', async () => {
    mocks.currentUser.mockResolvedValue(admin)
    mocks.supabaseServer.mockResolvedValue({
      from: (table: string) => {
        if (table === 'projects') return query({ data: { id: PROJECT_ID, status: 'ACTIVE' }, error: null })
        if (table === 'project_members') {
          return query({
            data: [
              {
                developer_id: DEV_ID,
                created_at: '2026-12-01T10:00:00Z',
                profiles: { id: DEV_ID, full_name: 'Ayesha Rahman', email: 'ayesha@example.com', job_title: 'Engineer', status: 'ACTIVE' },
              },
            ],
            error: null,
          })
        }
        if (table === 'task_assignments') {
          return query({
            data: [
              { developer_id: DEV_ID, tasks: { project_id: PROJECT_ID, status: 'IN_PROGRESS' } },
              { developer_id: DEV_ID, tasks: { project_id: PROJECT_ID, status: 'APPROVED' } },
            ],
            error: null,
          })
        }
        return query({
          data: [{ id: DEV_ID, full_name: 'Ayesha Rahman', email: 'ayesha@example.com', job_title: 'Engineer' }],
          error: null,
        })
      },
    })

    const res = await getProjectMembers(makeReq('http://localhost/api'), params({ id: PROJECT_ID }))
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      members: Array<{ developer_id: string; full_name: string; email: string; job_title: string; active_task_count: number; total_task_count: number; added_at: string }>
      developers: Array<{ id: string }>
    }
    expect(body.members).toHaveLength(1)
    expect(body.members[0]).toMatchObject({
      developer_id: DEV_ID,
      full_name: 'Ayesha Rahman',
      email: 'ayesha@example.com',
      job_title: 'Engineer',
      active_task_count: 1,
      total_task_count: 2,
    })
    expect(body.developers.map(d => d.id)).toEqual([DEV_ID])
  })

  it('lets an Admin manage a developer\'s project assignments through one atomic RPC', async () => {
    mocks.currentUser.mockResolvedValue(admin)
    const rpc = vi.fn().mockResolvedValue({ data: { changes: [] }, error: null })
    mocks.supabaseServer.mockResolvedValue({ rpc })

    const res = await putDeveloperProjects(
      put('http://localhost/api', { project_ids: [PROJECT_ID, OTHER_PROJECT_ID, PROJECT_ID] }),
      params({ id: DEV_ID }),
    )
    expect(res.status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('set_developer_projects', {
      p_developer_id: DEV_ID,
      p_project_ids: [PROJECT_ID, OTHER_PROJECT_ID],
      p_release_active_assignments: false,
    })
  })

  it('lists a developer\'s projects with assignment dates and excludes cancelled projects from new choices', async () => {
    mocks.currentUser.mockResolvedValue(admin)
    mocks.supabaseServer.mockResolvedValue({
      from: (table: string) => {
        if (table === 'profiles') return query({ data: { id: DEV_ID, status: 'ACTIVE' }, error: null })
        if (table === 'project_members') {
          return query({
            data: [
              { project_id: PROJECT_ID, created_at: '2026-12-02T08:00:00Z', projects: { id: PROJECT_ID, name: 'Alpha', code: 'ALP', status: 'ACTIVE' } },
            ],
            error: null,
          })
        }
        if (table === 'task_assignments') {
          return query({ data: [{ task_id: TASK_ID, tasks: { project_id: PROJECT_ID, status: 'ASSIGNED' } }], error: null })
        }
        return query({
          data: [
            { id: PROJECT_ID, name: 'Alpha', code: 'ALP', status: 'ACTIVE' },
            { id: OTHER_PROJECT_ID, name: 'Dead', code: 'DED', status: 'CANCELLED' },
          ],
          error: null,
        })
      },
    })

    const res = await getDeveloperProjects(makeReq('http://localhost/api'), params({ id: DEV_ID }))
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      memberships: Array<{ project_id: string; name: string; code: string; status: string; added_at: string; active_task_count: number }>
      projects: Array<{ id: string }>
    }
    expect(body.memberships[0]).toMatchObject({ project_id: PROJECT_ID, name: 'Alpha', code: 'ALP', status: 'ACTIVE', active_task_count: 1 })
    expect(body.memberships[0].added_at).toBe('2026-12-02T08:00:00Z')
    expect(body.projects.map(p => p.id)).toEqual([PROJECT_ID])
  })

  it('only allows Admins to replace task assignees and reports membership violations as 400', async () => {
    mocks.currentUser.mockResolvedValue(admin)
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({
        data: null,
        error: { code: 'P0001', message: 'Developer must be assigned to the project before being assigned to its tasks' },
      })
    mocks.supabaseServer.mockResolvedValue({ rpc })

    const ok = await putTaskAssignees(put('http://localhost/api', { developer_ids: [DEV_ID] }), params({ id: TASK_ID }))
    expect(ok.status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('update_task_assignments', { p_task_id: TASK_ID, p_developer_ids: [DEV_ID] })

    const denied = await putTaskAssignees(put('http://localhost/api', { developer_ids: [OTHER_DEV_ID] }), params({ id: TASK_ID }))
    expect(denied.status).toBe(400)
  })

  it('lists only project members as task assignee candidates', async () => {
    mocks.currentUser.mockResolvedValue(admin)
    mocks.supabaseServer.mockResolvedValue({
      from: (table: string) => {
        if (table === 'tasks') return query({ data: { id: TASK_ID, project_id: PROJECT_ID, status: 'ASSIGNED' }, error: null })
        if (table === 'task_assignments') return query({ data: [{ developer_id: DEV_ID }], error: null })
        return query({
          data: [
            { developer_id: DEV_ID, profiles: { id: DEV_ID, full_name: 'Ayesha', email: 'a@example.com', job_title: null, status: 'ACTIVE' } },
            { developer_id: OTHER_DEV_ID, profiles: { id: OTHER_DEV_ID, full_name: 'Gone', email: 'g@example.com', job_title: null, status: 'INACTIVE' } },
          ],
          error: null,
        })
      },
    })

    const res = await getTaskAssignees(makeReq('http://localhost/api'), params({ id: TASK_ID }))
    const body = (await res.json()) as { assignee_ids: string[]; candidates: Array<{ id: string }> }
    expect(body.assignee_ids).toEqual([DEV_ID])
    // Inactive members who are not assigned are never offered.
    expect(body.candidates.map(c => c.id)).toEqual([DEV_ID])
  })
})

describe('Task assignment through /api/records', () => {
  beforeEach(() => {
    mocks.currentUser.mockReset()
    mocks.supabaseServer.mockReset()
  })

  const taskValues = {
    title: 'Build login screen',
    description: 'Implement the login screen with validation',
    project_id: PROJECT_ID,
    priority: 'HIGH',
    estimated_hours: 3,
  }

  it('lets an Admin create a task with assignees before saving', async () => {
    mocks.currentUser.mockResolvedValue(admin)
    const rpc = vi.fn().mockResolvedValue({ data: TASK_ID, error: null })
    mocks.supabaseServer.mockResolvedValue({ rpc })
    const res = await postRecord(
      makeReq('http://localhost/api/records', {
        method: 'POST',
        body: JSON.stringify({ kind: 'tasks', values: { ...taskValues, assigned_developer_ids: [DEV_ID] } }),
      }),
    )
    expect(res.status).toBe(200)
    expect(rpc).toHaveBeenCalledWith(
      'create_task',
      expect.objectContaining({ p_payload: expect.objectContaining({ assigned_developer_ids: [DEV_ID], project_id: PROJECT_ID }) }),
    )
  })

  it('surfaces the "membership first" database rule when an Admin assigns a non-member', async () => {
    mocks.currentUser.mockResolvedValue(admin)
    mocks.supabaseServer.mockResolvedValue({
      rpc: vi.fn().mockResolvedValue({
        data: null,
        error: { code: 'P0001', message: 'Developer must be assigned to the project before being assigned to its tasks' },
      }),
    })
    const res = await postRecord(
      makeReq('http://localhost/api/records', {
        method: 'POST',
        body: JSON.stringify({ kind: 'tasks', values: { ...taskValues, assigned_developer_ids: [OTHER_DEV_ID] } }),
      }),
    )
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toMatch(/assigned to the project/i)
  })

  it('lets an Admin edit task assignees and calls update_task_assignments', async () => {
    mocks.currentUser.mockResolvedValue(admin)
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null })
    mocks.supabaseServer.mockResolvedValue({
      rpc,
      from: () => ({
        select: () => ({ eq: () => ({ single: async () => ({ data: { id: TASK_ID, project_id: PROJECT_ID, status: 'ASSIGNED' }, error: null }) }) }),
        update: () => ({ eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: { id: TASK_ID }, error: null }) }) }) }),
      }),
    })
    const res = await patchRecord(
      makeReq('http://localhost/api/records', {
        method: 'PATCH',
        body: JSON.stringify({
          kind: 'tasks',
          id: TASK_ID,
          values: { ...taskValues, status: 'ASSIGNED', assigned_developer_ids: [DEV_ID, OTHER_DEV_ID] },
        }),
      }),
    )
    expect(res.status).toBe(200)
    expect(rpc).toHaveBeenCalledWith('update_task_assignments', { p_task_id: TASK_ID, p_developer_ids: [DEV_ID, OTHER_DEV_ID] })
  })

  it('does not rewrite assignees when only editing an approved (historical) task', async () => {
    mocks.currentUser.mockResolvedValue(admin)
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null })
    mocks.supabaseServer.mockResolvedValue({
      rpc,
      from: () => ({
        select: () => ({ eq: () => ({ single: async () => ({ data: { id: TASK_ID, project_id: PROJECT_ID, status: 'APPROVED' }, error: null }) }) }),
        update: () => ({ eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: { id: TASK_ID }, error: null }) }) }) }),
      }),
    })
    const res = await patchRecord(
      makeReq('http://localhost/api/records', {
        method: 'PATCH',
        body: JSON.stringify({ kind: 'tasks', id: TASK_ID, values: { ...taskValues, status: 'APPROVED', assigned_developer_ids: [] } }),
      }),
    )
    expect(res.status).toBe(200)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('never lets a developer assign themselves or others on task creation', async () => {
    mocks.currentUser.mockResolvedValue(developer)
    const rpc = vi.fn()
    mocks.supabaseServer.mockResolvedValue({ rpc })
    const res = await postRecord(
      makeReq('http://localhost/api/records', {
        method: 'POST',
        body: JSON.stringify({ kind: 'tasks', values: { ...taskValues, assigned_developer_ids: [DEV_ID] } }),
      }),
    )
    expect(res.status).toBe(403)
    expect(rpc).not.toHaveBeenCalled()
  })
})

describe('Assignee options (/api/options)', () => {
  beforeEach(() => {
    mocks.currentUser.mockReset()
    mocks.supabaseServer.mockReset()
  })

  it('loads task form choices without reading the tasks table', async () => {
    const reads: string[] = []
    mocks.currentUser.mockResolvedValue(admin)
    mocks.supabaseServer.mockResolvedValue({
      from: (table: string) => {
        reads.push(table)
        return query({ data: [], error: null })
      },
    })
    const res = await getOptions(new Request('http://localhost/api/options?kind=tasks'))
    expect(res.status).toBe(200)
    expect(reads).toContain('projects')
    expect(reads).toContain('project_members')
    expect(reads).not.toContain('tasks')
    expect(reads).not.toContain('clients')
  })

  it('uses a narrow task lookup for submission choices', async () => {
    const selections: Array<[string, string]> = []
    mocks.currentUser.mockResolvedValue(developer)
    mocks.supabaseServer.mockResolvedValue({
      from: (table: string) => ({
        select: (columns: string) => {
          selections.push([table, columns])
          return query({ data: [], error: null })
        },
      }),
    })
    const res = await getOptions(new Request('http://localhost/api/options?kind=submissions'))
    expect(res.status).toBe(200)
    expect(selections).toEqual([['tasks', 'id,title,project_id,status']])
  })

  it('scopes admin assignee choices to project members with their project ids', async () => {
    mocks.currentUser.mockResolvedValue(admin)
    mocks.supabaseServer.mockResolvedValue({
      from: (table: string) => {
        if (table === 'project_members') {
          return query({
            data: [
              { project_id: PROJECT_ID, developer_id: DEV_ID, profiles: { id: DEV_ID, full_name: 'Ayesha', email: 'a@example.com', job_title: 'Eng', role: 'DEVELOPER', status: 'ACTIVE' } },
              { project_id: OTHER_PROJECT_ID, developer_id: DEV_ID, profiles: { id: DEV_ID, full_name: 'Ayesha', email: 'a@example.com', job_title: 'Eng', role: 'DEVELOPER', status: 'ACTIVE' } },
              { project_id: PROJECT_ID, developer_id: ADMIN_ID, profiles: { id: ADMIN_ID, full_name: 'Boss', email: 'b@example.com', role: 'ADMIN', status: 'ACTIVE' } },
            ],
            error: null,
          })
        }
        return query({ data: [], error: null, count: 0 } as unknown as Result)
      },
    })
    const res = await getOptions(new Request('http://localhost/api/options'))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { assigned_developer_ids: Array<{ id: string; project_ids: string[]; email: string }> }
    // Only DEVELOPER members are offered, each tagged with every project they belong to.
    expect(body.assigned_developer_ids).toHaveLength(1)
    expect(body.assigned_developer_ids[0].project_ids.sort()).toEqual([PROJECT_ID, OTHER_PROJECT_ID].sort())
    expect(body.assigned_developer_ids[0].email).toBe('a@example.com')
  })

  it('returns no assignee choices to developers', async () => {
    mocks.currentUser.mockResolvedValue(developer)
    mocks.supabaseServer.mockResolvedValue({ from: () => query({ data: [], error: null }) })
    const res = await getOptions(new Request('http://localhost/api/options'))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { assigned_developer_ids: unknown[] }
    expect(body.assigned_developer_ids).toEqual([])
  })
})

describe('Assignment migration & UI contracts', () => {
  const root = process.cwd()
  const sql = readFileSync(join(root, 'supabase/migrations/20261203173500_admin_project_task_assignment_workflow.sql'), 'utf8').toLowerCase()
  const read = (path: string) => readFileSync(join(root, path), 'utf8')

  it('derives project access from explicit membership only and keeps is_active() on top', () => {
    const fn = sql.slice(sql.indexOf('create or replace function public.can_access_project'), sql.indexOf('-- 2. database-level invariant'))
    expect(fn).toContain('public.is_active()')
    expect(fn).toContain('public.is_admin()')
    expect(fn).toContain('public.project_members pm')
    expect(fn).not.toContain('task_assignments')
  })

  it('enforces membership-before-task-assignment with a BEFORE INSERT trigger', () => {
    expect(sql).toContain('create trigger trg_a_task_assignments_require_membership')
    expect(sql).toContain('before insert on public.task_assignments')
    expect(sql).toContain('developer must be assigned to the project before being assigned to its tasks')
  })

  it('restricts membership RPCs to active Admins, locks search_path, and revokes anon/public', () => {
    for (const fn of ['set_project_members(uuid, uuid[], boolean)', 'set_developer_projects(uuid, uuid[], boolean)']) {
      expect(sql).toContain(`revoke all on function public.${fn} from public, anon;`)
      expect(sql).toContain(`grant execute on function public.${fn} to authenticated, service_role;`)
    }
    expect(sql).toContain('revoke all on function public.apply_project_member_changes(uuid, uuid[], uuid[], boolean) from public, anon, authenticated;')
    expect(sql.match(/not \(public\.is_active\(\) and public\.is_admin\(\)\)/g)?.length).toBeGreaterThanOrEqual(3)
    expect(sql).not.toMatch(/grant all/)
  })

  it('refuses to silently release active task assignments and preserves historical records', () => {
    expect(sql).toContain('active_task_assignments:')
    expect(sql).toContain("t.status not in ('approved', 'cancelled')")
    for (const table of ['submissions', 'time_entries', 'completed_work', 'activity_logs', 'attachments']) {
      expect(sql).not.toMatch(new RegExp(`delete\\s+from\\s+public\\.${table}`))
      expect(sql).not.toMatch(new RegExp(`update\\s+public\\.${table}\\b`))
    }
    expect(sql).toContain("'members_updated'")
  })

  it('makes task assignment Admin-only at the database layer for developers', () => {
    expect(sql).toContain('only admins can assign developers to tasks')
    expect(sql).toContain('only admins can assign or remove task assignees')
    expect(sql).toContain('assignees of approved or cancelled tasks are preserved as history')
  })

  it('exposes the Assign Developers workflow on the Admin project Team and Overview tabs', () => {
    const adminPage = read('src/app/admin/[...slug]/page.tsx')
    expect(adminPage).toContain('<ProjectTeamManager projectId={actualId}')
    expect(adminPage).toContain('variant="team"')
    expect(adminPage).toContain('variant="summary"')
    expect(adminPage).toContain('`Team (${memberCount})`')
    const team = read('src/components/project-team-manager.tsx')
    expect(team).toContain('Assign Developers')
    expect(team).toContain('Search by name or email')
    expect(team).toContain('Active task assignments will be released')
    expect(team).toContain('job_title')
  })

  it('exposes project assignment on the Admin developer details page', () => {
    const adminPage = read('src/app/admin/[...slug]/page.tsx')
    expect(adminPage).toContain('<DeveloperProjectAssignments developerId={actualId}')
    const panel = read('src/components/developer-project-assignments.tsx')
    expect(panel).toContain('Assign to projects')
    expect(panel).toContain('Search by project name or code')
  })

  it('exposes task assignees on task details, project tasks tab, board, and the task form for Admins only', () => {
    const adminPage = read('src/app/admin/[...slug]/page.tsx')
    expect(adminPage).toContain('<TaskAssigneesManager taskId={actualId}')
    expect(adminPage).toContain('<TaskAssigneesManager taskId={task.id}')
    const board = read('src/components/task-board.tsx')
    expect(board).toContain("role === 'ADMIN' && (")
    expect(board).toContain('<TaskAssigneesManager')
    const form = read('src/components/record-form.tsx')
    expect(form).toContain("if (role !== 'ADMIN') return null")
    expect(form).toContain('ACTIVE developers assigned to the selected project')
    expect(existsSync(join(root, 'src/app/api/tasks/[id]/assignees/route.ts'))).toBe(true)
  })

  it('does not add assignment controls to developer screens', () => {
    const developerPage = read('src/app/developer/[...slug]/page.tsx')
    expect(developerPage).not.toContain('ProjectTeamManager')
    expect(developerPage).not.toContain('TaskAssigneesManager')
    expect(developerPage).not.toContain('DeveloperProjectAssignments')
  })
})
