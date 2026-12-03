'use client'
import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'
import { formatDisplayDate } from '@/lib/dates'
import type { Entity } from '@/types/models'
import { titleCase } from '@/config/pages'

const states = ['BACKLOG', 'ASSIGNED', 'IN_PROGRESS', 'SUBMITTED_FOR_REVIEW', 'REVISION_REQUIRED', 'APPROVED', 'CANCELLED'] as const

export function TaskBoard({ rows: serverRows }: { rows: Entity[] }) {
  const router = useRouter()
  const demo = isDemoMode()
  const [overrides, setOverrides] = useState<Record<string, string>>({})
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const rows = serverRows.map(row => (overrides[row.id] ? { ...row, status: overrides[row.id] } : row))

  async function moveTask(taskId: string, nextStatus: string) {
    if (demo) {
      toast.error('Task updates are unavailable in demo mode')
      return
    }
    const existing = rows.find(row => row.id === taskId)
    if (!existing || existing.status === nextStatus) return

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
      setBusyId(null)
    }
  }

  return (
    <div className="flex gap-4 overflow-x-auto pb-4" aria-label="Task board columns">
      {states.map(status => {
        const columnRows = rows.filter(r => r.status === status)
        return (
          <section
            key={status}
            className="w-72 min-w-72 shrink-0 rounded-xl bg-slate-100 p-3"
            onDragOver={e => {
              if (!demo) e.preventDefault()
            }}
            onDrop={e => {
              e.preventDefault()
              const id = draggedId || e.dataTransfer.getData('text/plain')
              setDraggedId(null)
              if (id) void moveTask(id, status)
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
                const deadline = formatDisplayDate(row.deadline)
                const isBusy = busyId === row.id
                return (
                  <article
                    key={row.id}
                    draggable={!demo && !isBusy}
                    onDragStart={e => {
                      setDraggedId(row.id)
                      e.dataTransfer.setData('text/plain', row.id)
                    }}
                    className={`card p-4 ${!demo ? 'cursor-grab active:cursor-grabbing' : ''} ${isBusy ? 'opacity-60' : ''}`}
                  >
                    <Link href={`/admin/tasks/${row.id}`} className="block hover:text-indigo-600">
                      <p className="text-sm font-semibold">{String(row.title || '')}</p>
                    </Link>
                    <p className="muted mt-1 text-xs">{projectName}</p>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className={assigneeName ? 'text-indigo-600' : 'muted'}>
                        {assigneeName || 'Unassigned'}
                      </span>
                      {deadline && <span className="muted">Due {deadline}</span>}
                    </div>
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
                        {states.map(option => (
                          <option key={option} value={option}>
                            {titleCase(option)}
                          </option>
                        ))}
                      </select>
                    </div>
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
