'use client'
import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useForm, useWatch, type Resolver } from 'react-hook-form'
import { toast } from 'sonner'
import { isDemoMode } from '@/lib/config'
import { dhakaToday } from '@/lib/dates'
import { fields, schemas, type FormKind } from '@/lib/forms'
import { titleCase } from '@/config/pages'
import { SearchableMultiSelect, type SelectableItem } from '@/components/searchable-multi-select'

type Choice = {
  id: string
  label: string
  client_id?: string
  project_id?: string
  project_ids?: string[]
  status?: string
  email?: string
  job_title?: string | null
}
type Props = {
  kind: FormKind
  initial?: Record<string, unknown>
  id?: string
  choices?: Record<string, Choice[]>
  role?: 'ADMIN' | 'DEVELOPER'
  redirectTo?: string
}
const emptyChoices: Record<string, Choice[]> = {}
const DEV_TASK_STATUSES = ['BACKLOG', 'ASSIGNED', 'IN_PROGRESS', 'SUBMITTED_FOR_REVIEW', 'REVISION_REQUIRED']

const formResolver = (kind: FormKind): Resolver<Record<string, unknown>> => async values => {
  const parsed = schemas[kind].safeParse(values)
  if (parsed.success) return { values: parsed.data, errors: {} }
  const errorMap: Record<string, { type: string; message: string }> = {}
  for (const issue of parsed.error.issues) {
    const key = String(issue.path[0] || '_form')
    if (!errorMap[key]) errorMap[key] = { type: 'validation', message: issue.message }
  }
  return { values: {}, errors: errorMap }
}

function sanitizeInitial(initial?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!initial) return undefined
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(initial)) {
    out[key] = value === null ? '' : value
  }
  return out
}

