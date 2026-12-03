import Link from 'next/link'
import { notFound } from 'next/navigation'
import { z } from 'zod'
import { developerPages, titleCase } from '@/config/pages'
import { requireRole } from '@/lib/auth'
import { isDemoMode } from '@/lib/config'
import { getWorkAttachments } from '@/lib/attachments-server'
import { dhakaToday, formatDisplayDate, safeExternalUrl } from '@/lib/dates'
import { list, findResult } from '@/lib/repository'
import { supabaseServer } from '@/lib/supabase/server'
import { createPrivateSignedUrl, WORKSPACE_ASSETS_BUCKET } from '@/lib/supabase/storage'
import { PageHeading } from '@/components/page-heading'
import { DataTable } from '@/components/data-table'
import { Overview } from '@/components/overview'
import { RecordForm } from '@/components/record-form'
import { NotificationList } from '@/components/notification-list'
import { WorkTimer } from '@/components/work-timer'
import { EvidenceAttachments } from '@/components/evidence-attachments'
import { ProfileSettingsForm } from '@/components/profile-settings-form'
import { TaskStatusControl } from '@/components/task-status-control'
import { ProjectVault } from '@/components/vault/project-vault'
import { isVaultEncryptionConfigured } from '@/lib/vault/crypto'
import type { Entity } from '@/types/models'

function renderValue(key: string, value: unknown) {
  if (value === null || value === undefined || value === '') return '—'
  if (key === 'status' || key === 'priority') return titleCase(String(value))
  const safeUrl = ['github_url', 'figma_url', 'live_url', 'link_url'].includes(key) ? safeExternalUrl(value) : null
  if (safeUrl) {
    return (
      <a className="text-indigo-600 underline break-all" href={safeUrl} target="_blank" rel="noreferrer">
        {safeUrl}
      </a>
    )
  }
  return formatDisplayDate(value) || String(value)
}

