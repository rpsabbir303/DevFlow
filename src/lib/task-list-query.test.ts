import { describe, expect, it, vi } from 'vitest'
import { parseTaskListState, taskListHref, taskListQuery } from './task-list-query'
import { needsProjectTasks, needsProjectMembers } from './project-task-reads'

const mocks = vi.hoisted(() => ({ supabaseServer: vi.fn() }))
vi.mock('@/lib/config', () => ({ isDemoMode: () => false }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: mocks.supabaseServer }))
import { list } from './repository'

function database(allowedProjects: string[]) {
  const calls: Array<[string, unknown[]]> = []
  const filters: Record<string, string> = {}
  let start = 0
  let end = 0
  const all = Array.from({ length: 80 }, (_, index) => ({
    id: `task-${index}`,
    title: index % 2 ? 'Fix search' : 'Build board',
    project_id: index < 40 ? 'project-a' : 'project-b',
    status: index % 3 ? 'BACKLOG' : 'APPROVED',
    priority: 'MEDIUM',
    created_at: new Date(2026, 0, index + 1).toISOString(),
    projects: { name: 'Project' },
    task_assignments: [],
  }))
  const builder = {
    select(selection: string, options: unknown) { calls.push(['select', [selection, options]]); return this },
    range(first: number, last: number) { start = first; end = last; calls.push(['range', [first, last]]); return this },
    order(field: string, options: unknown) { calls.push(['order', [field, options]]); return this },
    eq(field: string, value: string) { filters[field] = value; calls.push(['eq', [field, value]]); return this },
    ilike(field: string, value: string) { filters[field] = value; calls.push(['ilike', [field, value]]); return this },
    then(resolve: (value: unknown) => unknown) {
      const rows = all.filter(row => allowedProjects.includes(row.project_id))
        .filter(row => !filters.project_id || row.project_id === filters.project_id)
        .filter(row => !filters.status || row.status === filters.status)
        .filter(row => !filters.title || row.title.toLowerCase().includes(filters.title.replaceAll('%', '').toLowerCase()))
      return Promise.resolve({ data: rows.slice(start, end + 1), count: rows.length, error: null }).then(resolve)
    },
  }
  return { calls, db: { from: (table: string) => { calls.push(['from', [table]]); return builder } } }
}

describe('server task listing', () => {
  it('loads project task rows only for tabs that use them', () => {
    expect(['vault', 'reports', 'activity', 'team'].map(tab => needsProjectTasks('ADMIN', tab))).toEqual([false, false, false, false])
    expect(['overview', 'tasks', 'board'].map(tab => needsProjectTasks('ADMIN', tab))).toEqual([true, true, true])
    expect(['vault', 'reports', 'work', 'activity'].map(tab => needsProjectTasks('DEVELOPER', tab))).toEqual([false, false, true, true])
    expect(needsProjectMembers('team')).toBe(true)
    expect(needsProjectMembers('vault')).toBe(false)
  })
  it('validates pagination, status and sort fields before querying', () => {
    const state = parseTaskListState({ page: '2', search: '  Fix  ', status: 'APPROVED', sort: 'deadline', direction: 'asc' })
    expect(taskListQuery(state)).toMatchObject({ page: 2, limit: 25, search: 'Fix', status: 'APPROVED', order: 'deadline', ascending: true })
    expect(parseTaskListState({ page: '-4', status: 'PRIVATE', sort: 'project_id' })).toMatchObject({ page: 1, status: '', sort: 'created_at' })
    expect(taskListHref('/developer/my-tasks', state, { page: 3 })).toBe('/developer/my-tasks?search=Fix&status=APPROVED&sort=deadline&direction=asc&page=3')
    expect(taskListHref('/admin/tasks', state, { page: 3 })).toBe('/admin/tasks?search=Fix&status=APPROVED&sort=deadline&direction=asc&page=3')
  })

  it('applies search, filter, sort and 25-row pages to the RLS client', async () => {
    const { db, calls } = database(['project-a', 'project-b'])
    mocks.supabaseServer.mockResolvedValue(db)
    const state = parseTaskListState({ page: '2', search: 'Fix', status: 'BACKLOG', sort: 'title', direction: 'asc' })
    await list('tasks', taskListQuery(state))
    expect(calls).toContainEqual(['range', [25, 49]])
    expect(calls).toContainEqual(['ilike', ['title', '%Fix%']])
    expect(calls).toContainEqual(['eq', ['status', 'BACKLOG']])
    expect(calls).toContainEqual(['order', ['title', { ascending: true }]])
  })

  it('treats SQL wildcard characters in a search as text', async () => {
    const { db, calls } = database(['project-a'])
    mocks.supabaseServer.mockResolvedValue(db)
    await list('tasks', taskListQuery(parseTaskListState({ search: 'Fix_%' })))
    expect(calls).toContainEqual(['ilike', ['title', '%Fix\\_\\%%']])
  })

  it('never returns another project through a developer-scoped RLS client', async () => {
    const { db, calls } = database(['project-a'])
    mocks.supabaseServer.mockResolvedValue(db)
    const state = parseTaskListState({ page: '1' })
    const result = await list('tasks', taskListQuery(state, 'project-b'))
    expect(calls).toContainEqual(['eq', ['project_id', 'project-b']])
    expect(result.rows).toEqual([])
    expect(result.total).toBe(0)
  })
})