export function RecordForm({ kind, initial, id, choices = emptyChoices, role = 'ADMIN', redirectTo }: Props) {
  const demo = isDemoMode()
  const router = useRouter()
  const hasProvidedChoices = Object.keys(choices).length > 0
  const [loadedChoices, setLoadedChoices] = useState<Record<string, Choice[]>>(choices)
  const [choicesLoading, setChoicesLoading] = useState(!hasProvidedChoices && !demo)
  const [choicesError, setChoicesError] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const supportsAttachments = !id && (kind === 'submissions' || kind === 'completed_work')

  const sanitizedDefaultValues = useMemo(
    () =>
      sanitizeInitial(initial) || {
        status: kind === 'clients' ? 'ACTIVE' : kind === 'projects' ? 'PLANNING' : 'BACKLOG',
        priority: 'MEDIUM',
        work_date: dhakaToday(),
      },
    [initial, kind],
  )

  const {
    control,
    register,
    handleSubmit,
    reset,
    setValue,
    formState: { errors, dirtyFields },
  } = useForm<Record<string, unknown>>({
    resolver: formResolver(kind),
    defaultValues: sanitizedDefaultValues,
  })

  useEffect(() => {
    if (hasProvidedChoices || demo) return
    let active = true
    fetch(`/api/options?kind=${kind}`)
      .then(async response => {
        if (!response.ok) {
          const payload = (await response.json().catch(() => ({}))) as { error?: string }
          throw new Error(payload.error || 'Could not load form options')
        }
        return response.json() as Promise<Record<string, Choice[]>>
      })
      .then(data => {
        if (active) setLoadedChoices(data)
      })
      .catch(err => {
        if (active) setChoicesError(err instanceof Error ? err.message : 'Could not load form options')
      })
      .finally(() => {
        if (active) setChoicesLoading(false)
      })
    return () => {
      active = false
    }
  }, [hasProvidedChoices, demo, kind])

  useEffect(() => {
    if (!initial) return
    for (const field of fields[kind]) {
      if ((field.type === 'select' || field.type === 'multi-select') && !dirtyFields[field.name]) {
        const val = sanitizedDefaultValues[field.name]
        if (val !== undefined) setValue(field.name, val)
      }
    }
  }, [loadedChoices, initial, kind, sanitizedDefaultValues, setValue, dirtyFields])

  const selectedClientId = useWatch({ control, name: 'client_id' })
  const selectedProjectId = useWatch({ control, name: 'project_id' })
  const watchedAssignees = useWatch({ control, name: 'assigned_developer_ids' })
  const selectedAssignees = useMemo(
    () => (Array.isArray(watchedAssignees) ? watchedAssignees.map(item => String(item)) : []),
    [watchedAssignees],
  )

  // Assignee choices are always limited to members of the selected project (Admin-only field).
  const assigneeItems = useMemo<SelectableItem[]>(() => {
    if (kind !== 'tasks' || !selectedProjectId) return []
    const selectedSet = new Set(selectedAssignees)
    return (loadedChoices.assigned_developer_ids || [])
      .filter(choice => choice.project_ids?.includes(String(selectedProjectId)))
      .filter(choice => choice.status === 'ACTIVE' || choice.status === undefined || selectedSet.has(choice.id))
      .map(choice => ({
        id: choice.id,
        title: choice.label,
        subtitle: choice.email,
        meta: choice.job_title,
        badge: choice.status && choice.status !== 'ACTIVE' ? 'Inactive' : null,
      }))
  }, [kind, selectedProjectId, loadedChoices.assigned_developer_ids, selectedAssignees])

  useEffect(() => {
    if (kind !== 'tasks' || role !== 'ADMIN' || choicesLoading || !loadedChoices.assigned_developer_ids) return
    const allowed = new Set(assigneeItems.map(item => item.id))
    const pruned = selectedAssignees.filter(idValue => allowed.has(idValue))
    if (pruned.length !== selectedAssignees.length) {
      setValue('assigned_developer_ids', pruned, { shouldDirty: true })
    }
  }, [kind, role, choicesLoading, loadedChoices.assigned_developer_ids, assigneeItems, selectedAssignees, setValue])

  useEffect(() => {
    if (kind !== 'completed_work' || !selectedClientId || !selectedProjectId) return
    const projects = loadedChoices.project_id || []
    const match = projects.find(p => p.id === String(selectedProjectId))
    if (match && match.client_id && match.client_id !== String(selectedClientId)) {
      setValue('project_id', '')
    }
  }, [kind, selectedClientId, selectedProjectId, loadedChoices.project_id, setValue])

  async function submit(values: Record<string, unknown>) {
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/records', {
        method: id ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, id, values }),
      })
      const result = (await response.json().catch(() => ({}))) as { id?: string; error?: string }
      if (!response.ok || !result.id) throw new Error(result.error || 'Could not save')

      if (supportsAttachments && files.length > 0) {
        const failed: string[] = []
        for (const file of files) {
          const form = new FormData()
          form.append('parentKind', kind)
          form.append('parentId', result.id)
          form.append('file', file)
          const uploadRes = await fetch('/api/attachments', { method: 'POST', body: form })
          if (!uploadRes.ok) {
            const payload = (await uploadRes.json().catch(() => ({}))) as { error?: string }
            failed.push(`${file.name}: ${payload.error || 'upload failed'}`)
          }
        }
        if (failed.length > 0) {
          toast.warning(`Work saved, but some attachments failed: ${failed.join('; ')}`)
        } else {
          toast.success('Work and evidence submitted')
        }
      } else {
        toast.success(id ? 'Changes saved' : 'Record created')
      }

      if (kind === 'time_entries' && !id) {
        reset(sanitizedDefaultValues)
      } else if (redirectTo) {
        router.push(redirectTo)
      } else if (kind === 'submissions') {
        router.push(`/developer/my-submissions/${result.id}`)
      } else if (kind === 'completed_work') {
        router.push(`/developer/my-submissions/work_${result.id}`)
      } else if (kind === 'time_entries') {
        router.push('/developer/time-tracking')
      } else if (role === 'DEVELOPER' && kind === 'tasks') {
        router.push(`/developer/my-tasks/${result.id}`)
      } else if (role === 'DEVELOPER' && kind === 'projects') {
        router.push(`/developer/projects/${result.id}`)
      } else {
        router.push(`/admin/${kind}`)
      }
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card max-w-3xl p-6" onSubmit={handleSubmit(submit)} noValidate>
      {choicesError && (
        <p role="alert" className="mb-5 rounded-lg bg-warning p-3 text-sm text-warning-foreground">
          {choicesError}
        </p>
      )}
      <div className="grid gap-5 sm:grid-cols-2">
        {fields[kind]
          .filter(field => !field.editOnly || Boolean(id))
          .map(field => {
            const fieldError = errors[field.name]?.message
            const errorId = `${field.name}-error`
            const isForeignSelect = field.type === 'select'
            let selectChoices = loadedChoices[field.name] || []
            if (!id && field.name === 'client_id') {
              const current = String(sanitizedDefaultValues.client_id || '')
              selectChoices = selectChoices.filter(choice => choice.status !== 'ARCHIVED' || choice.id === current)
            }
            if (!id && field.name === 'project_id') {
              const current = String(sanitizedDefaultValues.project_id || '')
              selectChoices = selectChoices.filter(choice => choice.status !== 'CANCELLED' || choice.id === current)
            }
            if (kind === 'completed_work' && field.name === 'project_id' && selectedClientId) {
              selectChoices = selectChoices.filter(choice => !choice.client_id || choice.client_id === String(selectedClientId))
            }
            // Task assignment is an Admin-only workflow; developers never see this field.
            if (kind === 'tasks' && field.name === 'assigned_developer_ids') {
              if (role !== 'ADMIN') return null
              return (
                <div key={field.name} className="sm:col-span-2">
                  <label className="label" htmlFor="assignee-search">
                    Assignees
                    <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">
                      (ACTIVE developers assigned to the selected project)
                    </span>
                  </label>
                  {!selectedProjectId && !choicesLoading ? (
                    <p className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
                      Select a project first to choose from its assigned developers.
                    </p>
                  ) : (
                    <SearchableMultiSelect
                      items={assigneeItems}
                      selected={selectedAssignees}
                      onChange={ids => setValue('assigned_developer_ids', ids, { shouldDirty: true })}
                      loading={choicesLoading}
                      searchLabel="Search project developers"
                      searchPlaceholder="Search by name or email"
                      noMatchMessage="No project developers match your search."
                      maxHeightClass="max-h-56"
                      emptyMessage={
                        <>
                          <p className="font-semibold">No active developers are assigned to this project</p>
                          <p className="mt-1 text-xs">
                            Assign developers from the{' '}
                            <Link
                              href={`/admin/projects/${String(selectedProjectId)}?tab=team`}
                              className="font-semibold text-primary hover:underline"
                            >
                              project Team tab
                            </Link>{' '}
                            before assigning tasks.
                          </p>
                        </>
                      }
                    />
                  )}
                  {errors[field.name]?.message && (
                    <p role="alert" className="mt-1 text-xs text-destructive-foreground">
                      {String(errors[field.name]?.message)}
                    </p>
                  )}
                </div>
              )
            }

            // Developer field-level locks for Admin-owned identity fields (enforced server-side + DB trigger)
            const isLockedText = role === 'DEVELOPER' && kind === 'projects' && Boolean(id) && field.name === 'code'
            const isLockedSelect =
              role === 'DEVELOPER' &&
              Boolean(id) &&
              ((kind === 'projects' && field.name === 'client_id') || (kind === 'tasks' && field.name === 'project_id'))

            if (isLockedSelect) {
              const currentId = String(sanitizedDefaultValues[field.name] || '')
              selectChoices = selectChoices.filter(choice => choice.id === currentId)
            }

            let optionList = field.options
            if (optionList && role === 'DEVELOPER' && kind === 'projects' && field.name === 'status') {
              optionList = optionList.filter(o => o !== 'CANCELLED')
            }
            if (optionList && role === 'DEVELOPER' && kind === 'tasks' && field.name === 'status') {
              const initialStatus = String(sanitizedDefaultValues.status || '')
              if (initialStatus === 'APPROVED' || initialStatus === 'CANCELLED') {
                optionList = [initialStatus]
              } else {
                optionList = DEV_TASK_STATUSES
              }
            }

            return (
              <div key={field.name} className={field.type === 'textarea' ? 'sm:col-span-2' : ''}>
                <label className="label" htmlFor={field.name}>
                  {field.label}
                  {field.required ? ' *' : ''}
                  {(isLockedText || isLockedSelect) && (
                    <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">(Managed by Admin)</span>
                  )}
                </label>
                {field.type === 'multi-select' ? (
                  <select
                    id={field.name}
                    className="input min-h-32"
                    multiple
                    aria-invalid={Boolean(fieldError)}
                    aria-describedby={fieldError ? errorId : undefined}
                    {...register(field.name)}
                  >
                    {selectChoices.map(choice => (
                      <option key={choice.id} value={choice.id}>
                        {choice.label}
                      </option>
                    ))}
                  </select>
                ) : isForeignSelect ? (
                  <select
                    id={field.name}
                    className={`input ${isLockedSelect ? 'bg-muted text-muted-foreground' : ''}`}
                    required={field.required}
                    disabled={choicesLoading}
                    aria-invalid={Boolean(fieldError)}
                    aria-describedby={fieldError ? errorId : undefined}
                    {...register(field.name)}
                  >
                    {!isLockedSelect && (
                      <option value="">
                        {choicesLoading
                          ? `Loading ${field.label.toLowerCase()}...`
                          : selectChoices.length === 0
                            ? `No ${field.label.toLowerCase()} available`
                            : `Select ${field.label.toLowerCase()}`}
                      </option>
                    )}
                    {selectChoices.map(choice => (
                      <option key={choice.id} value={choice.id}>
                        {choice.label}
                      </option>
                    ))}
                  </select>
                ) : optionList ? (
                  <select
                    id={field.name}
                    className="input"
                    aria-invalid={Boolean(fieldError)}
                    aria-describedby={fieldError ? errorId : undefined}
                    {...register(field.name)}
                  >
                    {optionList.map(option => (
                      <option key={option} value={option}>
                        {titleCase(option)}
                      </option>
                    ))}
                  </select>
                ) : field.type === 'textarea' ? (
                  <textarea
                    id={field.name}
                    className="input min-h-28"
                    aria-invalid={Boolean(fieldError)}
                    aria-describedby={fieldError ? errorId : undefined}
                    {...register(field.name)}
                  />
                ) : (
                  <input
                    id={field.name}
                    className={`input ${isLockedText ? 'bg-muted text-muted-foreground' : ''}`}
                    type={field.type || 'text'}
                    placeholder={field.placeholder}
                    min={field.min}
                    max={field.max}
                    step={field.type === 'number' ? '0.01' : undefined}
                    readOnly={isLockedText}
                    required={field.required}
                    aria-invalid={Boolean(fieldError)}
                    aria-describedby={fieldError ? errorId : undefined}
                    {...register(field.name)}
                  />
                )}
                {fieldError && (
                  <p id={errorId} role="alert" className="mt-1 text-xs text-destructive-foreground">
                    {String(fieldError)}
                  </p>
                )}
              </div>
            )
          })}

        {supportsAttachments && (
          <div className="sm:col-span-2">
            <label className="label" htmlFor="evidence-files">
              Evidence attachments (optional, up to 10 MiB each)
            </label>
            <input
              id="evidence-files"
              type="file"
              multiple
              disabled={demo || busy}
              accept=".png,.jpg,.jpeg,.webp,.pdf,.txt,.zip"
              className="input"
              onChange={event => {
                const picked = Array.from(event.target.files || []).slice(0, 10)
                setFiles(picked)
              }}
            />
            {files.length > 0 && (
              <p className="muted mt-2 text-xs">
                Selected: {files.map(file => file.name).join(', ')}
              </p>
            )}
          </div>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-5 rounded-lg bg-destructive p-3 text-sm text-destructive-foreground">
          {error}
        </p>
      )}
      {demo && <p className="muted mt-5 text-sm">Saving is unavailable in demo mode.</p>}
      <div className="mt-6 flex gap-3">
        <button disabled={busy || demo} type="submit" className="btn btn-primary disabled:opacity-50">
          {busy ? 'Saving...' : id ? 'Save changes' : 'Create record'}
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => router.back()}>
          Cancel
        </button>
      </div>
    </form>
  )
}
