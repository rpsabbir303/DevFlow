import Link from 'next/link'
import { notFound } from 'next/navigation'
import { z } from 'zod'
import { developerPages, titleCase } from '@/config/pages'
import { requireRole } from '@/lib/auth'
import { isDemoMode } from '@/lib/config'
import { getWorkAttachments } from '@/lib/attachments-server'
import { dhakaToday, formatDisplayDate, safeExternalUrl } from '@/lib/dates'
import { loadFormChoices, loadTimerInitData } from '@/lib/form-choices-server'
import { list, findResult, listTaskTable } from '@/lib/repository'
import { loadProjectReportDataForPage } from '@/lib/project-report-page'
import { supabaseServer } from '@/lib/supabase/server'
import { getCachedWorkspaceAssetUrl } from '@/lib/supabase/storage'
import { PageHeading } from '@/components/page-heading'
import { parseTaskListState } from '@/lib/task-list-query'
import { taskDisplayId } from '@/lib/task-id'
import { needsProjectMembers } from '@/lib/project-task-reads'
import { Overview } from '@/components/overview'
import { TaskPageNav } from '@/components/task-page-nav'
import {
  LazyDataTable,
  LazyDeleteRecordAction,
  LazyEvidenceAttachments,
  LazyNotificationList,
  LazyProfileSettingsForm,
  LazyProjectReportPanel,
  LazyProjectVault,
  LazyRecordForm,
  LazyTaskBoard,
  LazyTaskListTable,
  LazyTaskStatusControl,
  LazyWorkTimer,
} from '@/components/dynamic-modules'
import { isVaultEncryptionConfigured } from '@/lib/vault/crypto'
import { loadProjectVaultBundle } from '@/lib/vault/server'
import type { Entity } from '@/types/models'

