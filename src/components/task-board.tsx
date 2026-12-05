'use client'
import { useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'
import { formatDisplayDate } from '@/lib/dates'
import type { Entity } from '@/types/models'
import { titleCase } from '@/config/pages'
import { taskAssigneesOf } from '@/lib/project-assignments'
import { AssigneeAvatars } from '@/components/assignee-avatars'
import { TaskAssigneesManager } from '@/components/task-assignees-manager'
import { beginTaskMove } from '@/lib/task-board-move'
import { taskDisplayId } from '@/lib/task-id'

const states = ['BACKLOG', 'ASSIGNED', 'IN_PROGRESS', 'SUBMITTED_FOR_REVIEW', 'REVISION_REQUIRED', 'APPROVED', 'CANCELLED'] as const
const developerEditableStates = new Set<string>(['BACKLOG', 'ASSIGNED', 'IN_PROGRESS', 'SUBMITTED_FOR_REVIEW', 'REVISION_REQUIRED'])

export function TaskBoard({
  rows: serverRows,
  role = 'ADMIN',
  hrefBase = '/admin/tasks',
}: {
  rows: Entity[]
  role?: 'ADMIN' | 'DEVELOPER'
  hrefBase?: string
}) {
  const router = useRouter()
  const demo = isDemoMode()
  const [overrides, setOverrides] = useState<Record<string, string>>({})
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const pendingIds = useRef(new Set<string>())

  const rows = useMemo(
    () => serverRows.map(row => (overrides[row.id] ? { ...row, status: overrides[row.id] } : row)),
    [serverRows, overrides],
  )
  const columns = useMemo(() => {
    const grouped = Object.fromEntries(states.map(status => [status, [] as Entity[]])) as Record<string, Entity[]>
    for (const row of rows) {
      if (grouped[String(row.status)]) grouped[String(row.status)].push(row)
    }
    return grouped
  }, [rows])

  async function moveTask(taskId: string, nextStatus: string) {
    if (demo) {
      toast.error('Task updates are unavailable in demo mode')
      return
    }
    const existing = rows.find(row => row.id === taskId)
    if (!existing) return
    const move = beginTaskMove(pendingIds.current, role, taskId, String(existing.status || ''), nextStatus)
    if (move === 'unchanged' || move === 'pending') return
    if (move === 'forbidden') {
      toast.error('Only Admins can approve, cancel, or reopen approved/cancelled tasks')
      return
    }

    setBusyId(taskId)
    setOverrides(prev => ({ ...prev, [taskId]: nextStatus }))

    try {
      const response = await fetch(`/api/tasks/${taskId}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      })
      const payload = (await response.json().catch(() => ({}))) as { error?: string }
      if (!response.ok) throw new Error(payload.error || 'Could not update task status')
      toast.success(`Moved to ${titleCase(nextStatus)}`)
      router.refresh()
    } catch (err) {
      setOverrides(prev => {
        const copy = { ...prev }
        delete copy[taskId]
        return copy
      })
      toast.error(err instanceof Error ? err.message : 'Could not update task status')
    } finally {
      pendingIds.current.delete(taskId)
      setBusyId(null)
    }
  }

  const selectableStates = role === 'ADMIN' ? states : states.filter(s => developerEditableStates.has(s))

  return (
    <div className="flex gap-4 overflow-x-auto pb-4" aria-label="Task board columns">
      {states.map(status => {
        const columnRows = columns[status]
        const columnAcceptsDrop = !demo && (role === 'ADMIN' || developerEditableStates.has(status))
        return (
          <section
            key={status}
            className="w-72 min-w-72 shrink-0 rounded-xl bg-slate-100 p-3"
            onDragOver={e => {
              if (columnAcceptsDrop) e.preventDefault()
            }}
            onDrop={e => {
              e.preventDefault()
              const id = draggedId || e.dataTransfer.getData('text/plain')
              setDraggedId(null)
              if (id && columnAcceptsDrop) void moveTask(id, status)
            }}
          >
            <h2 className="mb-3 flex justify-between text-sm font-bold">
              <span>{titleCase(status)}</span>
              <span className="text-slate-600">{columnRows.length}</span>
            </h2>
            <div className="space-y-3">
              {columnRows.map(row => {
                const projectName = row.project_name ? String(row.project_name) : 'No project'
                const assigneeName = row.assignee_name ? String(row.assignee_name) : ''
                const assignees = taskAssigneesOf(row as { assignees?: unknown })
                const deadline = formatDisplayDate(row.deadline)
                const isBusy = busyId === row.id
                const rowEditable = role === 'ADMIN' || developerEditableStates.has(String(row.status || status))
                return (
                  <article
                    key={row.id}
                    draggable={!demo && !isBusy && rowEditable}
                    onDragStart={e => {
                      if (!rowEditable) return
                      setDraggedId(row.id)
                      e.dataTransfer.setData('text/plain', row.id)
                    }}
                    className={`card p-4 ${!demo && rowEditable ? 'cursor-grab active:cursor-grabbing' : ''} ${isBusy ? 'opacity-60' : ''}`}
                  >
                    <Link href={`${hrefBase}/${row.id}`} className="block hover:text-indigo-600">
                      <span className="text-xs font-semibold text-indigo-600" title={String(row.id)}>{taskDisplayId(String(row.id))}</span>
                      <p className="text-sm font-semibold">{String(row.title || '')}</p>
                    </Link>
                    <p className="muted mt-1 text-xs">{projectName}</p>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <AssigneeAvatars
                        assignees={assignees.length > 0 ? assignees : assigneeName ? [{ id: `${row.id}-name`, name: assigneeName }] : []}
                      />
                      {deadline && <span className="muted">Due {deadline}</span>}
                    </div>
                    {role === 'ADMIN' && (
                      <div className="mt-2">
                        <TaskAssigneesManager taskId={row.id} taskTitle={String(row.title || 'task')} compact label="Assign" />
                      </div>
                    )}
                    {rowEditable && (
                      <div className="mt-3">
                        <label className="sr-only" htmlFor={`board-status-${row.id}`}>
                          Move {String(row.title || 'task')}
                        </label>
                        <select
                          id={`board-status-${row.id}`}
                          disabled={demo || isBusy}
                          className="input !py-1.5 text-xs"
                          value={String(row.status || status)}
                          onChange={e => void moveTask(row.id, e.target.value)}
                        >
                          {selectableStates.map(option => (
                            <option key={option} value={option}>
                              {titleCase(option)}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </article>
                )
              })}
              {columnRows.length === 0 && <p className="muted py-5 text-center text-xs">No tasks</p>}
            </div>
          </section>
        )
      })}
    </div>
  )
}
