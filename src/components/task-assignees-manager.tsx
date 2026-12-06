'use client'
import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Users } from 'lucide-react'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'
import { loadJson, saveAssignment } from '@/lib/assignment-client'
import { isFinalTaskStatus, type AssignableDeveloper } from '@/lib/project-assignments'
import { Modal } from '@/components/modal'
import { SearchableMultiSelect, type SelectableItem } from '@/components/searchable-multi-select'

type Payload = {
  project_id: string
  task_status: string
  assignee_ids: string[]
  candidates: Array<AssignableDeveloper & { status: string }>
}

/**
 * Admin-only quick assignee editor for a single task (task details, project tasks tab, task board).
 * Only developers who are already members of the task's project can be selected.
 */
export function TaskAssigneesManager({
  taskId,
  taskTitle,
  compact = false,
  label = 'Assignees',
}: {
  taskId: string
  taskTitle: string
  compact?: boolean
  label?: string
}) {
  const router = useRouter()
  const demo = isDemoMode()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [payload, setPayload] = useState<Payload | null>(null)
  const [selected, setSelected] = useState<string[]>([])

  async function openDialog() {
    setOpen(true)
    setLoading(true)
    setError('')
    try {
      const data = await loadJson<Payload>(`/api/tasks/${taskId}/assignees`)
      setPayload(data)
      setSelected(data.assignee_ids)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load assignees')
    } finally {
      setLoading(false)
    }
  }

  function close() {
    if (busy) return
    setOpen(false)
  }

  async function save() {
    setBusy(true)
    setError('')
    const result = await saveAssignment(`/api/tasks/${taskId}/assignees`, { developer_ids: selected })
    setBusy(false)
    if (!result.ok) {
      setError(result.error)
      toast.error(result.error)
      return
    }
    toast.success('Task assignees updated')
    setOpen(false)
    router.refresh()
  }

  const locked = payload ? isFinalTaskStatus(payload.task_status) : false
  const items: SelectableItem[] = (payload?.candidates ?? []).map(dev => ({
    id: dev.id,
    title: dev.full_name,
    subtitle: dev.email,
    meta: dev.job_title,
    badge: dev.status === 'ACTIVE' ? null : 'Inactive',
  }))

  return (
    <>
      <button
        type="button"
        className={`btn btn-secondary ${compact ? 'px-2.5 py-1.5 text-xs' : 'text-xs'}`}
        disabled={demo}
        onClick={() => void openDialog()}
        aria-label={`Manage assignees for ${taskTitle}`}
      >
        <Users className="h-4 w-4" aria-hidden="true" /> {label}
      </button>
      <Modal
        open={open}
        title="Task assignees"
        description={`Only ACTIVE developers assigned to this project can be added to “${taskTitle}”.`}
        busy={busy}
        onClose={close}
        footer={
          <>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={close}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary" disabled={busy || loading || !payload || locked} onClick={() => void save()}>
              {busy ? 'Saving...' : 'Save assignees'}
            </button>
          </>
        }
      >
        {locked && (
          <p className="mb-3 rounded-lg bg-warning p-3 text-xs text-warning-foreground">
            Assignees of approved or cancelled tasks are kept as history and cannot be changed.
          </p>
        )}
        {(payload || loading) && (
          <SearchableMultiSelect
            items={items}
            selected={selected}
            onChange={setSelected}
            loading={loading}
            disabled={locked}
            searchLabel="Search project members"
            searchPlaceholder="Search by name or email"
            noMatchMessage="No project members match your search."
            emptyMessage={
              <>
                <p className="font-semibold">No developers are assigned to this project yet</p>
                <p className="mt-1 text-xs">
                  Assign developers to the project first from the{' '}
                  <Link
                    href={payload ? `/admin/projects/${payload.project_id}?tab=team` : '/admin/projects'}
                    className="font-semibold text-primary hover:underline"
                  >
                    project Team tab
                  </Link>
                  , then return here to assign tasks.
                </p>
              </>
            }
          />
        )}
        {error && (
          <p role="alert" className="mt-3 rounded-lg bg-destructive p-3 text-sm text-destructive-foreground">
            {error}
          </p>
        )}
      </Modal>
    </>
  )
}
