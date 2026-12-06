import type { Query } from '@/types/models'

export const TASK_PAGE_SIZE = 25
export const TASK_SORT_FIELDS = ['id', 'title', 'project_name', 'assignee_name', 'priority', 'status', 'deadline', 'created_at'] as const

export type TaskListState = {
  page: number
  search: string
  status: string
  sort: typeof TASK_SORT_FIELDS[number]
  direction: 'asc' | 'desc'
}

const statuses = new Set(['BACKLOG', 'ASSIGNED', 'IN_PROGRESS', 'SUBMITTED_FOR_REVIEW', 'REVISION_REQUIRED', 'APPROVED', 'CANCELLED'])

export function parseTaskListState(params: Record<string, string | string[] | undefined>): TaskListState {
  const number = Number(typeof params.page === 'string' ? params.page : '1')
  const rawSort = typeof params.sort === 'string' ? params.sort : ''
  const rawStatus = typeof params.status === 'string' ? params.status : ''
  return {
    page: Number.isSafeInteger(number) && number > 0 ? Math.min(number, 100000) : 1,
    search: typeof params.search === 'string' ? params.search.trim().slice(0, 100) : '',
    status: statuses.has(rawStatus) ? rawStatus : '',
    sort: TASK_SORT_FIELDS.includes(rawSort as TaskListState['sort']) ? rawSort as TaskListState['sort'] : 'created_at',
    direction: params.direction === 'asc' ? 'asc' : 'desc',
  }
}

export function taskListQuery(state: TaskListState, projectId?: string): Query {
  return {
    page: state.page,
    limit: TASK_PAGE_SIZE,
    search: state.search || undefined,
    status: state.status || undefined,
    order: state.sort,
    ascending: state.direction === 'asc',
    eq: projectId ? { project_id: projectId } : undefined,
  }
}

export function taskListHref(base: string, state: TaskListState, changes: Partial<TaskListState>): string {
  const next = { ...state, ...changes }
  const params = new URLSearchParams()
  if (next.search) params.set('search', next.search)
  if (next.status) params.set('status', next.status)
  if (next.sort !== 'created_at') params.set('sort', next.sort)
  if (next.direction !== 'desc') params.set('direction', next.direction)
  if (next.page > 1) params.set('page', String(next.page))
  return `${base}${params.size ? `?${params}` : ''}`
}

export function taskPageAfterDelete(page: number, visibleRowsBeforeDelete: number): number {
  return page > 1 && visibleRowsBeforeDelete === 1 ? page - 1 : page
}