export default async function DeveloperPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string[] }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { slug } = await params
  const query = await searchParams
  const [section, id] = slug
  const spec = developerPages[section]
  if (!spec || slug.length > 2) notFound()

  if (section === 'dashboard' && !id) return <Overview role="DEVELOPER" />

  if (section === 'notifications' && !id) {
    const data = await list('notifications', { limit: 200 })
    return (
      <>
        <PageHeading title={spec.title} description={spec.description} />
        {data.error && (
          <p role="alert" className="mb-5 rounded-lg bg-rose-50 p-4 text-sm text-rose-700">
            {data.error}
          </p>
        )}
        <NotificationList initial={data.rows} />
      </>
    )
  }

  if (section === 'submit-work' && !id) {
    const taskIdParam = typeof query.taskId === 'string' ? query.taskId : undefined
    const resubmitParam = typeof query.resubmit === 'string' ? query.resubmit : undefined
    let initial: Record<string, unknown> | undefined
    if (resubmitParam) {
      const { record } = await findResult('submissions', resubmitParam)
      if (record) {
        initial = {
          task_id: record.task_id,
          title: record.title,
          description: record.description,
          work_date: dhakaToday(),
          hours: record.hours,
          notes: record.notes,
          github_url: record.github_url,
          figma_url: record.figma_url,
          live_url: record.live_url,
        }
      }
    } else if (taskIdParam) {
      initial = { task_id: taskIdParam, work_date: dhakaToday() }
    }
    return (
      <>
        <PageHeading title={spec.title} description={spec.description} />
        <RecordForm kind="submissions" initial={initial} />
      </>
    )
  }

  if (section === 'add-completed-work' && !id) {
    const resubmitParam = typeof query.resubmit === 'string' ? query.resubmit : undefined
    let initial: Record<string, unknown> | undefined
    if (resubmitParam) {
      const { record } = await findResult('completed_work', resubmitParam)
      if (record) {
        initial = {
          client_id: record.client_id,
          project_id: record.project_id,
          title: record.title,
          description: record.description,
          work_date: dhakaToday(),
          hours: record.hours,
          category: record.category,
          notes: record.notes,
          link_url: record.link_url,
        }
      }
    }
    return (
      <>
        <PageHeading title={spec.title} description={spec.description} />
        <RecordForm kind="completed_work" initial={initial} />
      </>
    )
  }

  if (section === 'profile' && !id) {
    const user = await requireRole('DEVELOPER')
    let profileData: {
      email: string
      full_name: string
      phone: string | null
      job_title: string | null
      skills: string[] | null
      joined_on: string | null
    } = {
      email: user.email,
      full_name: user.name,
      phone: null,
      job_title: null,
      skills: null,
      joined_on: null,
    }
    let avatarUrl: string | null = null
    let profileError: string | null = null

    if (!isDemoMode()) {
      const db = await supabaseServer()
      if (db) {
        const { data, error } = await db
          .from('profiles')
          .select('email,full_name,phone,job_title,skills,avatar_path,joined_on')
          .eq('id', user.id)
          .maybeSingle()
        if (error) {
          profileError = error.code ? `${error.code}: ${error.message}` : error.message
        } else if (data) {
          profileData = {
            email: String(data.email || user.email),
            full_name: String(data.full_name || user.name || ''),
            phone: (data.phone as string | null) ?? null,
            job_title: (data.job_title as string | null) ?? null,
            skills: (data.skills as string[] | null) ?? null,
            joined_on: (data.joined_on as string | null) ?? null,
          }
          avatarUrl = await createPrivateSignedUrl(db, WORKSPACE_ASSETS_BUCKET, data.avatar_path as string | null, 300)
        }
      }
    }

    return (
      <>
        <PageHeading title={spec.title} description={spec.description} />
        {profileError && (
          <p role="alert" className="mb-5 rounded-lg bg-rose-50 p-4 text-sm text-rose-700">
            {profileError}
          </p>
        )}
        <ProfileSettingsForm role="DEVELOPER" profile={profileData} initialAvatarUrl={avatarUrl} />
      </>
    )
  }

  if (section === 'time-tracking' && !id) {
    return (
      <>
        <PageHeading title={spec.title} description={spec.description} />
        <WorkTimer />
        <div className="mb-6">
          <h2 className="mb-3 font-bold">Manual time entry</h2>
          <RecordForm kind="time_entries" />
        </div>
        <TimeList />
      </>
    )
  }

  if (!spec.collection) notFound()

  if (id) {
    if (section === 'projects') {
      const devUser = await requireRole('DEVELOPER')
      if (!isDemoMode() && !z.uuid().safeParse(id).success) notFound()
      const { record, error: recordError } = await findResult('projects', id)
      if (recordError) {
        return (
          <>
            <PageHeading title="Project details" description={`Unable to load project ${id}`} />
            <p role="alert" className="mb-5 rounded-lg bg-rose-50 p-4 text-sm text-rose-700">
              {recordError}
            </p>
          </>
        )
      }
      if (!record) notFound()

      const rawTab = typeof query.tab === 'string' ? query.tab : 'overview'
      const activeTab = ['overview', 'tasks', 'team', 'vault', 'activity'].includes(rawTab) ? rawTab : 'overview'
      const db = await supabaseServer()
      const [projectTasks, vaultActivityRes] = await Promise.all([
        list('tasks', { limit: 200, eq: { project_id: id } }),
        activeTab === 'activity' && db
          ? db
              .from('project_resource_activity')
              .select('id,action,resource_type,metadata,created_at,actor:profiles!project_resource_activity_actor_id_fkey(full_name)')
              .eq('project_id', id)
              .order('created_at', { ascending: false })
              .limit(100)
          : Promise.resolve({ data: [], error: null }),
      ])
      const devNames = Array.from(
        new Set(
          projectTasks.rows
            .flatMap(t => String(t.assignee_name || '').split(','))
            .map(s => s.trim())
            .filter(Boolean),
        ),
      )

      const tabs = [
        ['overview', 'Overview'],
        ['tasks', `My Tasks (${projectTasks.rows.length})`],
        ['team', `Team (${devNames.length})`],
        ['vault', 'Project Vault'],
        ['activity', 'Activity'],
      ] as const

      return (
        <>
          <PageHeading
            title={String(record.name || 'Project')}
            description={`${String(record.code || '')} · ${String(record.client_name || 'Assigned project')}`.replace(/^ · /, '')}
          />
          <nav aria-label="Project sections" className="mb-6 flex flex-wrap gap-2 border-b border-slate-200 pb-3">
            {tabs.map(([tabKey, label]) => (
              <Link
                key={tabKey}
                href={`/developer/projects/${id}?tab=${tabKey}`}
                className={`rounded-lg px-3.5 py-2 text-sm font-semibold transition ${
                  activeTab === tabKey
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {label}
              </Link>
            ))}
          </nav>

          {activeTab === 'vault' ? (
            <ProjectVault
              projectId={id}
              projectName={String(record.name || 'Project')}
              userRole="DEVELOPER"
              userId={devUser.id}
              encryptionConfigured={isVaultEncryptionConfigured()}
            />
          ) : activeTab === 'tasks' ? (
            <section className="card max-w-4xl p-6">
              <h2 className="mb-4 font-bold">Assigned project tasks ({projectTasks.rows.length})</h2>
              {projectTasks.rows.length === 0 ? (
                <p className="muted text-sm">No assigned tasks for this project.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {projectTasks.rows.map(task => (
                    <li key={task.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 p-3">
                      <Link href={`/developer/my-tasks/${task.id}`} className="font-semibold text-indigo-600 hover:underline">
                        {String(task.title)}
                      </Link>
                      <span className="badge">{titleCase(String(task.status || ''))}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : activeTab === 'team' ? (
            <section className="card max-w-4xl p-6 space-y-3">
              <h2 className="font-bold">Project team</h2>
              {devNames.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {devNames.map(name => (
                    <span key={name} className="badge">
                      {name}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="muted text-sm">Team members appear once tasks are assigned.</p>
              )}
            </section>
          ) : activeTab === 'activity' ? (
            <section className="card max-w-4xl p-6 space-y-4">
              <h2 className="font-bold">Project resource activity</h2>
              {!vaultActivityRes.data || vaultActivityRes.data.length === 0 ? (
                <p className="muted text-sm">No Project Vault activity recorded yet.</p>
              ) : (
                <ul className="divide-y divide-slate-100 text-sm">
                  {(vaultActivityRes.data as Array<Record<string, unknown>>).map(item => {
                    const actor = item.actor as { full_name?: string } | null
                    return (
                      <li key={String(item.id)} className="flex flex-wrap items-center justify-between gap-2 py-3">
                        <div>
                          <p className="font-semibold text-slate-900">{String(item.action)}</p>
                          <p className="muted text-xs">
                            {actor?.full_name || 'User'} · {String(item.resource_type)}
                          </p>
                        </div>
                        <span className="muted text-xs">
                          {formatDisplayDate(item.created_at) || String(item.created_at)}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          ) : (
            <div className="max-w-4xl space-y-5">
              <div className="card p-6">
                <dl className="grid gap-5 sm:grid-cols-2">
                  {Object.entries(record)
                    .filter(([key]) => !['id', 'client_id', 'created_by'].includes(key))
                    .map(([key, value]) => (
                      <div key={key}>
                        <dt className="label">{titleCase(key)}</dt>
                        <dd className="text-sm whitespace-pre-line">{renderValue(key, value)}</dd>
                      </div>
                    ))}
                </dl>
                <div className="mt-5">
                  <Link href={`/developer/projects/${id}?tab=vault`} className="btn btn-primary text-xs">
                    Open Project Vault
                  </Link>
                </div>
              </div>
            </div>
          )}
        </>
      )
    }

    if (section === 'my-submissions') {
      const isSelfReported = id.startsWith('work_')
      const actualId = isSelfReported ? id.slice(5) : id
      if (!isDemoMode() && !z.uuid().safeParse(actualId).success) notFound()
      const collection = isSelfReported ? 'completed_work' : 'submissions'
      const { record, error: recordError } = await findResult(collection, actualId)
      if (recordError) {
        return (
          <>
            <PageHeading title="Submission details" description={`Unable to load work ${actualId}`} />
            <p role="alert" className="mb-5 rounded-lg bg-rose-50 p-4 text-sm text-rose-700">
              {recordError}
            </p>
          </>
        )
      }
      if (!record) notFound()

      const att = await getWorkAttachments(collection, actualId)
      const canResubmit = record.status === 'REVISION_REQUIRED' || record.status === 'REJECTED'
      const resubmitHref = isSelfReported
        ? `/developer/add-completed-work?resubmit=${actualId}`
        : `/developer/submit-work?resubmit=${actualId}`

      return (
        <>
          <PageHeading title={String(record.title || 'Submission')} description={`${titleCase(collection)} · ${actualId}`} />
          {canResubmit && (
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
              <div>
                <p className="text-sm font-semibold text-amber-900">Action required: {titleCase(String(record.status))}</p>
                <p className="text-xs text-amber-800">
                  Resubmitting creates a new pending review entry while preserving this submission in your history.
                </p>
              </div>
              <Link href={resubmitHref} className="btn btn-primary">
                Resubmit work
              </Link>
            </div>
          )}
          <div className="card max-w-4xl p-6">
            <dl className="grid gap-5 sm:grid-cols-2">
              {Object.entries(record)
                .filter(([key]) => !['id', 'developer_id', 'client_id', 'project_id', 'task_id', 'reviewed_by'].includes(key))
                .map(([key, value]) => (
                  <div key={key}>
                    <dt className="label">{titleCase(key)}</dt>
                    <dd className="text-sm whitespace-pre-line">{renderValue(key, value)}</dd>
                  </div>
                ))}
            </dl>
          </div>
          {att.error && (
            <p role="alert" className="mt-4 max-w-4xl rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
              Could not load attachments: {att.error}
            </p>
          )}
          <EvidenceAttachments
            parentKind={collection}
            parentId={actualId}
            initial={att.items}
            canManage={record.status === 'PENDING_VERIFICATION'}
          />
          <div className="mt-5">
            <Link className="btn btn-secondary" href="/developer/my-submissions">
              Back to submissions
            </Link>
          </div>
        </>
      )
    }

    if (section !== 'my-tasks') notFound()
    if (!isDemoMode() && !z.uuid().safeParse(id).success) notFound()
    const { record, error: recordError } = await findResult('tasks', id)
    if (recordError) {
      return (
        <>
          <PageHeading title={spec.title} description={`Unable to load task ${id}`} />
          <p role="alert" className="mb-5 rounded-lg bg-rose-50 p-4 text-sm text-rose-700">
            {recordError}
          </p>
        </>
      )
    }
    if (!record) notFound()
    const taskSubmissions = await list('submissions', { limit: 50, eq: { task_id: id } })

    return (
      <>
        <PageHeading title={String(record.title)} description={`Task ${record.id}`} />
        <div className="mb-5 flex flex-wrap gap-2">
          <TaskStatusControl id={id} status={String(record.status || 'ASSIGNED')} role="DEVELOPER" />
          <Link href={`/developer/submit-work?taskId=${id}`} className="btn btn-secondary">
            Submit work for this task
          </Link>
        </div>
        <div className="card max-w-3xl space-y-5 p-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <p className="label">Project</p>
              <p className="text-sm">{String(record.project_name || '—')}</p>
            </div>
            <div>
              <p className="label">Client</p>
              <p className="text-sm">{String(record.client_name || '—')}</p>
            </div>
            <div>
              <p className="label">Start date</p>
              <p className="text-sm">{formatDisplayDate(record.start_date) || String(record.start_date || 'Not set')}</p>
            </div>
            <div>
              <p className="label">Deadline</p>
              <p className="text-sm">{formatDisplayDate(record.deadline) || String(record.deadline || 'None')}</p>
            </div>
            <div>
              <p className="label">Estimated hours</p>
              <p className="text-sm">{record.estimated_hours != null ? `${record.estimated_hours} h` : '—'}</p>
            </div>
          </div>
          <div>
            <p className="label">Description</p>
            <p className="whitespace-pre-line text-sm">{String(record.description || 'No description provided.')}</p>
          </div>
          {record.requirements && (
            <div>
              <p className="label">Requirements</p>
              <p className="whitespace-pre-line text-sm">{String(record.requirements)}</p>
            </div>
          )}
          <div className="flex flex-wrap gap-3">
            <span className="badge">{titleCase(String(record.status || ''))}</span>
            <span className="badge">{titleCase(String(record.priority || ''))}</span>
          </div>
        </div>
        <section className="card mt-6 max-w-3xl p-6">
          <h2 className="mb-3 font-bold">Your submissions for this task ({taskSubmissions.rows.length})</h2>
          {taskSubmissions.rows.length === 0 ? (
            <p className="muted text-sm">No submissions sent for this task yet.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {taskSubmissions.rows.map(sub => (
                <li key={sub.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-100 p-3">
                  <div>
                    <Link href={`/developer/my-submissions/${sub.id}`} className="font-semibold text-indigo-600 hover:underline">
                      {String(sub.title)}
                    </Link>
                    <p className="muted text-xs">
                      {String(sub.work_date || '')} · {String(sub.hours || '')} h
                    </p>
                  </div>
                  <span className="badge">{titleCase(String(sub.status || ''))}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </>
    )
  }

  if (section === 'my-submissions' || section === 'revisions') {
    const [assigned, selfReported] = await Promise.all([
      list('submissions', { limit: 500 }),
      list('completed_work', { limit: 500 }),
    ])
    const rows: Entity[] = [
      ...assigned.rows,
      ...selfReported.rows.map(row => ({ ...row, id: `work_${row.id}` }) as Entity),
    ]
      .filter(row => section !== 'revisions' || row.status === 'REVISION_REQUIRED')
      .sort((a, b) => String(b.work_date || b.created_at || '').localeCompare(String(a.work_date || a.created_at || '')))
    const err = Array.from(
      new Set([assigned.error && `Submissions: ${assigned.error}`, selfReported.error && `Completed work: ${selfReported.error}`].filter(Boolean)),
    ).join(' · ')
    return (
      <>
        <PageHeading title={spec.title} description={spec.description} />
        {err && (
          <p role="alert" className="mb-5 rounded-lg bg-rose-50 p-4 text-sm text-rose-700">
            {err}
          </p>
        )}
        <DataTable
          rows={rows}
          columns={spec.columns || []}
          statuses={spec.statuses}
          hrefBase="/developer/my-submissions"
          title={spec.title}
        />
      </>
    )
  }

  const data = await list(spec.collection, { limit: 500 })
  return (
    <>
      <PageHeading title={spec.title} description={spec.description} />
      {data.error && (
        <p role="alert" className="mb-5 rounded-lg bg-rose-50 p-4 text-sm text-rose-700">
          {data.error}
        </p>
      )}
      <DataTable
        rows={data.rows}
        columns={spec.columns || []}
        statuses={spec.statuses}
        hrefBase={
          section === 'my-tasks'
            ? '/developer/my-tasks'
            : section === 'projects'
              ? '/developer/projects'
              : undefined
        }
        title={spec.title}
      />
    </>
  )
}

async function TimeList() {
  const data = await list('time_entries', { limit: 500 })
  return (
    <>
      <h2 className="mb-3 font-bold">Time history</h2>
      {data.error && (
        <p role="alert" className="mb-4 rounded-lg bg-rose-50 p-4 text-sm text-rose-700">
          {data.error}
        </p>
      )}
      <DataTable
        rows={data.rows}
        columns={['task_title', 'project_name', 'work_date', 'duration_minutes', 'source', 'notes']}
        title="Time history"
      />
    </>
  )
}
