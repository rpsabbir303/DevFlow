import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { TaskListTable } from '@/components/task-list-table'
import { TaskPageNav } from '@/components/task-page-nav'
import { parseTaskListState } from './task-list-query'
import { beginTaskMove } from './task-board-move'
import { TaskBoard } from '@/components/task-board'
import { NotificationList } from '@/components/notification-list'
import { taskDisplayId } from './task-id'

const mocks = vi.hoisted(() => ({ supabaseServer: vi.fn() }))
vi.mock('@/lib/config', () => ({ isDemoMode: () => false }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: mocks.supabaseServer }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
import { listTaskTable } from './repository'

function viewDatabase(allowedProject: string) {
  const calls: Array<[string, unknown[]]> = []
  const filters: Record<string, string> = {}
  let start = 0
  let end = 0
  let sort = 'created_at'
  let ascending = false
  const rows = Array.from({ length: 60 }, (_, i) => ({
    id: `task-${i.toString().padStart(2, '0')}`,
    title: `Task ${i}`,
    project_id: i < 30 ? 'project-a' : 'project-b',
    project_name: i < 30 ? 'Alpha' : 'Beta',
    assignee_name: i % 2 ? 'Zara' : 'Ayesha',
    priority: 'MEDIUM',
    status: i % 3 ? 'BACKLOG' : 'APPROVED',
    deadline: null,
    created_at: `2026-12-${String(i % 28 + 1).padStart(2, '0')}`,
  }))
  const builder = {
    select(columns: string, options: unknown) { calls.push(['select', [columns, options]]); return this },
    order(field: string, options: { ascending: boolean }) { calls.push(['order', [field, options]]); if (calls.filter(call => call[0] === 'order').length === 1) { sort = field; ascending = options.ascending } return this },
    range(first: number, last: number) { start = first; end = last; calls.push(['range', [first, last]]); return this },
    eq(field: string, value: string) { filters[field] = value; calls.push(['eq', [field, value]]); return this },
    ilike(field: string, value: string) { filters[field] = value; calls.push(['ilike', [field, value]]); return this },
    then(resolve: (value: unknown) => unknown) {
      const filtered = rows.filter(row => row.project_id === allowedProject)
        .filter(row => !filters.status || row.status === filters.status)
        .filter(row => !filters.search_text || [row.id, row.title, row.project_name, row.assignee_name, row.priority, row.status, row.deadline].join(' ').toLowerCase().includes(filters.search_text.replaceAll('%', '').toLowerCase()))
        .sort((a, b) => String(a[sort as keyof typeof a] ?? '').localeCompare(String(b[sort as keyof typeof b] ?? '')) * (ascending ? 1 : -1))
      return Promise.resolve({ data: filtered.slice(start, end + 1), count: filtered.length, error: null }).then(resolve)
    },
  }
  return { calls, db: { from: (name: string) => { calls.push(['from', [name]]); return builder } } }
}

describe('rendered task listing and role boundaries', () => {
  it('shows clear empty states after the last deletable row is removed', () => {
    const tasks = renderToStaticMarkup(<TaskListTable data={{ rows: [], total: 0 }} state={parseTaskListState({})} base="/admin/tasks" statuses={[]} title="Tasks" />)
    const notifications = renderToStaticMarkup(<NotificationList initial={[]} />)
    expect(tasks).toContain('No matching tasks found.')
    expect(notifications).toContain('No notifications yet.')
  })
  it('shows one short ID on the list and board while links retain the UUID', () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const row = { id, title: 'Build API', project_name: 'Alpha', assignee_name: 'Ayesha', priority: 'HIGH', status: 'ASSIGNED', deadline: null }
    const state = parseTaskListState({})
    const list = renderToStaticMarkup(<TaskListTable data={{ rows: [row], total: 1 }} state={state} base="/admin/tasks" statuses={[]} title="Tasks" />)
    const board = renderToStaticMarkup(<TaskBoard rows={[row]} />)
    for (const markup of [list, board]) {
      expect(markup).toContain(taskDisplayId(id))
      expect(markup).toContain(`title="${id}"`)
      expect(markup).toContain(`/admin/tasks/${id}`)
    }
  })
  it('renders 25-row page links and preserves filters for Admin and Developer', () => {
    const state = parseTaskListState({ page: '2', search: 'Alpha', status: 'BACKLOG', sort: 'project_name', direction: 'asc' })
    const data = { rows: [{ id: 'task-1', title: 'Task', project_name: 'Alpha', assignee_name: 'Ayesha', priority: 'MEDIUM', status: 'BACKLOG', deadline: null }], total: 60 }
    for (const base of ['/admin/tasks', '/developer/my-tasks']) {
      const html = renderToStaticMarkup(<TaskListTable data={data} state={state} base={base} statuses={['BACKLOG']} title="Tasks" />)
      expect(html).toContain('Page 2 of 3')
      expect(html).toContain(`${base}?search=Alpha&amp;status=BACKLOG&amp;sort=project_name&amp;direction=asc&amp;page=3`)
      expect(html).toContain(`${base}/task-1`)
      expect(html).toContain('name="search"')
      expect(html).toContain('name="status"')
      expect(html).toContain('sort=assignee_name')
    }
    const board = renderToStaticMarkup(<TaskPageNav base="/admin/projects/project-a?tab=board" page={2} total={250} size={100} />)
    expect(board).toContain('tab=board&amp;page=3')
  })

  it('searches project and assignee names and orders before pagination under the caller RLS client', async () => {
    const { db, calls } = viewDatabase('project-a')
    mocks.supabaseServer.mockResolvedValue(db)
    const result = await listTaskTable(parseTaskListState({ search: 'Ayesha', sort: 'assignee_name', direction: 'asc' }))
    expect(calls).toContainEqual(['from', ['task_list_rows']])
    expect(calls).toContainEqual(['ilike', ['search_text', '%Ayesha%']])
    expect(calls).toContainEqual(['order', ['assignee_name', { ascending: true }]])
    expect(calls).toContainEqual(['range', [0, 24]])
    expect(result.rows.every(row => row.project_id === 'project-a')).toBe(true)
    expect(result.rows.every(row => row.assignee_name === 'Ayesha')).toBe(true)
  })

  it('uses a security-invoker view with no anon grant', () => {
    const sql = readFileSync(join(process.cwd(), 'supabase/migrations/20261204110000_task_list_search_view.sql'), 'utf8').toLowerCase()
    expect(sql).toContain('security_invoker = true')
    expect(sql).toContain('revoke all on public.task_list_rows from public, anon')
    expect(sql).toContain('grant select on public.task_list_rows to authenticated, service_role')
  })
})

