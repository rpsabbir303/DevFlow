'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'
import { titleCase } from '@/config/pages'

const adminStatuses = [
  'BACKLOG',
  'ASSIGNED',
  'IN_PROGRESS',
  'SUBMITTED_FOR_REVIEW',
  'REVISION_REQUIRED',
  'APPROVED',
  'CANCELLED',
] as const

const developerStatuses = [
  'BACKLOG',
  'ASSIGNED',
  'IN_PROGRESS',
  'SUBMITTED_FOR_REVIEW',
  'REVISION_REQUIRED',
] as const

export function TaskStatusControl({
  id,
  status,
  role,
}: {
  id: string
  status: string
  role: 'ADMIN' | 'DEVELOPER'
}) {
  const router = useRouter()
  const demo = isDemoMode()
  const [current, setCurrent] = useState(status)
  const [busy, setBusy] = useState(false)

  async function updateStatus(nextStatus: string) {
    setBusy(true)
    try {
      const response = await fetch(`/api/tasks/${id}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      })
      const payload = (await response.json().catch(() => ({}))) as { error?: string }
      if (!response.ok) throw new Error(payload.error || 'Could not update task status')
      setCurrent(nextStatus)
      toast.success(`Task marked ${titleCase(nextStatus)}`)
      router.refresh()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Status update failed')
    } finally {
      setBusy(false)
    }
  }

  if (role === 'DEVELOPER' && (current === 'APPROVED' || current === 'CANCELLED')) {
    return (
      <span className="badge self-center" title="Verified or closed tasks are managed by an Admin">
        {titleCase(current)}
      </span>
    )
  }

  const options = role === 'ADMIN' ? adminStatuses : developerStatuses

  return (
    <div className="flex items-center gap-2">
      <label className="sr-only" htmlFor="task-detail-status">
        Task status
      </label>
      <select
        id="task-detail-status"
        disabled={busy || demo}
        className="input !w-auto"
        value={current}
        onChange={e => void updateStatus(e.target.value)}
      >
        {options.map(item => (
          <option key={item} value={item}>
            {titleCase(item)}
          </option>
        ))}
      </select>
    </div>
  )
}
