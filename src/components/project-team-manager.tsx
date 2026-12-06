'use client'
import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { LoaderCircle, UserMinus, UserPlus } from 'lucide-react'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'
import { formatDisplayDate } from '@/lib/dates'
import { loadJson, saveAssignment } from '@/lib/assignment-client'
import { activeAssignmentsAtRisk, diffSelection, type AssignableDeveloper, type ProjectMemberRow } from '@/lib/project-assignments'
import { developerStatusBadgeClass, developerStatusLabel } from '@/lib/developer-status'
import type { DeveloperLifecycleStatus } from '@/lib/invitations'
import { Modal } from '@/components/modal'
import { SearchableMultiSelect, type SelectableItem } from '@/components/searchable-multi-select'

type TeamPayload = {
  members: ProjectMemberRow[]
  developers?: AssignableDeveloper[]
  project_status: string
}

type PendingRelease = { nextIds: string[]; names: string[]; total: number }

function statusBadge(status: string) {
  const lifecycle = (status === 'ACTIVE' ? 'ACTIVE' : 'INACTIVE') as DeveloperLifecycleStatus
  return <span className={`badge ${developerStatusBadgeClass(lifecycle)}`}>{developerStatusLabel(lifecycle)}</span>
}

/**
 * Admin-only project team management: lists assigned developers and lets the Admin
 * assign / remove them through the atomic set_project_members RPC.
 */
