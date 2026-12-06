'use client'
import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { FolderPlus, FolderMinus, LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { titleCase } from '@/config/pages'
import { isDemoMode } from '@/lib/config'
import { formatDisplayDate } from '@/lib/dates'
import { loadJson, saveAssignment } from '@/lib/assignment-client'
import {
  activeAssignmentsAtRisk,
  diffSelection,
  type AssignableProject,
  type DeveloperMembershipRow,
} from '@/lib/project-assignments'
import { Modal } from '@/components/modal'
import { SearchableMultiSelect, type SelectableItem } from '@/components/searchable-multi-select'

type Payload = {
  developer_status: string
  memberships: DeveloperMembershipRow[]
  projects?: AssignableProject[]
}

type PendingRelease = { nextIds: string[]; names: string[]; total: number }

/**
 * Admin-only panel on the developer details page: lists the developer's projects and
 * lets the Admin assign / remove project memberships through set_developer_projects.
 */
export function DeveloperProjectAssignments({
  developerId,
  developerName,
  initialData,
}: {
  developerId: string
  developerName: string
  initialData?: Payload
}) {
  const router = useRouter()
  const demo = isDemoMode()
  const [data, setData] = useState<Payload | null>(initialData ?? null)
  const [loading, setLoading] = useState(!initialData)
  const [candidatesLoading, setCandidatesLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  const [removeTarget, setRemoveTarget] = useState<DeveloperMembershipRow | null>(null)
  const [pendingRelease, setPendingRelease] = useState<PendingRelease | null>(null)
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState('')

  const [version, setVersion] = useState(0)
  const reload = useCallback(() => setVersion(value => value + 1), [])

  useEffect(() => {
    if (initialData && version === 0) return
    let active = true
    loadJson<Payload>(`/api/developers/${developerId}/projects`)
      .then(payload => {
        if (!active) return
        setData(payload)
        setLoadError('')
      })
      .catch(err => {
        if (active) setLoadError(err instanceof Error ? err.message : 'Could not load project assignments')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [developerId, version, initialData])

  const memberships = useMemo(() => data?.memberships ?? [], [data])
  const developerActive = data?.developer_status === 'ACTIVE'

  const items: SelectableItem[] = useMemo(
    () =>
      (data?.projects ?? []).map(project => ({
        id: project.id,
        title: project.name,
        subtitle: project.code,
        badge: titleCase(project.status),
        searchText: `${project.code} ${project.status}`,
      })),
    [data],
  )

  function openPicker() {
    setSelected(memberships.map(m => m.project_id))
    setPendingRelease(null)
    setSaveError('')
    setPickerOpen(true)
    if (data && data.projects === undefined && !candidatesLoading) {
      setCandidatesLoading(true)
      loadJson<{ projects: AssignableProject[] }>(`/api/developers/${developerId}/projects?scope=candidates`)
        .then(payload => {
          const memberIds = new Set(memberships.map(m => m.project_id))
          const filteredProjects = (payload.projects || []).filter(
            row => row.status !== 'CANCELLED' || memberIds.has(row.id),
          )
          setData(prev => (prev ? { ...prev, projects: filteredProjects } : prev))
        })
        .catch(err => {
          setSaveError(err instanceof Error ? err.message : 'Could not load assignable projects')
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
    const result = await saveAssignment(`/api/developers/${developerId}/projects`, {
      project_ids: nextIds,
      release_active_assignments: release,
    })
    setBusy(false)
    if (result.ok) {
      toast.success('Project assignments updated')
      setPickerOpen(false)
      setRemoveTarget(null)
      setPendingRelease(null)
      reload()
      router.refresh()
      return
    }
    if (result.needsRelease) {
      const current = new Set(nextIds)
      const removed = memberships.filter(m => !current.has(m.project_id))
      setPendingRelease({
        nextIds,
        names: removed.filter(m => m.active_task_count > 0).map(m => m.name),
        total: removed.reduce((sum, m) => sum + m.active_task_count, 0),
      })
      return
    }
    setSaveError(result.error)
    toast.error(result.error)
  }

  function submitSelection(nextIds: string[]) {
    const { added, removed } = diffSelection(
      memberships.map(m => m.project_id),
      nextIds,
    )
    if (added.length === 0 && removed.length === 0) {
      setPickerOpen(false)
      return
    }
    const risk = activeAssignmentsAtRisk(
      memberships.map(m => ({ id: m.project_id, label: m.name, active_task_count: m.active_task_count })),
      removed,
    )
    if (risk.total > 0) {
      setPendingRelease({ nextIds, names: risk.affected.map(row => row.label), total: risk.total })
      return
    }
    void persist(nextIds, false)
  }

  const removeNextIds = removeTarget ? memberships.filter(m => m.project_id !== removeTarget.project_id).map(m => m.project_id) : []

  return (
    <section className="card p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-bold">Project assignments ({memberships.length})</h2>
          <p className="muted mt-1 text-xs">
            {developerName || 'This developer'} can only access projects listed here. Task assignment requires project membership.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary text-xs"
          disabled={demo || loading || Boolean(loadError)}
          onClick={openPicker}
        >
          <FolderPlus className="h-4 w-4" aria-hidden="true" /> Assign to projects
        </button>
      </div>

      {!loading && data && !developerActive && (
        <p className="mt-4 rounded-lg bg-warning p-3 text-xs text-warning-foreground">
          This developer is not ACTIVE. Only ACTIVE developers can be assigned to new projects; existing assignments can still be removed.
        </p>
      )}

      <div className="mt-4">
        {loading ? (
          <p className="muted flex items-center gap-2 text-sm" role="status">
            <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading project assignments...
          </p>
        ) : loadError ? (
          <p role="alert" className="rounded-lg bg-destructive p-3 text-sm text-destructive-foreground">
            {loadError}
          </p>
        ) : memberships.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-6 text-center">
            <p className="text-sm font-semibold">Not assigned to any project</p>
            <p className="muted mt-1 text-xs">Use “Assign to projects” to give this developer access to project work.</p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Code</th>
                  <th>Status</th>
                  <th>Assigned</th>
                  <th>Active tasks</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {memberships.map(membership => (
                  <tr key={membership.project_id}>
                    <td>
                      <Link href={`/admin/projects/${membership.project_id}?tab=team`} className="font-semibold text-primary hover:underline">
                        {membership.name}
                      </Link>
                    </td>
                    <td>{membership.code || '—'}</td>
                    <td>
                      <span className="badge">{titleCase(membership.status)}</span>
                    </td>
                    <td>{formatDisplayDate(membership.added_at) || '—'}</td>
                    <td>{membership.active_task_count}</td>
                    <td className="text-right">
                      <button
                        type="button"
                        className="btn btn-secondary px-2.5 py-1.5 text-xs"
                        disabled={demo}
                        onClick={() => {
                          setSaveError('')
                          setRemoveTarget(membership)
                        }}
                        aria-label={`Remove from ${membership.name}`}
                      >
                        <FolderMinus className="h-4 w-4" aria-hidden="true" /> Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        open={pickerOpen}
        title="Assign to projects"
        description={`Select every project ${developerName || 'this developer'} should work on. Unchecking a project removes their access.`}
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
                {busy ? 'Saving...' : 'Save assignments'}
              </button>
            </>
          )
        }
      >
        {pendingRelease ? (
          <div role="alert" className="space-y-2 rounded-lg bg-warning p-4 text-sm text-warning-foreground">
            <p className="font-semibold">Active task assignments will be released</p>
            <p>
              {developerName || 'This developer'} still has {pendingRelease.total} active task assignment(s) in{' '}
              {pendingRelease.names.join(', ') || 'the removed projects'}. Removing the project assignment will unassign them from
              those tasks.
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
              disabled={false}
              searchLabel="Search projects"
              searchPlaceholder="Search by project name or code"
              noMatchMessage="No projects match your search."
              emptyMessage={
                <>
                  <p className="font-semibold">No projects available</p>
                  <p className="mt-1 text-xs">
                    Create a project first from{' '}
                    <Link href="/admin/projects/new" className="font-semibold text-primary hover:underline">
                      New project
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
        title="Remove project assignment"
        description={removeTarget ? `${developerName || 'This developer'} will lose access to ${removeTarget.name}.` : undefined}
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
              {busy ? 'Removing...' : removeTarget && removeTarget.active_task_count > 0 ? 'Remove and release tasks' : 'Remove assignment'}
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
                  This developer is still assigned to active tasks in {removeTarget.name}. They will be unassigned from those tasks when
                  you confirm.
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
    </section>
  )
}