describe('board move interactions', () => {
  it('renders Admin assignment and status controls while Developer controls exclude final transitions', () => {
    const rows = [{ id: 'task-1', title: 'Build board', project_name: 'Alpha', status: 'BACKLOG', deadline: null }]
    const admin = renderToStaticMarkup(<TaskBoard rows={rows} role="ADMIN" />)
    const developer = renderToStaticMarkup(<TaskBoard rows={rows} role="DEVELOPER" hrefBase="/developer/my-tasks" />)
    expect(admin).toContain('Manage assignees for Build board')
    expect(admin).toContain('value="APPROVED"')
    expect(developer).not.toContain('Manage assignees for Build board')
    expect(developer).not.toContain('value="APPROVED"')
    expect(developer).toContain('value="IN_PROGRESS"')
  })
  it('allows Admin moves, prevents duplicate requests, and protects Developer final statuses', () => {
    const pending = new Set<string>()
    expect(beginTaskMove(pending, 'ADMIN', 'task-1', 'BACKLOG', 'APPROVED')).toBe('started')
    expect(beginTaskMove(pending, 'ADMIN', 'task-1', 'BACKLOG', 'APPROVED')).toBe('pending')
    pending.delete('task-1')
    expect(beginTaskMove(pending, 'DEVELOPER', 'task-1', 'APPROVED', 'IN_PROGRESS')).toBe('forbidden')
    expect(beginTaskMove(pending, 'DEVELOPER', 'task-1', 'BACKLOG', 'APPROVED')).toBe('forbidden')
    expect(beginTaskMove(pending, 'DEVELOPER', 'task-1', 'BACKLOG', 'IN_PROGRESS')).toBe('started')
    expect(beginTaskMove(pending, 'DEVELOPER', 'task-2', 'BACKLOG', 'BACKLOG')).toBe('unchanged')
  })
})
