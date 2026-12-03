import type { SupabaseErrorLike } from '@/lib/supabase/errors'

export const ACTIVE_ASSIGNMENTS_CODE = 'ACTIVE_TASK_ASSIGNMENTS'

export type AssignableDeveloper = {
  id: string
  full_name: string
  email: string
  job_title: string | null
}

export type ProjectMemberRow = {
  developer_id: string
  full_name: string
  email: string
  job_title: string | null
  status: string
  added_at: string | null
  active_task_count: number
  total_task_count: number
}

export type DeveloperMembershipRow = {
  project_id: string
  name: string
  code: string
  status: string
  added_at: string | null
  active_task_count: number
  total_task_count: number
}

export type AssignableProject = {
  id: string
  name: string
  code: string
  status: string
}

/** Statuses after which a task is history and its assignees are preserved. */
export const FINAL_TASK_STATUSES = ['APPROVED', 'CANCELLED'] as const

export function isFinalTaskStatus(status: unknown): boolean {
  return FINAL_TASK_STATUSES.includes(String(status) as (typeof FINAL_TASK_STATUSES)[number])
}

export function diffSelection(current: readonly string[], next: readonly string[]) {
  const currentSet = new Set(current)
  const nextSet = new Set(next)
  return {
    added: Array.from(nextSet).filter(id => !currentSet.has(id)),
    removed: Array.from(currentSet).filter(id => !nextSet.has(id)),
  }
}

export function matchesSearch(query: string, ...haystack: Array<string | null | undefined>): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  return haystack.some(value => (value || '').toLowerCase().includes(needle))
}

export type TaskAssignee = { id: string; name: string }

/** Reads the normalized assignee list attached to a task entity by the repository. */
export function taskAssigneesOf(row: { assignees?: unknown }): TaskAssignee[] {
  if (!Array.isArray(row.assignees)) return []
  return row.assignees
    .filter((item): item is { id: unknown; name?: unknown } => Boolean(item) && typeof item === 'object' && 'id' in item)
    .map(item => ({ id: String(item.id), name: String(item.name || 'Developer') }))
}

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  const first = parts[0]?.[0] || ''
  const last = parts.length > 1 ? parts[parts.length - 1]?.[0] || '' : ''
  return (first + last).toUpperCase()
}

/** Counts active (non-final) task assignments that removing the given ids would release. */
export function activeAssignmentsAtRisk(
  rows: ReadonlyArray<{ id: string; label: string; active_task_count: number }>,
  removedIds: readonly string[],
) {
  const removed = new Set(removedIds)
  const affected = rows.filter(row => removed.has(row.id) && row.active_task_count > 0)
  return {
    affected,
    total: affected.reduce((sum, row) => sum + row.active_task_count, 0),
  }
}

export function isActiveAssignmentsError(error: SupabaseErrorLike | null | undefined): boolean {
  return Boolean(error?.message && error.message.includes(ACTIVE_ASSIGNMENTS_CODE))
}

/** Maps assignment RPC failures onto stable API status codes. */
export function assignmentErrorStatus(error: SupabaseErrorLike | null | undefined): number {
  if (!error) return 500
  if (isActiveAssignmentsError(error)) return 409
  if (error.code === '42501') return 403
  if (error.message && /not found/i.test(error.message)) return 404
  if (error.code === '23514' || error.code === 'P0001' || error.code === '22P02' || error.code === '23503') return 400
  if (error.code?.startsWith('PGRST') || error.code?.startsWith('42')) return 500
  return 400
}
