import { Suspense } from 'react'
import { notFound } from 'next/navigation'
import Link from 'next/link'
import { z } from 'zod'
import { adminPages, titleCase } from '@/config/pages'
import { requireRole } from '@/lib/auth'
import { isDemoMode } from '@/lib/config'
import { getWorkAttachments } from '@/lib/attachments-server'
import { formatDisplayDate, safeExternalUrl } from '@/lib/dates'
import { loadFormChoices, loadReportFormInitData } from '@/lib/form-choices-server'
import { list, findResult, listTaskTable } from '@/lib/repository'
import { loadProjectReportDataForPage } from '@/lib/project-report-page'
import { loadDeveloperProjectsData, loadProjectMembersData } from '@/lib/project-team-server'
import { supabaseServer } from '@/lib/supabase/server'
import { getCachedWorkspaceAssetUrl } from '@/lib/supabase/storage'
import { PageHeading } from '@/components/page-heading'
import { parseTaskListState } from '@/lib/task-list-query'
import { taskDisplayId } from '@/lib/task-id'
import { needsProjectMembers } from '@/lib/project-task-reads'
import { Overview } from '@/components/overview'
import { AdminAnalytics } from '@/components/admin-analytics'
import { TaskPageNav } from '@/components/task-page-nav'
import { ReportPreview } from '@/components/report-preview'
import {
  LazyArchiveClient,
  LazyArchiveProject,
  LazyDeleteRecordAction,
  LazyCompanySettingsForm,
  LazyDataTable,
  LazyDeveloperInvitationActions,
  LazyDeveloperInvite,
  LazyDeveloperProfileEditor,
  DeveloperProjectAssignments,
  LazyDevelopersTable,
  LazyEvidenceAttachments,
  LazyNotificationList,
  LazyProfileSettingsForm,
  LazyProjectReportPanel,
  ProjectTeamManager,
  LazyProjectVault,
  LazyRecordForm,
  LazyReportForm,
  TaskAssigneesManager,
  LazyTaskBoard,
  LazyTaskListTable,
  LazyTaskStatusControl,
  LazyVerificationActions,
} from '@/components/dynamic-modules'
import type { DeveloperListItem } from '@/components/developers-table'
import { developerStatusBadgeClass, developerStatusLabel } from '@/lib/developer-status'
import {
  resolveEffectiveDeveloperStatus,
  resolveEffectiveInvitationStatus,
  type DeveloperInvitation,
  type DeveloperLifecycleStatus,
} from '@/lib/invitations'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { AssigneeAvatars } from '@/components/assignee-avatars'
import { taskAssigneesOf } from '@/lib/project-assignments'
import { isVaultEncryptionConfigured } from '@/lib/vault/crypto'
import { loadProjectVaultBundle } from '@/lib/vault/server'
import type { Collection, Entity } from '@/types/models'

const LIST_PROJECTIONS: Partial<Record<Collection, string>> = {
  clients: 'id,name,company_name,email,status',
  reports: 'id,period,version,created_at,clients(name)',
  notifications: 'id,title,message,read_at,created_at',
  activity_logs: 'id,action,entity_type,created_at,profiles(full_name)',
}

function renderDetailValue(key: string, value: unknown) {
  if (value === null || value === undefined || value === '') return '—'
  if (Array.isArray(value)) return value.length ? value.join(', ') : '—'
  if (typeof value === 'object') return JSON.stringify(value)
  if (key === 'status' || key === 'priority' || key === 'role') return titleCase(String(value))
  const safeUrl = ['website', 'github_url', 'figma_url', 'live_url', 'link_url'].includes(key)
    ? safeExternalUrl(value)
    : null
  if (safeUrl) {
    return (
      <a className="text-primary underline break-all" href={safeUrl} target="_blank" rel="noreferrer">
        {safeUrl}
      </a>
    )
  }
  const formatted = formatDisplayDate(value)
  if (formatted) return formatted
  return String(value)
}

