'use client'
import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { formatDisplayDate } from '@/lib/dates'
import { titleCase } from '@/config/pages'
import { TASK_PAGE_SIZE, TASK_SORT_FIELDS, taskListHref, taskPageAfterDelete, type TaskListState } from '@/lib/task-list-query'
import type { Page, Entity } from '@/types/models'
import { taskDisplayId } from '@/lib/task-id'
import { DeleteRecordAction } from '@/components/delete-record-action'

const columns = ['id', 'title', 'project_name', 'assignee_name', 'priority', 'status', 'deadline'] as const

export function TaskListTable({ data, state, base, statuses, title }: {
  data: Page<Entity>
  state: TaskListState
  base: string
  statuses: string[]
  title: string
}) {
  const router = useRouter()
  const [deletedIds, setDeletedIds] = useState<Set<string>>(() => new Set())
  const visibleRows = data.rows.filter(row => !deletedIds.has(row.id))
  const pages = Math.max(1, Math.ceil(data.total / TASK_PAGE_SIZE))
  return (
    <div className="card">
      <form action={base} method="get" className="flex flex-wrap gap-3 border-b border-border p-4">
        <input aria-label={`Search ${title}`} className="input max-w-xs" name="search" placeholder="Search tasks…" defaultValue={state.search} maxLength={100} />
        <select aria-label="Filter by status" className="input max-w-56" name="status" defaultValue={state.status}>
          <option value="">All statuses</option>
          {statuses.map(item => <option key={item} value={item}>{titleCase(item)}</option>)}
        </select>
        <input type="hidden" name="sort" value={state.sort} />
        <input type="hidden" name="direction" value={state.direction} />
        <button type="submit" className="btn btn-secondary">Apply</button>
        {(state.search || state.status) && <Link className="btn btn-secondary" href={base}>Clear</Link>}
      </form>
      <div className="table-wrap">
        <table className="data-table">
          <thead><tr>{columns.map(column => {
            const sortable = TASK_SORT_FIELDS.includes(column as TaskListState['sort'])
            const selected = state.sort === column
            const direction = selected ? state.direction : undefined
            return <th key={column} aria-sort={sortable ? direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none' : undefined}>
              {sortable ? <Link href={taskListHref(base, state, { sort: column as TaskListState['sort'], direction: selected && direction === 'asc' ? 'desc' : 'asc', page: 1 })} className="inline-flex items-center gap-1 text-left">
                {titleCase(column)}{selected ? direction === 'asc' ? ' ↑' : ' ↓' : ''}
              </Link> : titleCase(column)}
            </th>
          })}<th><span className="sr-only">Open</span></th>{base === '/admin/tasks' && <th><span className="sr-only">Delete</span></th>}</tr></thead>
          <tbody>{visibleRows.map(row => <tr key={row.id}>
            {columns.map(column => {
              const value = row[column]
              const display = column === 'status' || column === 'priority'
                ? titleCase(String(value || ''))
                : formatDisplayDate(value) || String(value || '—')
              return <td key={column}>{column === 'id' ? <span title={String(row.id)}>{taskDisplayId(String(row.id))}</span> : column === 'status' || column === 'priority' ? <span className="badge">{display}</span> : display}</td>
            })}
            <td><Link className="font-semibold text-primary hover:underline" href={`${base}/${row.id}`}>View</Link></td>
            {base === '/admin/tasks' && <td><DeleteRecordAction kind="tasks" ids={[row.id]} names={[String(row.title)]} compact onDeleted={ids => {
              setDeletedIds(current => new Set([...current, ...ids]))
              const nextPage = taskPageAfterDelete(state.page, visibleRows.length)
              if (nextPage !== state.page) router.replace(taskListHref(base, state, { page: nextPage }))
            }} /></td>}
          </tr>)}</tbody>
        </table>
        {visibleRows.length === 0 && <div className="p-12 text-center text-sm text-muted-foreground">{data.total === 0 ? 'No matching tasks found.' : 'No tasks on this page.'}</div>}
      </div>
      <nav aria-label="Task list pages" className="flex items-center justify-between border-t border-border p-4 text-sm text-muted-foreground">
        <span>{data.total === 0 ? 0 : (state.page - 1) * TASK_PAGE_SIZE + 1}–{Math.min(state.page * TASK_PAGE_SIZE, data.total)} of {data.total}</span>
        <div className="flex items-center gap-2">
          <span className="hidden sm:inline">Page {state.page} of {pages}</span>
          {state.page > 1 ? <Link className="btn btn-secondary" href={taskListHref(base, state, { page: state.page - 1 })}>Previous</Link> : <span className="btn btn-secondary opacity-40">Previous</span>}
          {state.page < pages ? <Link className="btn btn-secondary" href={taskListHref(base, state, { page: state.page + 1 })}>Next</Link> : <span className="btn btn-secondary opacity-40">Next</span>}
        </div>
      </nav>
    </div>
  )
}