export function ProjectTeamManager({
  projectId,
  projectName,
  variant = 'team',
  initialData,
}: {
  projectId: string
  projectName: string
  variant?: 'team' | 'summary'
  initialData?: TeamPayload
}) {
  const router = useRouter()
  const demo = isDemoMode()
  const [data, setData] = useState<TeamPayload | null>(initialData ?? null)
  const [loading, setLoading] = useState(!initialData)
  const [candidatesLoading, setCandidatesLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [removeTarget, setRemoveTarget] = useState<ProjectMemberRow | null>(null)
  const [pendingRelease, setPendingRelease] = useState<PendingRelease | null>(null)
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState('')

  const [version, setVersion] = useState(0)
  const reload = useCallback(() => setVersion(value => value + 1), [])

  useEffect(() => {
    if (initialData && version === 0) return
    let active = true
    loadJson<TeamPayload>(`/api/projects/${projectId}/members`)
      .then(payload => {
        if (!active) return
        setData(payload)
        setLoadError('')
      })
      .catch(err => {
        if (active) setLoadError(err instanceof Error ? err.message : 'Could not load project team')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [projectId, version, initialData])

  const members = useMemo(() => data?.members ?? [], [data])
  const cancelled = data?.project_status === 'CANCELLED'

  const items: SelectableItem[] = useMemo(() => {
    const active = (data?.developers ?? []).map(dev => ({
      id: dev.id,
      title: dev.full_name,
      subtitle: dev.email,
      meta: dev.job_title,
      badge: members.some(m => m.developer_id === dev.id) ? 'Assigned' : null,
    }))
    const activeIds = new Set(active.map(item => item.id))
    // Members whose account is no longer active stay listed so Admin can remove them.
    const inactive = members
      .filter(m => !activeIds.has(m.developer_id))
      .map(m => ({
        id: m.developer_id,
        title: m.full_name,
        subtitle: m.email,
        meta: m.job_title,
        badge: 'Inactive',
      }))
    return [...active, ...inactive]
  }, [data, members])

  function openPicker() {
    setSelected(members.map(m => m.developer_id))
    setPendingRelease(null)
    setSaveError('')
    setPickerOpen(true)
    if (data && data.developers === undefined && !candidatesLoading) {
      setCandidatesLoading(true)
      loadJson<{ developers: AssignableDeveloper[] }>(`/api/projects/${projectId}/members?scope=candidates`)
        .then(payload => {
          setData(prev => (prev ? { ...prev, developers: payload.developers } : prev))
        })
        .catch(err => {
          setSaveError(err instanceof Error ? err.message : 'Could not load assignable developers')
        })
        .finally(() => {
          setCandidatesLoading(false)
        })
    }
  }

  function closeAll() {
    if (busy) return
    setPickerOpen(false)
    setRemoveTarget(null)
    setPendingRelease(null)
    setSaveError('')
  }

  async function persist(nextIds: string[], release: boolean) {
    setBusy(true)
    setSaveError('')
    const result = await saveAssignment(`/api/projects/${projectId}/members`, {
      developer_ids: nextIds,
      release_active_assignments: release,
    })
    setBusy(false)
    if (result.ok) {
      toast.success('Project team updated')
      setPickerOpen(false)
      setRemoveTarget(null)
      setPendingRelease(null)
      reload()
      router.refresh()
      return
    }
    if (result.needsRelease) {
      // Server-side backstop: show the explicit warning before releasing assignments.
      const current = new Set(nextIds)
      const removed = members.filter(m => !current.has(m.developer_id))
      setPendingRelease({
        nextIds,
        names: removed.filter(m => m.active_task_count > 0).map(m => m.full_name),
        total: removed.reduce((sum, m) => sum + m.active_task_count, 0),
      })
      return
    }
    setSaveError(result.error)
    toast.error(result.error)
  }

  function submitSelection(nextIds: string[]) {
    const { added, removed } = diffSelection(
      members.map(m => m.developer_id),
      nextIds,
    )
    if (removed.length === 0 && added.length === 0) {
      setPickerOpen(false)
      return
    }
    const risk = activeAssignmentsAtRisk(
      members.map(m => ({ id: m.developer_id, label: m.full_name, active_task_count: m.active_task_count })),
      removed,
    )
    if (risk.total > 0) {
      setPendingRelease({ nextIds, names: risk.affected.map(row => row.label), total: risk.total })
      return
    }
    void persist(nextIds, false)
  }

  function requestRemove(member: ProjectMemberRow) {
    setSaveError('')
    setRemoveTarget(member)
  }

  const removeNextIds = removeTarget ? members.filter(m => m.developer_id !== removeTarget.developer_id).map(m => m.developer_id) : []

  const assignButton = (
    <button
      type="button"
      className="btn btn-primary text-xs"
      disabled={demo || loading || Boolean(loadError) || cancelled}
      onClick={openPicker}
      title={cancelled ? 'Cancelled projects cannot receive new developers' : undefined}
    >
      <UserPlus className="h-4 w-4" aria-hidden="true" /> Assign Developers
    </button>
  )

  return (
    <>
      {variant === 'summary' ? (
        <div className="min-w-0">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="label !mb-0">Assigned developers ({members.length})</p>
            <div className="flex flex-wrap items-center gap-2">
              <Link href={`/admin/projects/${projectId}?tab=team`} className="text-xs font-semibold text-primary hover:underline">
                Manage team
              </Link>
              {assignButton}
            </div>
          </div>
          {loading ? (
            <p className="muted flex items-center gap-2 text-sm" role="status">
              <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading team...
            </p>
          ) : loadError ? (
            <p role="alert" className="text-sm text-destructive-foreground">
              {loadError}
            </p>
          ) : members.length === 0 ? (
            <p className="muted text-sm">No developers assigned to this project yet. Use “Assign Developers” to build the team.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {members.map(member => (
                <span key={member.developer_id} className="badge" title={member.email}>
                  {member.full_name}
                </span>
              ))}
            </div>
          )}
        </div>
      ) : (
        <section className="card max-w-4xl p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-bold">Project team ({members.length})</h2>
              <p className="muted text-xs">
                Only assigned developers can access this project. Task assignees must come from this team.
              </p>
            </div>
            {assignButton}
          </div>

          {loading ? (
            <p className="muted flex items-center gap-2 text-sm" role="status">
              <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading team...
            </p>
          ) : loadError ? (
            <p role="alert" className="rounded-lg bg-destructive p-3 text-sm text-destructive-foreground">
              {loadError}
            </p>
          ) : members.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-6 text-center">
              <p className="text-sm font-semibold">No developers assigned yet</p>
              <p className="muted mt-1 text-xs">
                Assign ACTIVE developers to give them access to this project and make them available for task assignment.
              </p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Developer</th>
                    <th>Job title</th>
                    <th>Status</th>
                    <th>Assigned</th>
                    <th>Active tasks</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {members.map(member => (
                    <tr key={member.developer_id}>
                      <td>
                        <Link href={`/admin/developers/${member.developer_id}`} className="font-semibold text-primary hover:underline">
                          {member.full_name}
                        </Link>
                        <p className="muted text-xs">{member.email}</p>
                      </td>
                      <td>{member.job_title || '—'}</td>
                      <td>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="badge">Assigned</span>
                          {statusBadge(member.status)}
                        </div>
                      </td>
                      <td>{formatDisplayDate(member.added_at) || '—'}</td>
                      <td>{member.active_task_count}</td>
                      <td className="text-right">
                        <button
                          type="button"
                          className="btn btn-secondary px-2.5 py-1.5 text-xs"
                          disabled={demo}
                          onClick={() => requestRemove(member)}
                          aria-label={`Remove ${member.full_name} from project`}
                        >
                          <UserMinus className="h-4 w-4" aria-hidden="true" /> Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <Modal
        open={pickerOpen}
        title="Assign developers"
        description={`Choose the ACTIVE developers who work on ${projectName}. Unchecking a developer removes their project access.`}
        busy={busy}
        onClose={closeAll}
        footer={
          pendingRelease ? (
            <>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setPendingRelease(null)}>
                Back
              </button>
              <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void persist(pendingRelease.nextIds, true)}>
                {busy ? 'Saving...' : 'Remove and release task assignments'}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={closeAll}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary" disabled={busy || loading || candidatesLoading} onClick={() => submitSelection(selected)}>
                {busy ? 'Saving...' : 'Save team'}
              </button>
            </>
          )
        }
      >
        {pendingRelease ? (
          <div role="alert" className="space-y-2 rounded-lg bg-warning p-4 text-sm text-warning-foreground">
            <p className="font-semibold">Active task assignments will be released</p>
            <p>
              {pendingRelease.names.join(', ') || 'The removed developers'}{' '}
              {pendingRelease.names.length === 1 ? 'has' : 'have'} {pendingRelease.total} active task assignment(s) in this
              project. Removing them from the project will unassign them from those tasks.
            </p>
            <p className="text-xs">
              Submissions, time entries, activity history, and assignments on approved or cancelled tasks are kept untouched.
            </p>
          </div>
        ) : (
          <>
            <SearchableMultiSelect
              items={items}
              selected={selected}
              onChange={setSelected}
              loading={loading || candidatesLoading}
              searchLabel="Search developers"
              searchPlaceholder="Search by name or email"
              noMatchMessage="No developers match your search."
              emptyMessage={
                <>
                  <p className="font-semibold">No active developers available</p>
                  <p className="mt-1 text-xs">
                    Invite and activate a developer first from{' '}
                    <Link href="/admin/developers" className="font-semibold text-primary hover:underline">
                      Developers
                    </Link>
                    .
                  </p>
                </>
              }
            />
            {saveError && (
              <p role="alert" className="mt-3 rounded-lg bg-destructive p-3 text-sm text-destructive-foreground">
                {saveError}
              </p>
            )}
          </>
        )}
      </Modal>

      <Modal
        open={Boolean(removeTarget)}
        title="Remove from project"
        description={removeTarget ? `${removeTarget.full_name} will lose access to ${projectName}.` : undefined}
        busy={busy}
        onClose={closeAll}
        footer={
          <>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={closeAll}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy}
              onClick={() => removeTarget && void persist(removeNextIds, removeTarget.active_task_count > 0)}
            >
              {busy ? 'Removing...' : removeTarget && removeTarget.active_task_count > 0 ? 'Remove and release tasks' : 'Remove developer'}
            </button>
          </>
        }
      >
        {removeTarget && (
          <div className="space-y-3 text-sm">
            {removeTarget.active_task_count > 0 ? (
              <div role="alert" className="rounded-lg bg-warning p-4 text-warning-foreground">
                <p className="font-semibold">{removeTarget.active_task_count} active task assignment(s)</p>
                <p className="mt-1">
                  {removeTarget.full_name} is still assigned to active tasks in this project. They will be unassigned from those tasks
                  when you confirm.
                </p>
              </div>
            ) : (
              <p>This developer has no active task assignments in this project.</p>
            )}
            <p className="muted text-xs">
              Submissions, time entries, audit records, and assignments on approved or cancelled tasks are preserved.
            </p>
            {saveError && (
              <p role="alert" className="rounded-lg bg-destructive p-3 text-destructive-foreground">
                {saveError}
              </p>
            )}
          </div>
        )}
      </Modal>
    </>
  )
}