export default async function AdminPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string[] }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { slug } = await params
  const query = await searchParams
  const [section, second] = slug
  const spec = adminPages[section]
  if (!spec || slug.length > 2) notFound()

  if (section === 'dashboard' && !second) return <Overview role="ADMIN" />
  if (section === 'analytics' && !second) {
    return <AdminAnalytics title={spec.title} description={spec.description} />
  }
  if (section === 'analytics' && second) notFound()

  if (section === 'notifications' && !second) {
    const data = await list('notifications', {
      limit: 200,
      select: LIST_PROJECTIONS.notifications,
      includeCount: false,
    })
    return (
      <>
        <PageHeading title={spec.title} description={spec.description} />
        {data.error && (
          <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
            {data.error}
          </p>
        )}
        <LazyNotificationList initial={data.rows} />
      </>
    )
  }

  if (section === 'settings') {
    if (second && second !== 'company' && second !== 'profile') notFound()
    if (second === 'profile') {
      const user = await requireRole('ADMIN')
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
            avatarUrl = await getCachedWorkspaceAssetUrl(db, data.avatar_path as string | null, 300)
          }
        }
      }

      return (
        <>
          <PageHeading title="My profile" description="Manage your administrator profile, photo, and password." />
          {profileError && (
            <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
              {profileError}
            </p>
          )}
          <LazyProfileSettingsForm role="ADMIN" profile={profileData} initialAvatarUrl={avatarUrl} />
          <div className="mt-5">
            <Link className="btn btn-secondary" href="/admin/settings">
              Back to settings
            </Link>
          </div>
        </>
      )
    }
    if (second === 'company') {
      let company: Record<string, string | null> | null = null
      let logoUrl: string | null = null
      let companyError: string | null = null
      if (!isDemoMode()) {
        const db = await supabaseServer()
        if (db) {
          const { data, error } = await db
            .from('company_settings')
            .select('name,email,phone,address,website,logo_path,report_title,report_footer,signature,default_report_notes,timezone,date_format')
            .limit(1)
            .maybeSingle()
          if (error) {
            companyError = error.code ? `${error.code}: ${error.message}` : error.message
          } else if (data) {
            company = data as Record<string, string | null>
            logoUrl = await getCachedWorkspaceAssetUrl(db, data.logo_path as string | null, 300)
          }
        }
      }
      return (
        <>
          <PageHeading title="Company details" description="Configure agency details, branding logo, timezone, and report defaults." />
          {companyError && (
            <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
              {companyError}
            </p>
          )}
          <LazyCompanySettingsForm initial={company} initialLogoUrl={logoUrl} />
          <div className="mt-5">
            <Link className="btn btn-secondary" href="/admin/settings">
              Back to settings
            </Link>
          </div>
        </>
      )
    }
    return (
      <>
        <PageHeading title={spec.title} description={spec.description} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Link className="card p-6 hover:border-primary/40" href="/admin/settings/company">
            <p className="font-semibold">Company & branding settings →</p>
            <p className="muted mt-1 text-sm">Organization details, private branding logo, timezone, and PDF defaults.</p>
          </Link>
          <Link className="card p-6 hover:border-primary/40" href="/admin/settings/profile">
            <p className="font-semibold">My profile & password →</p>
            <p className="muted mt-1 text-sm">Update your name, contact info, photo, and account password.</p>
          </Link>
        </div>
      </>
    )
  }

  if (second === 'new') {
    if (section === 'developers') {
      return (
        <>
          <PageHeading
            title="Invite developer"
            description="Send a secure account invitation. The developer remains Pending until they set their password."
          />
          <Suspense fallback={<div className="card max-w-xl p-6 text-sm text-muted-foreground">Loading invitation form...</div>}>
            <LazyDeveloperInvite />
          </Suspense>
        </>
      )
    }
    if (section === 'reports') {
      const reportInit = await loadReportFormInitData()
      return (
        <>
          <PageHeading title="Generate report" description="Create an immutable monthly client report." />
          <LazyReportForm
            initialClients={isDemoMode() ? undefined : reportInit.clients}
            initialDefaultNotes={reportInit.defaultNotes}
          />
        </>
      )
    }
    if (!['clients', 'projects', 'tasks'].includes(section)) notFound()
    const kind = section as 'clients' | 'projects' | 'tasks'
    const presetProject =
      section === 'tasks' && typeof query.project_id === 'string' && z.uuid().safeParse(query.project_id).success
        ? query.project_id
        : null
    const choices = await loadFormChoices(kind, 'ADMIN')
    return (
      <>
        <PageHeading title={`New ${section.slice(0, -1)}`} description={`Add a ${section.slice(0, -1)} to your workspace.`} />
        <LazyRecordForm
          kind={kind}
          choices={choices}
          initial={presetProject ? { status: 'BACKLOG', priority: 'MEDIUM', project_id: presetProject } : undefined}
        />
      </>
    )
  }

  if (second) {
    if (!spec.collection) notFound()
    const selfReported = section === 'verifications' && second.startsWith('work_')
    const actualId = selfReported ? second.slice(5) : second
    if (!isDemoMode() && !z.uuid().safeParse(actualId).success) notFound()
    const { record, error: recordError } = await findResult(selfReported ? 'completed_work' : spec.collection, actualId)
    if (recordError) {
      return (
        <>
          <PageHeading title={spec.title} description={`Unable to load record ${actualId}`} />
          <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
            {recordError}
          </p>
        </>
      )
    }
    if (!record) notFound()

    if (section === 'reports') {
      let branding: {
        name?: string | null
        report_title?: string | null
        report_footer?: string | null
        signature?: string | null
        logoUrl?: string | null
      } | undefined
      if (!isDemoMode()) {
        const db = await supabaseServer()
        if (db) {
          const { data: co } = await db
            .from('company_settings')
            .select('name,report_title,report_footer,signature,logo_path')
            .limit(1)
            .maybeSingle()
          if (co) {
            branding = {
              name: co.name as string | null,
              report_title: co.report_title as string | null,
              report_footer: co.report_footer as string | null,
              signature: co.signature as string | null,
              logoUrl: await getCachedWorkspaceAssetUrl(db, co.logo_path as string | null, 300),
            }
          }
        }
      }
      return (
        <>
          <PageHeading title={`Report ${record.period}`} description={`Version ${record.version} · Immutable snapshot`} />
          <ReportPreview record={record} branding={branding} />
        </>
      )
    }

    let extraSection: React.ReactNode = null

    if (section === 'clients') {
      const [clientProjects, clientReports] = await Promise.all([
        list('projects', {
          limit: 200,
          eq: { client_id: actualId },
          select: 'id,name,status',
          includeCount: false,
        }),
        list('reports', {
          limit: 100,
          eq: { client_id: actualId },
          select: 'id,period,version,created_at',
          includeCount: false,
        }),
      ])
      extraSection = (
        <div className="mt-6 grid max-w-4xl gap-6 md:grid-cols-2">
          <section className="card p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-bold">Client projects ({clientProjects.rows.length})</h2>
              <Link className="text-xs font-semibold text-primary hover:underline" href="/admin/projects/new">
                + New project
              </Link>
            </div>
            {clientProjects.error && <p className="text-xs text-destructive-foreground mb-3">{clientProjects.error}</p>}
            {clientProjects.rows.length === 0 ? (
              <p className="muted text-sm">No projects assigned to this client yet.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {clientProjects.rows.map(p => (
                  <li key={p.id} className="flex items-center justify-between gap-2 rounded-lg border border-border p-2.5">
                    <Link href={`/admin/projects/${p.id}`} className="font-semibold text-primary hover:underline">
                      {String(p.name)}
                    </Link>
                    <span className="badge">{titleCase(String(p.status || ''))}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="card p-6">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-bold">Monthly reports ({clientReports.rows.length})</h2>
              <Link className="text-xs font-semibold text-primary hover:underline" href="/admin/reports/new">
                Generate report
              </Link>
            </div>
            {clientReports.rows.length === 0 ? (
              <p className="muted text-sm">No generated reports for this client yet.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {clientReports.rows.map(r => (
                  <li key={r.id} className="flex items-center justify-between gap-2 rounded-lg border border-border p-2.5">
                    <Link href={`/admin/reports/${r.id}`} className="font-semibold text-primary hover:underline">
                      {String(r.period)} (v{String(r.version)})
                    </Link>
                    <span className="muted text-xs">{formatDisplayDate(r.created_at) || ''}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )
    }

    if (section === 'projects') {
      const adminUser = await requireRole('ADMIN')
      const rawTab = typeof query.tab === 'string' ? query.tab : 'overview'
      const activeTab = ['overview', 'tasks', 'board', 'team', 'vault', 'reports', 'activity'].includes(rawTab)
        ? rawTab
        : 'overview'
      const db = isDemoMode() ? null : await supabaseServer()
      const needsMembers = needsProjectMembers(activeTab)
      const taskPage = Math.max(1, Number.parseInt(typeof query.page === 'string' ? query.page : '1', 10) || 1)
      const pagedTasks = activeTab === 'tasks' || activeTab === 'board'
      const showTaskCount = activeTab === 'overview' || pagedTasks

      const [projectTasks, overviewTaskStatsRes, teamResult, vaultBundle, reportInitial, vaultActivityRes] = await Promise.all([
        pagedTasks
          ? list('tasks', { limit: 100, page: taskPage, eq: { project_id: actualId } })
          : activeTab === 'overview' && isDemoMode()
            ? list('tasks', { limit: 300, eq: { project_id: actualId } })
            : Promise.resolve({ rows: [] as Entity[], total: 0 }),
        activeTab === 'overview' && db
          ? db.from('tasks').select('status').eq('project_id', actualId).limit(1000)
          : Promise.resolve({ data: null, error: null }),
        needsMembers && db
          ? loadProjectMembersData(db, actualId, {
              includeDevelopers: false,
              knownProjectStatus: String(record.status || ''),
            })
          : Promise.resolve(null),
        activeTab === 'vault' && db ? loadProjectVaultBundle(db, actualId) : Promise.resolve(null),
        activeTab === 'reports' && db ? loadProjectReportDataForPage(db, actualId) : Promise.resolve(null),
        activeTab === 'activity' && db
          ? db
              .from('project_resource_activity')
              .select('id,action,resource_type,metadata,created_at,actor:profiles!project_resource_activity_actor_id_fkey(full_name)')
              .eq('project_id', actualId)
              .order('created_at', { ascending: false })
              .limit(100)
          : Promise.resolve({ data: [], error: null }),
      ])

      const overviewTaskRows = overviewTaskStatsRes.data
        ? overviewTaskStatsRes.data.map(r => ({ id: '', status: r.status }))
        : projectTasks.rows
      const taskCountTotal = overviewTaskStatsRes.data ? overviewTaskStatsRes.data.length : projectTasks.total
      const activeTasks = overviewTaskRows.filter(t => t.status !== 'CANCELLED')
      const approvedTasks = activeTasks.filter(t => t.status === 'APPROVED')
      const progress = activeTasks.length ? Math.round((approvedTasks.length / activeTasks.length) * 100) : 0

      const initialTeamData =
        teamResult && !teamResult.error && !teamResult.notFound
          ? {
              members: teamResult.members,
              project_status: teamResult.project_status,
            }
          : undefined
      const memberCount = initialTeamData ? initialTeamData.members.length : 0

      const tabs = [
        ['overview', 'Overview'],
        ['tasks', showTaskCount ? `Tasks (${taskCountTotal})` : 'Tasks'],
        ['board', 'Task Board'],
        ['team', needsMembers && initialTeamData ? `Team (${memberCount})` : 'Team'],
        ['vault', 'Project Vault'],
        ['reports', 'Reports'],
        ['activity', 'Activity'],
      ] as const

      return (
        <>
          <PageHeading
            title={String(record.name || 'Project details')}
            description={`${String(record.code || '')} · ${String(record.client_name || 'Project')}`.replace(/^ · /, '')}
          />
          <div className="mb-5 flex flex-wrap items-center gap-2">
            <Link className="btn btn-secondary" href={`/admin/projects/${actualId}/edit`}>
              Edit
            </Link>
            <LazyArchiveProject id={actualId} cancelled={record.status === 'CANCELLED'} />
            <LazyDeleteRecordAction kind="projects" ids={[actualId]} names={[String(record.name)]} returnTo="/admin/projects" />
          </div>

          <nav aria-label="Project sections" className="mb-6 flex flex-wrap gap-2 border-b border-border pb-3">
            {tabs.map(([tabKey, label]) => (
              <Link
                key={tabKey}
                href={`/admin/projects/${actualId}?tab=${tabKey}`}
                className={`rounded-lg px-3.5 py-2 text-sm font-semibold transition ${
                  activeTab === tabKey
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-muted text-secondary-foreground hover:bg-accent'
                }`}
              >
                {label}
              </Link>
            ))}
          </nav>

          {activeTab === 'vault' ? (
            <LazyProjectVault
              projectId={actualId}
              projectName={String(record.name || 'Project')}
              userRole="ADMIN"
              userId={adminUser.id}
              encryptionConfigured={isVaultEncryptionConfigured()}
              initialData={vaultBundle && !vaultBundle.error ? vaultBundle : undefined}
            />
          ) : activeTab === 'board' ? (
            <div>
              <LazyTaskBoard rows={projectTasks.rows} role="ADMIN" hrefBase="/admin/tasks" />
              <TaskPageNav base={`/admin/projects/${actualId}?tab=board`} page={taskPage} total={projectTasks.total} size={100} />
            </div>
          ) : activeTab === 'reports' ? (
            <LazyProjectReportPanel projectId={actualId} initialData={reportInitial} />
          ) : activeTab === 'tasks' ? (
            <section className="card max-w-4xl p-6">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="font-bold">Project tasks ({projectTasks.total})</h2>
                <Link
                  className="text-xs font-semibold text-primary hover:underline"
                  href={`/admin/tasks/new?project_id=${actualId}`}
                >
                  + New task
                </Link>
              </div>
              {projectTasks.rows.length === 0 ? (
                <p className="muted text-sm">No tasks created for this project yet.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {projectTasks.rows.map(task => (
                    <li key={task.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
                      <div className="min-w-0">
                        <Link href={`/admin/tasks/${task.id}`} className="font-semibold text-primary hover:underline">
                          {String(task.title)}
                        </Link>
                        <div className="mt-1">
                          <AssigneeAvatars assignees={taskAssigneesOf(task as { assignees?: unknown })} showNames />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="badge">{titleCase(String(task.status || ''))}</span>
                        <TaskAssigneesManager taskId={task.id} taskTitle={String(task.title)} compact />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <TaskPageNav base={`/admin/projects/${actualId}?tab=tasks`} page={taskPage} total={projectTasks.total} size={100} />
            </section>
          ) : activeTab === 'team' ? (
            <ProjectTeamManager projectId={actualId}
              projectName={String(record.name || 'this project')}
              variant="team"
              initialData={initialTeamData}
            />
          ) : activeTab === 'activity' ? (
            <section className="card max-w-4xl p-6 space-y-4">
              <h2 className="font-bold">Project resource activity</h2>
              {!vaultActivityRes.data || vaultActivityRes.data.length === 0 ? (
                <p className="muted text-sm">No Project Vault activity recorded for this project yet.</p>
              ) : (
                <ul className="divide-y divide-border text-sm">
                  {(vaultActivityRes.data as Array<Record<string, unknown>>).map(item => {
                    const actor = item.actor as { full_name?: string } | null
                    return (
                      <li key={String(item.id)} className="flex flex-wrap items-center justify-between gap-2 py-3">
                        <div>
                          <p className="font-semibold text-foreground">{String(item.action)}</p>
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
            <div className="max-w-4xl space-y-6">
              <div className="card p-6">
                <dl className="grid gap-5 sm:grid-cols-2">
                  {Object.entries(record)
                    .filter(([key]) => !['id', 'client_id', 'created_by'].includes(key))
                    .map(([key, value]) => (
                      <div key={key}>
                        <dt className="label">{titleCase(key)}</dt>
                        <dd className="text-sm whitespace-pre-line">{renderDetailValue(key, value)}</dd>
                      </div>
                    ))}
                </dl>
              </div>
              <section className="card p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-bold">Project progress</h2>
                    <p className="muted text-xs">
                      {approvedTasks.length} of {activeTasks.length} active task(s) approved
                    </p>
                  </div>
                  <span className="badge">{progress}%</span>
                </div>
                <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-primary" style={{ width: `${progress}%` }} />
                </div>
                <div className="mt-4 flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <ProjectTeamManager projectId={actualId}
                      projectName={String(record.name || 'this project')}
                      variant="summary"
                      initialData={initialTeamData}
                    />
                  </div>
                  <Link href={`/admin/projects/${actualId}?tab=vault`} className="btn btn-primary text-xs">
                    Open Project Vault
                  </Link>
                </div>
              </section>
            </div>
          )}
        </>
      )
    }

    let developerEffectiveStatus: DeveloperLifecycleStatus | null = null
    if (section === 'developers') {
      const db = isDemoMode() ? null : await supabaseServer()
      const admin = isDemoMode() ? null : supabaseAdmin()
      const [devTaskAssignmentsRes, demoTasks, devTime, devSubs, devWork, invResult, authUserResult, devProjectsResult] =
        await Promise.all([
          db
            ? db
                .from('task_assignments')
                .select('task_id,tasks!inner(id,title,status)')
                .eq('developer_id', actualId)
                .limit(200)
            : Promise.resolve({ data: null, error: null }),
          db ? Promise.resolve({ rows: [] as Entity[] }) : list('tasks', { limit: 500 }),
          list('time_entries', {
            limit: 500,
            eq: { developer_id: actualId },
            select: 'id,duration_minutes',
            includeCount: false,
          }),
          list('submissions', {
            limit: 500,
            eq: { developer_id: actualId },
            select: 'id,status',
            includeCount: false,
          }),
          list('completed_work', {
            limit: 500,
            eq: { developer_id: actualId },
            select: 'id,status',
            includeCount: false,
          }),
          db
            ? db
                .from('developer_invitations')
                .select('id,developer_id,status,invited_at,expires_at,accepted_at,cancelled_at,superseded_at,created_at')
                .eq('developer_id', actualId)
                .order('created_at', { ascending: false })
            : Promise.resolve({ data: [] as DeveloperInvitation[], error: null }),
          admin
            ? admin.auth.admin.getUserById(actualId).catch(() => ({ data: { user: null }, error: null }))
            : Promise.resolve({ data: { user: null }, error: null }),
          db && record.role === 'DEVELOPER'
            ? loadDeveloperProjectsData(db, actualId, {
                includeProjects: false,
                knownDeveloperStatus: String(record.status || ''),
              })
            : Promise.resolve(null),
        ])
      const invitations = (invResult.data || []) as DeveloperInvitation[]
      const latestInvitation = invitations[0] || null
      const now = new Date()
      developerEffectiveStatus = resolveEffectiveDeveloperStatus(String(record.status || 'INACTIVE'), latestInvitation, now)
      const lastSignInAt = authUserResult.data?.user?.last_sign_in_at ?? null
      const devTasks: Array<{ id: string; title: string; status: string }> = devTaskAssignmentsRes.data
        ? ((devTaskAssignmentsRes.data as unknown as Array<{ tasks?: { id?: string; title?: string; status?: string } | null }>)
            .map(row => row.tasks)
            .filter((t): t is { id: string; title?: string; status?: string } => Boolean(t?.id))
            .map(t => ({ id: String(t.id), title: String(t.title || ''), status: String(t.status || '') })))
        : demoTasks.rows
            .filter(t => Array.isArray(t.assigned_developer_ids) && t.assigned_developer_ids.includes(actualId))
            .map(t => ({ id: t.id, title: String(t.title || ''), status: String(t.status || '') }))
      const totalHours = devTime.rows.reduce((sum, e) => sum + Number(e.duration_minutes || 0) / 60, 0)
      const combinedWork = [...devSubs.rows, ...devWork.rows]
      const approvedCount = combinedWork.filter(w => w.status === 'APPROVED').length
      const pendingCount = combinedWork.filter(w => w.status === 'PENDING_VERIFICATION').length
      const initialDevProjects =
        devProjectsResult && !devProjectsResult.error && !devProjectsResult.notFound
          ? {
              developer_status: devProjectsResult.developer_status,
              memberships: devProjectsResult.memberships,
            }
          : undefined

      extraSection = (
        <div className="max-w-4xl space-y-6">
          {record.role === 'DEVELOPER' && (
            <section className="card p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-bold">Invitation & account lifecycle</h2>
                  <p className="muted mt-1 text-xs">
                    Track invitation status, expiry, acceptance, and account activation.
                  </p>
                </div>
                <span className={`badge ${developerStatusBadgeClass(developerEffectiveStatus)}`}>
                  {developerStatusLabel(developerEffectiveStatus)}
                </span>
              </div>
              <dl className="mt-4 grid gap-4 sm:grid-cols-4 text-sm">
                <div className="rounded-xl border border-border p-3.5">
                  <dt className="muted text-xs">Invitation sent</dt>
                  <dd className="mt-1 font-semibold">
                    {latestInvitation?.invited_at ? formatDisplayDate(latestInvitation.invited_at) || new Date(latestInvitation.invited_at).toLocaleDateString() : '—'}
                  </dd>
                </div>
                <div className="rounded-xl border border-border p-3.5">
                  <dt className="muted text-xs">Expires</dt>
                  <dd className="mt-1 font-semibold">
                    {latestInvitation?.expires_at ? formatDisplayDate(latestInvitation.expires_at) || new Date(latestInvitation.expires_at).toLocaleDateString() : '—'}
                  </dd>
                </div>
                <div className="rounded-xl border border-border p-3.5">
                  <dt className="muted text-xs">Accepted</dt>
                  <dd className="mt-1 font-semibold">
                    {latestInvitation?.accepted_at ? formatDisplayDate(latestInvitation.accepted_at) || new Date(latestInvitation.accepted_at).toLocaleDateString() : '—'}
                  </dd>
                </div>
                <div className="rounded-xl border border-border p-3.5">
                  <dt className="muted text-xs">Last login</dt>
                  <dd className="mt-1 font-semibold">
                    {lastSignInAt ? formatDisplayDate(lastSignInAt) || new Date(lastSignInAt).toLocaleDateString() : 'Never'}
                  </dd>
                </div>
              </dl>
              {invitations.length > 0 && (
                <div className="mt-5">
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Invitation history
                  </h3>
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-border bg-muted text-muted-foreground">
                          <th className="px-3 py-2 font-semibold">Status</th>
                          <th className="px-3 py-2 font-semibold">Sent</th>
                          <th className="px-3 py-2 font-semibold">Expires</th>
                          <th className="px-3 py-2 font-semibold">Accepted / Cancelled</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {invitations.map(inv => {
                          const eff = resolveEffectiveInvitationStatus(inv, now)
                          return (
                            <tr key={inv.id}>
                              <td className="px-3 py-2 font-medium">{titleCase(eff)}</td>
                              <td className="px-3 py-2 text-muted-foreground">{formatDisplayDate(inv.invited_at) || inv.invited_at}</td>
                              <td className="px-3 py-2 text-muted-foreground">{formatDisplayDate(inv.expires_at) || inv.expires_at}</td>
                              <td className="px-3 py-2 text-muted-foreground">
                                {inv.accepted_at
                                  ? `Accepted ${formatDisplayDate(inv.accepted_at) || inv.accepted_at}`
                                  : inv.cancelled_at
                                    ? `Cancelled ${formatDisplayDate(inv.cancelled_at) || inv.cancelled_at}`
                                    : inv.superseded_at
                                      ? `Replaced ${formatDisplayDate(inv.superseded_at) || inv.superseded_at}`
                                      : '—'}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </section>
          )}
          {record.role === 'DEVELOPER' && (
            <LazyDeveloperProfileEditor
              id={actualId}
              initial={{
                full_name: String(record.full_name || ''),
                job_title: (record.job_title as string | null) ?? null,
                phone: (record.phone as string | null) ?? null,
                skills: Array.isArray(record.skills) ? record.skills.map(String) : null,
                joined_on: (record.joined_on as string | null) ?? null,
              }}
            />
          )}
          {record.role === 'DEVELOPER' && (
            <DeveloperProjectAssignments developerId={actualId}
              developerName={String(record.full_name || '')}
              initialData={initialDevProjects}
            />
          )}
          <section className="card p-6">
            <h2 className="font-bold">Workload & performance</h2>
            <dl className="mt-4 grid gap-4 sm:grid-cols-4 text-sm">
              <div className="rounded-xl border border-border p-4">
                <dt className="muted text-xs">Assigned tasks</dt>
                <dd className="mt-1 text-xl font-bold">{devTasks.length}</dd>
              </div>
              <div className="rounded-xl border border-border p-4">
                <dt className="muted text-xs">Logged time</dt>
                <dd className="mt-1 text-xl font-bold">{totalHours.toFixed(1)} h</dd>
              </div>
              <div className="rounded-xl border border-border p-4">
                <dt className="muted text-xs">Approved work</dt>
                <dd className="mt-1 text-xl font-bold">{approvedCount}</dd>
              </div>
              <div className="rounded-xl border border-border p-4">
                <dt className="muted text-xs">Pending reviews</dt>
                <dd className="mt-1 text-xl font-bold">{pendingCount}</dd>
              </div>
            </dl>
            <h3 className="mt-6 mb-3 text-sm font-bold">Assigned task history</h3>
            {devTasks.length === 0 ? (
              <p className="muted text-sm">No tasks assigned yet.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {devTasks.map(task => (
                  <li key={task.id} className="flex items-center justify-between gap-2 rounded-lg border border-border p-2.5">
                    <Link href={`/admin/tasks/${task.id}`} className="font-semibold text-primary hover:underline">
                      {task.title}
                    </Link>
                    <span className="badge">{titleCase(task.status)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )
    }

    if (section === 'tasks') {
      const taskSubs = await list('submissions', {
        limit: 100,
        eq: { task_id: actualId },
        select: 'id,title,work_date,hours,status,profiles!submissions_developer_id_fkey(full_name)',
        includeCount: false,
      })
      const taskAssignees = taskAssigneesOf(record as { assignees?: unknown })
      extraSection = (
        <>
          <section className="card mt-6 max-w-4xl p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-bold">Assignees ({taskAssignees.length})</h2>
                <p className="muted text-xs">Only developers assigned to this task&apos;s project can be assigned.</p>
              </div>
              <TaskAssigneesManager taskId={actualId} taskTitle={String(record.title || 'task')} label="Manage assignees" />
            </div>
            <div className="mt-4">
              <AssigneeAvatars assignees={taskAssignees} showNames max={8} emptyLabel="No developers assigned to this task yet." />
            </div>
          </section>
          <section className="card mt-6 max-w-4xl p-6">
            <h2 className="mb-3 font-bold">Task submissions ({taskSubs.rows.length})</h2>
            {taskSubs.rows.length === 0 ? (
              <p className="muted text-sm">No work submissions for this task yet.</p>
            ) : (
              <ul className="space-y-2 text-sm">
                {taskSubs.rows.map(sub => (
                  <li key={sub.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3">
                    <div>
                      <Link href={`/admin/verifications/${sub.id}`} className="font-semibold text-primary hover:underline">
                        {String(sub.title)}
                      </Link>
                      <p className="muted text-xs">
                        {String(sub.developer_name || 'Developer')} · {String(sub.work_date || '')} · {String(sub.hours || '')} h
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

    let attachmentSection: React.ReactNode = null
    if (section === 'verifications') {
      const att = await getWorkAttachments(selfReported ? 'completed_work' : 'submissions', actualId)
      attachmentSection = (
        <>
          {att.error && (
            <p role="alert" className="mt-4 max-w-4xl rounded-lg bg-warning p-3 text-sm text-warning-foreground">
              Could not load evidence attachments: {att.error}
            </p>
          )}
          <LazyEvidenceAttachments
            parentKind={selfReported ? 'completed_work' : 'submissions'}
            parentId={actualId}
            initial={att.items}
            canManage={false}
            canDelete={record.status === 'PENDING_VERIFICATION'}
          />
        </>
      )
    }

    return (
      <>
        <PageHeading
          title={String(record.name || record.title || record.full_name || record.id)}
          description={`${spec.title} / ${section === 'tasks' ? taskDisplayId(String(record.id)) : record.id}`}
        />
        {section === 'verifications' && record.status === 'PENDING_VERIFICATION' && (
          <div className="mb-5"><LazyDeleteRecordAction kind={selfReported ? 'completed_work' : 'submissions'} ids={[actualId]} names={[String(record.title)]} returnTo="/admin/verifications" /></div>
        )}
        {['clients', 'projects', 'tasks'].includes(section) && (
          <div className="mb-5 flex flex-wrap items-center gap-2">
            <Link className="btn btn-secondary" href={`/admin/${section}/${actualId}/edit`}>
              Edit
            </Link>
            {section === 'clients' && <LazyArchiveClient id={actualId} archived={record.status === 'ARCHIVED'} />}
            {section === 'projects' && <LazyArchiveProject id={actualId} cancelled={record.status === 'CANCELLED'} />}
            {section === 'tasks' && (
              <LazyTaskStatusControl id={actualId} status={String(record.status || 'BACKLOG')} role="ADMIN" />
            )}
            {(section === 'clients' || section === 'tasks') && (
              <LazyDeleteRecordAction kind={section} ids={[actualId]} names={[String(record.name || record.title)]} returnTo={`/admin/${section}`} />
            )}
          </div>
        )}
        {section === 'developers' && record.role === 'DEVELOPER' && developerEffectiveStatus && (
          <div className="mb-5">
            <LazyDeveloperInvitationActions
              id={actualId}
              email={String(record.email || '')}
              fullName={String(record.full_name || '')}
              status={developerEffectiveStatus}
            />
          </div>
        )}
        <div className="card max-w-4xl p-6">
          <dl className="grid gap-5 sm:grid-cols-2">
            {Object.entries(record)
              .filter(
                ([key]) =>
                  ![
                    'id',
                    'developer_id',
                    'client_id',
                    'project_id',
                    'task_id',
                    'created_by',
                    'reviewed_by',
                    'assigned_developer_ids',
                    'assignees',
                    'avatar_path',
                  ].includes(key),
              )
              .map(([key, value]) => (
                <div key={key}>
                  <dt className="label">{titleCase(key)}</dt>
                  <dd className="text-sm whitespace-pre-line">{renderDetailValue(key, value)}</dd>
                </div>
              ))}
          </dl>
        </div>
        {attachmentSection}
        {extraSection}
        {section === 'verifications' && record.status === 'PENDING_VERIFICATION' && (
          <LazyVerificationActions id={actualId} kind={selfReported ? 'completed_work' : 'submissions'} />
        )}
      </>
    )
  }

  if (section === 'task-board') {
    if (second) notFound()
    const page = Math.max(1, Number.parseInt(typeof query.page === 'string' ? query.page : '1', 10) || 1)
    const data = await list('tasks', { limit: 100, page })
    return (
      <>
        <PageHeading title={spec.title} description={spec.description} />
        {data.error && (
          <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
            {data.error}
          </p>
        )}
        <LazyTaskBoard rows={data.rows} />
        <TaskPageNav base="/admin/task-board" page={page} total={data.total} size={100} />
      </>
    )
  }

  if (section === 'verifications' || section === 'work-history') {
    if (section === 'work-history' && second) notFound()
    const statusEq = section === 'work-history' ? { status: 'APPROVED' } : undefined
    const [assigned, selfReported] = await Promise.all([
      list('submissions', {
        limit: 500,
        eq: statusEq,
        select: 'id,title,work_date,hours,status,created_at,profiles!submissions_developer_id_fkey(full_name)',
        includeCount: false,
      }),
      list('completed_work', {
        limit: 500,
        eq: statusEq,
        select: 'id,title,work_date,hours,status,created_at,profiles!completed_work_developer_id_fkey(full_name)',
        includeCount: false,
      }),
    ])
    const combined: Entity[] = [
      ...assigned.rows,
      ...selfReported.rows.map(row => ({ ...row, id: `work_${row.id}` }) as Entity),
    ]
      .filter(row => section !== 'work-history' || row.status === 'APPROVED')
      .sort((a, b) => String(b.work_date || b.created_at || '').localeCompare(String(a.work_date || a.created_at || '')))
    const err = Array.from(
      new Set([assigned.error && `Submissions: ${assigned.error}`, selfReported.error && `Completed work: ${selfReported.error}`].filter(Boolean)),
    ).join(' · ')
    return (
      <>
        <PageHeading title={spec.title} description={spec.description} />
        {err && (
          <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
            {err}
          </p>
        )}
        <LazyDataTable
          rows={combined}
          columns={
            section === 'verifications'
              ? ['id', 'title', 'developer_name', 'work_date', 'hours', 'status']
              : ['title', 'developer_name', 'work_date', 'hours', 'status']
          }
          statuses={spec.statuses}
          hrefBase="/admin/verifications"
          title={spec.title}
        />
      </>
    )
  }

  if (section === 'projects') {
    const db = isDemoMode() ? null : await supabaseServer()
    const [projectsData, tasksData] = await Promise.all([
      list('projects', {
        limit: 500,
        select: 'id,name,code,type,status,priority,due_date,clients(name)',
        includeCount: false,
      }),
      db
        ? db
            .from('tasks')
            .select('project_id,status')
            .neq('status', 'CANCELLED')
            .limit(2000)
            .then(({ data, error }) => ({ rows: (data || []) as Array<{ project_id: string; status: string }>, error: error?.message }))
        : list('tasks', { limit: 500, includeCount: false }).then(res => ({
            rows: res.rows.map(r => ({ project_id: String(r.project_id || ''), status: String(r.status || '') })),
            error: res.error,
          })),
    ])
    const stats = new Map<string, { total: number; done: number }>()
    for (const t of tasksData.rows) {
      if (t.status === 'CANCELLED' || !t.project_id) continue
      const prev = stats.get(t.project_id) || { total: 0, done: 0 }
      prev.total += 1
      if (t.status === 'APPROVED') prev.done += 1
      stats.set(t.project_id, prev)
    }
    const rows = projectsData.rows.map(project => {
      const s = stats.get(project.id)
      const progress = s && s.total > 0 ? Math.round((s.done / s.total) * 100) : 0
      return { ...project, progress }
    })
    const err = Array.from(new Set([projectsData.error, tasksData.error].filter(Boolean))).join(' · ')
    return (
      <>
        <PageHeading
          title={spec.title}
          description={spec.description}
          action={{ href: '/admin/projects/new', label: 'New project' }}
        />
        {err && (
          <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
            {err}
          </p>
        )}
        <LazyDataTable
          rows={rows}
          columns={spec.columns || []}
          statuses={spec.statuses}
          hrefBase="/admin/projects"
          title={spec.title}
        />
      </>
    )
  }

  if (section === 'developers') {
    const db = isDemoMode() ? null : await supabaseServer()
    const admin = isDemoMode() ? null : supabaseAdmin()
    const [developersData, invitationsResult, authUsersResult] = await Promise.all([
      list('profiles', {
        limit: 500,
        eq: { role: 'DEVELOPER' },
        select: 'id,full_name,email,job_title,status',
        includeCount: false,
      }),
      db
        ? db
            .from('developer_invitations')
            .select('developer_id,status,invited_at,expires_at,accepted_at,created_at')
            .order('created_at', { ascending: false })
            .limit(1000)
        : Promise.resolve({ data: [] as DeveloperInvitation[], error: null }),
      admin
        ? admin.auth.admin.listUsers({ perPage: 1000 }).catch(() => ({ data: { users: [] }, error: null }))
        : Promise.resolve({ data: { users: [] }, error: null }),
    ])

    const latestByDeveloper = new Map<string, DeveloperInvitation>()
    for (const inv of (invitationsResult.data || []) as DeveloperInvitation[]) {
      if (!latestByDeveloper.has(inv.developer_id)) {
        latestByDeveloper.set(inv.developer_id, inv)
      }
    }

    const lastSignInByUser = new Map<string, string | null>()
    for (const u of authUsersResult.data?.users || []) {
      lastSignInByUser.set(u.id, u.last_sign_in_at ?? null)
    }

    const now = new Date()
    const rows: DeveloperListItem[] = developersData.rows.map(dev => {
      const latest = latestByDeveloper.get(dev.id) || null
      return {
        id: dev.id,
        full_name: String(dev.full_name || ''),
        email: String(dev.email || ''),
        job_title: dev.job_title ? String(dev.job_title) : null,
        status: resolveEffectiveDeveloperStatus(String(dev.status || 'INACTIVE'), latest, now),
        invited_at: latest?.invited_at ?? null,
        expires_at: latest?.expires_at ?? null,
        accepted_at: latest?.accepted_at ?? null,
        last_sign_in_at: lastSignInByUser.get(dev.id) ?? null,
      }
    })

    return (
      <>
        <PageHeading
          title={spec.title}
          description={spec.description}
          action={{ href: '/admin/developers/new', label: 'Invite developer' }}
        />
        {developersData.error && (
          <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
            {developersData.error}
          </p>
        )}
        <LazyDevelopersTable rows={rows} />
      </>
    )
  }

  if (section === 'tasks' && !second) {
    const state = parseTaskListState(query)
    const data = await listTaskTable(state)
    return (
      <>
        <PageHeading title={spec.title} description={spec.description} action={{ href: '/admin/tasks/new', label: 'New task' }} />
        {data.error && <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">{data.error}</p>}
        <LazyTaskListTable data={data} state={state} base="/admin/tasks" statuses={spec.statuses || []} title={spec.title} />
      </>
    )
  }

  if (!spec.collection) notFound()
  const data = await list(spec.collection, {
    limit: 500,
    select: LIST_PROJECTIONS[spec.collection],
    includeCount: false,
    eq: section === 'developers' ? { role: 'DEVELOPER' } : undefined,
  })
  return (
    <>
      <PageHeading
        title={spec.title}
        description={spec.description}
        action={
          spec.create
            ? {
                href: `/admin/${section}/new`,
                label:
                  section === 'developers'
                    ? 'Invite developer'
                    : section === 'reports'
                      ? 'Generate report'
                      : `New ${section.slice(0, -1)}`,
              }
            : undefined
        }
      />
      {data.error && (
        <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
          {data.error}
        </p>
      )}
      {section === 'reports' && (
        <p className="mb-5 rounded-lg bg-secondary p-4 text-sm text-secondary-foreground">
          Reports include approved work only. New versions include late approvals while preserving previous snapshots.
        </p>
      )}
      <LazyDataTable
        rows={data.rows}
        columns={spec.columns || []}
        statuses={spec.statuses}
        hrefBase={
          ['clients', 'projects', 'developers', 'tasks', 'verifications', 'reports'].includes(section)
            ? `/admin/${section}`
            : undefined
        }
        title={spec.title}
      />
    </>
  )
}