function renderValue(key: string, value: unknown) {
  if (value === null || value === undefined || value === '') return '—'
  if (key === 'status' || key === 'priority') return titleCase(String(value))
  const safeUrl = ['github_url', 'figma_url', 'live_url', 'link_url'].includes(key) ? safeExternalUrl(value) : null
  if (safeUrl) {
    return (
      <a className="text-primary underline break-all" href={safeUrl} target="_blank" rel="noreferrer">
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
    const data = await list('notifications', {
      limit: 200,
      select: 'id,title,message,read_at,created_at',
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

  if (section === 'task-board' && !id) {
    const page = Math.max(1, Number.parseInt(typeof query.page === 'string' ? query.page : '1', 10) || 1)
    const data = await list('tasks', { limit: 100, page })
    return (
      <>
        <PageHeading
          title={spec.title}
          description={spec.description}
          action={{ href: '/developer/my-tasks/new', label: 'New task' }}
        />
        {data.error && (
          <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
            {data.error}
          </p>
        )}
        <LazyTaskBoard rows={data.rows} role="DEVELOPER" hrefBase="/developer/my-tasks" />
        <TaskPageNav base="/developer/task-board" page={page} total={data.total} size={100} />
      </>
    )
  }

  if (section === 'my-tasks' && id === 'new') {
    await requireRole('DEVELOPER')
    const projectIdParam =
      typeof query.projectId === 'string' && z.uuid().safeParse(query.projectId).success ? query.projectId : undefined
    const initial: Record<string, unknown> = {
      status: 'BACKLOG',
      priority: 'MEDIUM',
      ...(projectIdParam ? { project_id: projectIdParam } : {}),
    }
    const choices = await loadFormChoices('tasks', 'DEVELOPER')
    return (
      <>
        <PageHeading title="New project task" description="Create a task in one of your assigned projects." />
        <LazyRecordForm
          kind="tasks"
          initial={initial}
          choices={choices}
          role="DEVELOPER"
          redirectTo={projectIdParam ? `/developer/projects/${projectIdParam}?tab=tasks` : '/developer/my-tasks'}
        />
      </>
    )
  }

  if (section === 'submit-work' && !id) {
    const taskIdParam = typeof query.taskId === 'string' ? query.taskId : undefined
    const resubmitParam = typeof query.resubmit === 'string' ? query.resubmit : undefined
    const [resubmitRes, choices] = await Promise.all([
      resubmitParam ? findResult('submissions', resubmitParam) : Promise.resolve({ record: null }),
      loadFormChoices('submissions', 'DEVELOPER'),
    ])
    let initial: Record<string, unknown> | undefined
    if (resubmitRes.record) {
      const record = resubmitRes.record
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
    } else if (taskIdParam) {
      initial = { task_id: taskIdParam, work_date: dhakaToday() }
    }
    return (
      <>
        <PageHeading title={spec.title} description={spec.description} />
        <LazyRecordForm kind="submissions" initial={initial} choices={choices} role="DEVELOPER" />
      </>
    )
  }

  if (section === 'add-completed-work' && !id) {
    const projectIdParam = typeof query.projectId === 'string' ? query.projectId : undefined
    const clientIdParam = typeof query.clientId === 'string' ? query.clientId : undefined
    const resubmitParam = typeof query.resubmit === 'string' ? query.resubmit : undefined
    const [resubmitRes, choices] = await Promise.all([
      resubmitParam ? findResult('completed_work', resubmitParam) : Promise.resolve({ record: null }),
      loadFormChoices('completed_work', 'DEVELOPER'),
    ])
    let initial: Record<string, unknown> | undefined
    if (resubmitRes.record) {
      const record = resubmitRes.record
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
    } else if (projectIdParam || clientIdParam) {
      initial = {
        ...(clientIdParam ? { client_id: clientIdParam } : {}),
        ...(projectIdParam ? { project_id: projectIdParam } : {}),
        work_date: dhakaToday(),
      }
    }
    return (
      <>
        <PageHeading title={spec.title} description={spec.description} />
        <LazyRecordForm kind="completed_work" initial={initial} choices={choices} role="DEVELOPER" />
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
          avatarUrl = await getCachedWorkspaceAssetUrl(db, data.avatar_path as string | null, 300)
        }
      }
    }

    return (
      <>
        <PageHeading title={spec.title} description={spec.description} />
        {profileError && (
          <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
            {profileError}
          </p>
        )}
        <LazyProfileSettingsForm role="DEVELOPER" profile={profileData} initialAvatarUrl={avatarUrl} />
      </>
    )
  }

  if (section === 'time-tracking' && !id) {
    const devUser = await requireRole('DEVELOPER')
    const db = isDemoMode() ? null : await supabaseServer()
    const [timerInit, timeData] = await Promise.all([
      loadTimerInitData(devUser.id, db),
      list('time_entries', {
        limit: 500,
        eq: { developer_id: devUser.id },
        select: 'id,work_date,duration_minutes,source,notes,created_at,tasks(title,projects(name))',
        includeCount: false,
      }),
    ])
    const timeChoices = isDemoMode() ? undefined : { task_id: timerInit.tasks }
    return (
      <>
        <PageHeading title={spec.title} description={spec.description} />
        <LazyWorkTimer
          initialTimer={timerInit.timer}
          initialServerTime={timerInit.serverTime}
          initialTasks={isDemoMode() ? undefined : timerInit.tasks}
        />
        <div className="mb-6">
          <h2 className="mb-3 font-bold">Manual time entry</h2>
          <LazyRecordForm kind="time_entries" choices={timeChoices} role="DEVELOPER" />
        </div>
        <h2 className="mb-3 font-bold">My time history</h2>
        {timeData.error && (
          <p role="alert" className="mb-4 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
            {timeData.error}
          </p>
        )}
        <LazyDataTable
          rows={timeData.rows}
          columns={['task_title', 'project_name', 'work_date', 'duration_minutes', 'source', 'notes']}
          title="My time history"
        />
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
            <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
              {recordError}
            </p>
          </>
        )
      }
      if (!record) notFound()

      const rawTab = typeof query.tab === 'string' ? query.tab : 'overview'
      const activeTab = ['overview', 'tasks', 'board', 'team', 'vault', 'work', 'reports', 'activity'].includes(rawTab)
        ? rawTab
        : 'overview'
      const db = isDemoMode() ? null : await supabaseServer()
      const needsMembers = needsProjectMembers(activeTab)
      const taskPage = Math.max(1, Number.parseInt(typeof query.page === 'string' ? query.page : '1', 10) || 1)
      const pagedTasks = activeTab === 'tasks' || activeTab === 'board'
      const showTaskCount = activeTab === 'overview' || pagedTasks

      const [
        projectTasks,
        overviewTasksRes,
        teamFallbackTasksRes,
        membersRes,
        projectWork,
        projectSubsRes,
        projectTimeRes,
        vaultActivityRes,
        vaultBundle,
        reportInitial,
      ] = await Promise.all([
        pagedTasks
          ? list('tasks', { limit: 100, page: taskPage, eq: { project_id: id } })
          : isDemoMode() && activeTab !== 'vault' && activeTab !== 'reports'
            ? list('tasks', { limit: 300, eq: { project_id: id } })
            : Promise.resolve({ rows: [] as Entity[], total: 0 }),
        activeTab === 'overview' && db
          ? db.from('tasks').select('status,estimated_hours').eq('project_id', id).limit(1000)
          : Promise.resolve({ data: null, error: null }),
        activeTab === 'team' && db
          ? db.from('tasks').select('id,task_assignments(profiles(full_name))').eq('project_id', id).limit(300)
          : Promise.resolve({ data: null, error: null }),
        needsMembers && db
          ? db
              .from('project_members')
              .select('developer_id,created_at,profiles!project_members_developer_id_fkey(id,full_name,job_title,skills,status)')
              .eq('project_id', id)
              .limit(200)
          : Promise.resolve({ data: [], error: null }),
        activeTab === 'work' || activeTab === 'activity'
          ? list('completed_work', {
              limit: 200,
              eq: { project_id: id },
              select: 'id,title,work_date,hours,status,created_at,profiles!completed_work_developer_id_fkey(full_name)',
              includeCount: false,
            })
          : Promise.resolve({ rows: [] as Entity[], total: 0, error: undefined }),
        (activeTab === 'work' || activeTab === 'activity') && db
          ? db
              .from('submissions')
              .select('id,task_id,title,work_date,hours,status,created_at,profiles!submissions_developer_id_fkey(full_name),tasks!inner(title,project_id)')
              .eq('tasks.project_id', id)
              .order('work_date', { ascending: false })
              .limit(200)
          : Promise.resolve({ data: [], error: null }),
        activeTab === 'overview' && db
          ? db.from('time_entries').select('duration_minutes,tasks!inner(project_id)').eq('tasks.project_id', id).limit(2000)
          : activeTab === 'work' && db
            ? db
                .from('time_entries')
                .select('id,task_id,work_date,duration_minutes,source,notes,created_at,profiles!time_entries_developer_id_fkey(full_name),tasks!inner(title,project_id)')
                .eq('tasks.project_id', id)
                .order('work_date', { ascending: false })
                .limit(300)
            : Promise.resolve({ data: [], error: null }),
        activeTab === 'activity' && db
          ? db
              .from('project_resource_activity')
              .select('id,action,resource_type,metadata,created_at,actor:profiles!project_resource_activity_actor_id_fkey(full_name)')
              .eq('project_id', id)
              .order('created_at', { ascending: false })
              .limit(100)
          : Promise.resolve({ data: [], error: null }),
        activeTab === 'vault' && db ? loadProjectVaultBundle(db, id) : Promise.resolve(null),
        activeTab === 'reports' && db ? loadProjectReportDataForPage(db, id) : Promise.resolve(null),
      ])

      const overviewTaskRows = overviewTasksRes.data
        ? overviewTasksRes.data.map(r => ({ status: r.status, estimated_hours: r.estimated_hours }))
        : projectTasks.rows
      const taskCountTotal = overviewTasksRes.data ? overviewTasksRes.data.length : projectTasks.total
      const activeTasks = overviewTaskRows.filter(t => t.status !== 'CANCELLED')
      const approvedTasks = activeTasks.filter(t => t.status === 'APPROVED')
      const progress = activeTasks.length ? Math.round((approvedTasks.length / activeTasks.length) * 100) : 0
      const estimatedHours = activeTasks.reduce((sum, t) => sum + Number(t.estimated_hours || 0), 0)
      const loggedHours = ((projectTimeRes.data || []) as Array<Record<string, unknown>>).reduce(
        (sum, t) => sum + Number(t.duration_minutes || 0) / 60,
        0,
      )

      const memberList: Array<{ id: string; name: string; jobTitle?: string; skills?: string[]; status?: string }> = []
      const seenMemberIds = new Set<string>()
      for (const raw of (membersRes.data || []) as Array<Record<string, unknown>>) {
        const profile = raw.profiles as { id?: string; full_name?: string; job_title?: string; skills?: string[]; status?: string } | null
        const memberId = String(raw.developer_id || profile?.id || '')
        if (!memberId || seenMemberIds.has(memberId)) continue
        seenMemberIds.add(memberId)
        memberList.push({
          id: memberId,
          name: profile?.full_name || 'Project member',
          jobTitle: profile?.job_title || undefined,
          skills: Array.isArray(profile?.skills) ? profile.skills : undefined,
          status: profile?.status || undefined,
        })
      }
      if (activeTab === 'team') {
        const fallbackNames = new Set<string>()
        if (teamFallbackTasksRes.data) {
          for (const rawTask of teamFallbackTasksRes.data as Array<{
            task_assignments?: Array<{ profiles?: { full_name?: string } | null }> | null
          }>) {
            for (const a of rawTask.task_assignments || []) {
              const name = a.profiles?.full_name?.trim()
              if (name) fallbackNames.add(name)
            }
          }
        } else {
          for (const t of projectTasks.rows) {
            for (const s of String(t.assignee_name || '').split(',')) {
              const name = s.trim()
              if (name) fallbackNames.add(name)
            }
          }
        }
        for (const name of fallbackNames) {
          if (!memberList.some(m => m.name === name)) {
            memberList.push({ id: name, name })
          }
        }
      }

      const tabs = [
        ['overview', 'Overview'],
        ['tasks', showTaskCount ? `Tasks (${taskCountTotal})` : 'Tasks'],
        ['board', 'Task Board'],
        ['team', needsMembers ? `Team (${memberList.length})` : 'Team'],
        ['vault', 'Project Vault'],
        ['work', 'Work & Time'],
        ['reports', 'Reports'],
        ['activity', 'Activity'],
      ] as const

      return (
        <>
          <PageHeading
            title={String(record.name || 'Project')}
            description={`${String(record.code || '')} · ${String(record.client_name || 'Assigned project')}`.replace(/^ · /, '')}
            action={
              record.status !== 'CANCELLED'
                ? { href: `/developer/my-tasks/new?projectId=${id}`, label: 'New task' }
                : undefined
            }
          />
          {record.status !== 'CANCELLED' && (
            <div className="mb-5 flex flex-wrap items-center gap-2">
              <Link className="btn btn-secondary" href={`/developer/projects/${id}/edit`}>
                Edit project details
              </Link>
            </div>
          )}
          <nav aria-label="Project sections" className="mb-6 flex flex-wrap gap-2 border-b border-border pb-3">
            {tabs.map(([tabKey, label]) => (
              <Link
                key={tabKey}
                href={`/developer/projects/${id}?tab=${tabKey}`}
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
              projectId={id}
              projectName={String(record.name || 'Project')}
              userRole="DEVELOPER"
              userId={devUser.id}
              encryptionConfigured={isVaultEncryptionConfigured()}
              initialData={vaultBundle && !vaultBundle.error ? vaultBundle : undefined}
            />
          ) : activeTab === 'board' ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="muted text-sm">Drag tasks or use the status selector to update project task progress.</p>
                <Link className="btn btn-primary text-xs" href={`/developer/my-tasks/new?projectId=${id}`}>
                  + New task
                </Link>
              </div>
              <LazyTaskBoard rows={projectTasks.rows} role="DEVELOPER" hrefBase="/developer/my-tasks" />
              <TaskPageNav base={`/developer/projects/${id}?tab=board`} page={taskPage} total={projectTasks.total} size={100} />
            </div>
          ) : activeTab === 'tasks' ? (
            <section className="card max-w-5xl p-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold">Project tasks ({projectTasks.total})</h2>
                <div className="flex flex-wrap gap-2">
                  <Link className="btn btn-secondary text-xs" href={`/developer/projects/${id}?tab=board`}>
                    Open task board
                  </Link>
                  <Link className="btn btn-primary text-xs" href={`/developer/my-tasks/new?projectId=${id}`}>
                    + New task
                  </Link>
                </div>
              </div>
              {projectTasks.rows.length === 0 ? (
                <p className="muted text-sm">No tasks created for this project yet.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {projectTasks.rows.map(task => (
                    <li key={task.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
                      <div className="min-w-0">
                        <Link href={`/developer/my-tasks/${task.id}`} className="font-semibold text-primary hover:underline">
                          {String(task.title)}
                        </Link>
                        <p className="muted text-xs">
                          {String(task.assignee_name || 'Unassigned')}
                          {task.deadline ? ` · Due ${formatDisplayDate(task.deadline) || String(task.deadline)}` : ''}
                          {task.priority ? ` · ${titleCase(String(task.priority))}` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="badge">{titleCase(String(task.status || ''))}</span>
                        <Link className="text-xs font-semibold text-muted-foreground hover:text-primary" href={`/developer/my-tasks/${task.id}/edit`}>
                          Edit
                        </Link>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <TaskPageNav base={`/developer/projects/${id}?tab=tasks`} page={taskPage} total={projectTasks.total} size={100} />
            </section>
          ) : activeTab === 'team' ? (
            <section className="card max-w-4xl p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-bold">Project team ({memberList.length})</h2>
                <span className="muted text-xs">Team membership is managed by Admins</span>
              </div>
              {memberList.length > 0 ? (
                <ul className="divide-y divide-border">
                  {memberList.map(member => (
                    <li key={member.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                      <div>
                        <p className="font-semibold text-sm text-foreground">{member.name}</p>
                        {member.jobTitle && <p className="muted text-xs">{member.jobTitle}</p>}
                        {member.skills && member.skills.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {member.skills.map(skill => (
                              <span key={skill} className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                                {skill}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      {member.status && <span className="badge">{titleCase(member.status)}</span>}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted text-sm">No project team members recorded yet.</p>
              )}
            </section>
          ) : activeTab === 'work' ? (
            <div className="max-w-5xl space-y-6">
              <div className="flex flex-wrap gap-2">
                <Link className="btn btn-primary text-xs" href="/developer/submit-work">
                  Submit task work
                </Link>
                <Link
                  className="btn btn-secondary text-xs"
                  href={`/developer/add-completed-work?projectId=${id}${record.client_id ? `&clientId=${String(record.client_id)}` : ''}`}
                >
                  Add completed work
                </Link>
                <Link className="btn btn-secondary text-xs" href="/developer/time-tracking">
                  Log time
                </Link>
              </div>

              <section className="card p-6">
                <h2 className="mb-3 font-bold">
                  Task submissions ({(projectSubsRes.data || []).length})
                </h2>
                {!projectSubsRes.data || projectSubsRes.data.length === 0 ? (
                  <p className="muted text-sm">No task submissions for this project yet.</p>
                ) : (
                  <ul className="divide-y divide-border text-sm">
                    {(projectSubsRes.data as Array<Record<string, unknown>>).map(sub => {
                      const dev = sub.profiles as { full_name?: string } | null
                      const task = sub.tasks as { title?: string } | null
                      return (
                        <li key={String(sub.id)} className="flex flex-wrap items-center justify-between gap-2 py-3">
                          <div>
                            <Link href={`/developer/my-submissions/${String(sub.id)}`} className="font-semibold text-primary hover:underline">
                              {String(sub.title || '')}
                            </Link>
                            <p className="muted text-xs">
                              {dev?.full_name || 'Developer'}
                              {task?.title ? ` · ${task.title}` : ''}
                              {` · ${String(sub.work_date || '')} · ${Number(sub.hours || 0)} h`}
                            </p>
                          </div>
                          <span className="badge">{titleCase(String(sub.status || ''))}</span>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>

              <section className="card p-6">
                <h2 className="mb-3 font-bold">Completed work ({projectWork.rows.length})</h2>
                {projectWork.rows.length === 0 ? (
                  <p className="muted text-sm">No completed work entries logged for this project yet.</p>
                ) : (
                  <ul className="divide-y divide-border text-sm">
                    {projectWork.rows.map(work => (
                      <li key={work.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                        <div>
                          <Link href={`/developer/my-submissions/work_${work.id}`} className="font-semibold text-primary hover:underline">
                            {String(work.title || '')}
                          </Link>
                          <p className="muted text-xs">
                            {String(work.developer_name || 'Developer')} · {String(work.work_date || '')} · {Number(work.hours || 0)} h
                          </p>
                        </div>
                        <span className="badge">{titleCase(String(work.status || ''))}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="card p-6">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="font-bold">Project time entries ({(projectTimeRes.data || []).length})</h2>
                  <span className="badge">{loggedHours.toFixed(1)} h logged</span>
                </div>
                {!projectTimeRes.data || projectTimeRes.data.length === 0 ? (
                  <p className="muted text-sm">No time entries logged for this project yet.</p>
                ) : (
                  <ul className="divide-y divide-border text-sm">
                    {(projectTimeRes.data as Array<Record<string, unknown>>).map(entry => {
                      const dev = entry.profiles as { full_name?: string } | null
                      const task = entry.tasks as { title?: string } | null
                      return (
                        <li key={String(entry.id)} className="flex flex-wrap items-center justify-between gap-2 py-3">
                          <div>
                            <p className="font-semibold text-foreground">{task?.title || 'Task'}</p>
                            <p className="muted text-xs">
                              {dev?.full_name || 'Developer'} · {String(entry.work_date || '')} · {String(entry.source || '')}
                              {entry.notes ? ` · ${String(entry.notes)}` : ''}
                            </p>
                          </div>
                          <span className="badge">{Number(entry.duration_minutes || 0)} min</span>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>
            </div>
          ) : activeTab === 'reports' ? (
            <LazyProjectReportPanel projectId={id} initialData={reportInitial} />
          ) : activeTab === 'activity' ? (
            <div className="max-w-4xl space-y-6">
              <section className="card p-6 space-y-4">
                <h2 className="font-bold">Project resource &amp; vault activity</h2>
                {!vaultActivityRes.data || vaultActivityRes.data.length === 0 ? (
                  <p className="muted text-sm">No Project Vault activity recorded yet.</p>
                ) : (
                  <ul className="divide-y divide-border text-sm">
                    {(vaultActivityRes.data as Array<Record<string, unknown>>).map(item => {
                      const actor = item.actor as { full_name?: string } | null
                      return (
                        <li key={String(item.id)} className="flex flex-wrap items-center justify-between gap-2 py-3">
                          <div>
                            <p className="font-semibold text-foreground">{String(item.action)}</p>
                            <p className="muted text-xs">
                              {actor?.full_name || 'Project member'} · {String(item.resource_type)}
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

              <section className="card p-6 space-y-4">
                <h2 className="font-bold">Recent project submissions &amp; work</h2>
                {(!projectSubsRes.data || projectSubsRes.data.length === 0) && projectWork.rows.length === 0 ? (
                  <p className="muted text-sm">No work activity recorded yet.</p>
                ) : (
                  <ul className="divide-y divide-border text-sm">
                    {[
                      ...((projectSubsRes.data || []) as Array<Record<string, unknown>>).map(sub => ({
                        id: `sub-${String(sub.id)}`,
                        title: String(sub.title || ''),
                        actor: ((sub.profiles as { full_name?: string } | null)?.full_name) || 'Developer',
                        kind: 'Task submission',
                        status: String(sub.status || ''),
                        when: String(sub.created_at || sub.work_date || ''),
                      })),
                      ...projectWork.rows.map(work => ({
                        id: `work-${work.id}`,
                        title: String(work.title || ''),
                        actor: String(work.developer_name || 'Developer'),
                        kind: 'Completed work',
                        status: String(work.status || ''),
                        when: String(work.created_at || work.work_date || ''),
                      })),
                    ]
                      .sort((a, b) => b.when.localeCompare(a.when))
                      .slice(0, 30)
                      .map(entry => (
                        <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                          <div>
                            <p className="font-semibold text-foreground">{entry.title}</p>
                            <p className="muted text-xs">
                              {entry.actor} · {entry.kind} · {titleCase(entry.status)}
                            </p>
                          </div>
                          <span className="muted text-xs">{formatDisplayDate(entry.when) || entry.when}</span>
                        </li>
                      ))}
                  </ul>
                )}
              </section>
            </div>
          ) : (
            <div className="max-w-4xl space-y-6">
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
              </div>
              <section className="card p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-bold">Project progress</h2>
                    <p className="muted text-xs">
                      {approvedTasks.length} of {activeTasks.length} active task(s) approved · {loggedHours.toFixed(1)} h logged / {estimatedHours.toFixed(1)} h estimated
                    </p>
                  </div>
                  <span className="badge">{progress}%</span>
                </div>
                <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-primary" style={{ width: `${progress}%` }} />
                </div>
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="label">Project team</p>
                    {memberList.length > 0 ? (
                      <div className="flex flex-wrap gap-2">
                        {memberList.map(m => (
                          <span key={m.id} className="badge">
                            {m.name}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="muted text-sm">No project members listed yet.</p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Link href={`/developer/projects/${id}?tab=board`} className="btn btn-secondary text-xs">
                      Task Board
                    </Link>
                    <Link href={`/developer/projects/${id}?tab=reports`} className="btn btn-secondary text-xs">
                      Reports
                    </Link>
                    <Link href={`/developer/projects/${id}?tab=vault`} className="btn btn-primary text-xs">
                      Open Project Vault
                    </Link>
                  </div>
                </div>
              </section>
            </div>
          )}
        </>
      )
    }

    if (section === 'my-submissions') {
      const devUser = await requireRole('DEVELOPER')
      const isSelfReported = id.startsWith('work_')
      const actualId = isSelfReported ? id.slice(5) : id
      if (!isDemoMode() && !z.uuid().safeParse(actualId).success) notFound()
      const collection = isSelfReported ? 'completed_work' : 'submissions'
      const { record, error: recordError } = await findResult(collection, actualId)
      if (recordError) {
        return (
          <>
            <PageHeading title="Submission details" description={`Unable to load work ${actualId}`} />
            <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
              {recordError}
            </p>
          </>
        )
      }
      if (!record) notFound()

      const isOwnSubmission = String(record.developer_id || '') === devUser.id
      const att = await getWorkAttachments(collection, actualId)
      const canResubmit = isOwnSubmission && (record.status === 'REVISION_REQUIRED' || record.status === 'REJECTED')
      const resubmitHref = isSelfReported
        ? `/developer/add-completed-work?resubmit=${actualId}`
        : `/developer/submit-work?resubmit=${actualId}`

      return (
        <>
          <PageHeading title={String(record.title || 'Submission')} description={`${titleCase(collection)} · ${actualId}`} />
          {isOwnSubmission && record.status === 'PENDING_VERIFICATION' && (
            <div className="mb-5"><LazyDeleteRecordAction kind={collection} ids={[actualId]} names={[String(record.title)]} returnTo="/developer/my-submissions" /></div>
          )}
          {canResubmit && (
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-warning p-4">
              <div>
                <p className="text-sm font-semibold text-warning-foreground">Action required: {titleCase(String(record.status))}</p>
                <p className="text-xs text-warning-foreground">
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
            <p role="alert" className="mt-4 max-w-4xl rounded-lg bg-warning p-3 text-sm text-warning-foreground">
              Could not load attachments: {att.error}
            </p>
          )}
          <LazyEvidenceAttachments
            parentKind={collection}
            parentId={actualId}
            initial={att.items}
            canManage={isOwnSubmission && record.status === 'PENDING_VERIFICATION'}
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
    const [{ record, error: recordError }, taskSubmissions] = await Promise.all([
      findResult('tasks', id),
      list('submissions', {
        limit: 50,
        eq: { task_id: id },
        select: 'id,title,work_date,hours,status,profiles!submissions_developer_id_fkey(full_name)',
        includeCount: false,
      }),
    ])
    if (recordError) {
      return (
        <>
          <PageHeading title={spec.title} description={`Unable to load task ${id}`} />
          <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
            {recordError}
          </p>
        </>
      )
    }
    if (!record) notFound()
    const taskUser = await requireRole('DEVELOPER')

    return (
      <>
        <PageHeading title={String(record.title)} description={`Task ${taskDisplayId(String(record.id))}`} />
        <div className="mb-5 flex flex-wrap gap-2">
          <LazyTaskStatusControl id={id} status={String(record.status || 'ASSIGNED')} role="DEVELOPER" />
          <Link href={`/developer/my-tasks/${id}/edit`} className="btn btn-secondary">
            Edit task
          </Link>
          {record.created_by === taskUser.id && record.status === 'BACKLOG' && (
            <LazyDeleteRecordAction kind="tasks" ids={[id]} names={[String(record.title)]} returnTo="/developer/my-tasks" />
          )}
          <Link href={`/developer/submit-work?taskId=${id}`} className="btn btn-primary">
            Submit work for this task
          </Link>
          {record.project_id ? (
            <Link href={`/developer/projects/${String(record.project_id)}`} className="btn btn-secondary">
              Open project
            </Link>
          ) : null}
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
              <p className="label">Assignees</p>
              <p className="text-sm">{String(record.assignee_name || 'Unassigned')}</p>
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
          <h2 className="mb-3 font-bold">Submissions for this task ({taskSubmissions.rows.length})</h2>
          {taskSubmissions.rows.length === 0 ? (
            <p className="muted text-sm">No submissions sent for this task yet.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {taskSubmissions.rows.map(sub => (
                <li key={sub.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3">
                  <div>
                    <Link href={`/developer/my-submissions/${sub.id}`} className="font-semibold text-primary hover:underline">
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

  if (section === 'my-submissions' || section === 'revisions') {
    const devUser = await requireRole('DEVELOPER')
    const eqSubs: Record<string, string> =
      section === 'revisions'
        ? { developer_id: devUser.id, status: 'REVISION_REQUIRED' }
        : { developer_id: devUser.id }
    const [assigned, selfReported] = await Promise.all([
      list('submissions', {
        limit: 500,
        eq: eqSubs,
        select: 'id,title,work_date,hours,status,review_feedback,created_at,tasks(title)',
        includeCount: false,
      }),
      list('completed_work', {
        limit: 500,
        eq: eqSubs,
        select: 'id,title,work_date,hours,status,review_feedback,created_at,projects(name)',
        includeCount: false,
      }),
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
          <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
            {err}
          </p>
        )}
        <LazyDataTable
          rows={rows}
          columns={spec.columns || []}
          statuses={spec.statuses}
          hrefBase="/developer/my-submissions"
          title={spec.title}
        />
      </>
    )
  }

  if (section === 'my-tasks' && !id) {
    const state = parseTaskListState(query)
    const data = await listTaskTable(state)
    return (
      <>
        <PageHeading title={spec.title} description={spec.description} action={{ href: '/developer/my-tasks/new', label: 'New task' }} />
        <div className="mb-4 flex flex-wrap gap-2"><Link className="btn btn-secondary text-xs" href="/developer/task-board">Open Task Board</Link></div>
        {data.error && <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">{data.error}</p>}
        <LazyTaskListTable data={data} state={state} base="/developer/my-tasks" statuses={[...(spec.statuses || []), 'CANCELLED']} title={spec.title} />
      </>
    )
  }

  if (section === 'projects') {
    const db = isDemoMode() ? null : await supabaseServer()
    const [data, tasksData] = await Promise.all([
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
            .then(({ data: rows, error }) => ({
              rows: (rows || []) as Array<{ project_id: string; status: string }>,
              error: error?.message,
            }))
        : list('tasks', { limit: 1000, includeCount: false }).then(res => ({
            rows: res.rows.map(r => ({ project_id: String(r.project_id || ''), status: String(r.status || '') })),
            error: res.error,
          })),
    ])
    const stats = new Map<string, { total: number; approved: number }>()
    for (const task of tasksData.rows) {
      if (task.status === 'CANCELLED' || !task.project_id) continue
      const prev = stats.get(task.project_id) || { total: 0, approved: 0 }
      prev.total += 1
      if (task.status === 'APPROVED') prev.approved += 1
      stats.set(task.project_id, prev)
    }
    const rows = data.rows.map(project => {
      const s = stats.get(project.id)
      const pct = s && s.total > 0 ? Math.round((s.approved / s.total) * 100) : 0
      return { ...project, progress: `${pct}%` } as Entity
    })
    const err = Array.from(new Set([data.error, tasksData.error].filter(Boolean))).join(' · ')
    return (
      <>
        <PageHeading title={spec.title} description={spec.description} />
        {err && (
          <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
            {err}
          </p>
        )}
        <LazyDataTable
          rows={rows}
          columns={spec.columns || []}
          statuses={spec.statuses}
          hrefBase="/developer/projects"
          title={spec.title}
        />
      </>
    )
  }

  const data = await list(spec.collection, { limit: 500, includeCount: false })
  return (
    <>
      <PageHeading
        title={spec.title}
        description={spec.description}
        action={section === 'my-tasks' ? { href: '/developer/my-tasks/new', label: 'New task' } : undefined}
      />
      {section === 'my-tasks' && (
        <div className="mb-4 flex flex-wrap gap-2">
          <Link className="btn btn-secondary text-xs" href="/developer/task-board">
            Open Task Board
          </Link>
        </div>
      )}
      {data.error && (
        <p role="alert" className="mb-5 rounded-lg bg-destructive p-4 text-sm text-destructive-foreground">
          {data.error}
        </p>
      )}
      <LazyDataTable
        rows={data.rows}
        columns={spec.columns || []}
        statuses={spec.statuses}
        hrefBase={section === 'my-tasks' ? '/developer/my-tasks' : undefined}
        title={spec.title}
      />
    </>
  )
}
