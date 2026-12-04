import Link from 'next/link'
import { BarChart3, Bell, CheckCircle2, Clock3, FolderKanban, Users, AlertCircle } from 'lucide-react'
import { list, flatten } from '@/lib/repository'
import { isDemoMode } from '@/lib/config'
import { dhakaToday, formatDisplayDate } from '@/lib/dates'
import { titleCase } from '@/config/pages'
import { currentUser, type Role } from '@/lib/auth'
import { buildDashboardChartData } from '@/lib/dashboard-charts-data'
import { supabaseServer } from '@/lib/supabase/server'
import type { Entity, Page } from '@/types/models'
import { LazyDashboardCharts, LazyDataTable } from './dynamic-modules'
import { PageHeading } from './page-heading'

const emptyPage: Page<Entity> = { rows: [], total: 0 }

export async function Overview({
  role,
  heading,
}: {
  role: Role
  heading?: { title: string; description: string }
}) {
  const isAdmin = role === 'ADMIN'
  const today = dhakaToday()
  const me = isAdmin ? null : await currentUser()
  const db = isDemoMode() ? null : await supabaseServer()

  let taskRows: Entity[] = []
  let totalTaskCount = 0
  let activeProjectsCount = 0
  let totalProjectsCount = 0
  let totalClientsCount = 0
  let totalDevelopersCount = 0
  let timeEntryRows: Array<{ work_date?: unknown; duration_minutes?: unknown; [key: string]: unknown }> = []
  let adminPendingReviews: Array<{ id: string; title: string; developer_name: string; status: string; href: string }> = []
  let adminPendingCount = 0
  let devSubmissions: Entity[] = []
  let devCompletedWork: Entity[] = []
  let devNotifications: Entity[] = []
  const errorMessages: Array<string | undefined> = []

  if (db) {
    if (isAdmin) {
      const [tasksRes, projectsRes, clientsCountRes, devsCountRes, timeRes, subsPendingRes, workPendingRes] =
        await Promise.all([
          db
            .from('tasks')
            .select('id,title,status,deadline,project_id,created_at,projects(name)')
            .order('created_at', { ascending: false })
            .limit(500),
          db.from('projects').select('id,status').limit(500),
          db.from('clients').select('id', { count: 'exact', head: true }),
          db.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'DEVELOPER'),
          db.from('time_entries').select('work_date,duration_minutes').limit(500),
          db
            .from('submissions')
            .select('id,title,status,created_at,profiles!submissions_developer_id_fkey(full_name)', { count: 'exact' })
            .eq('status', 'PENDING_VERIFICATION')
            .order('created_at', { ascending: false })
            .limit(5),
          db
            .from('completed_work')
            .select('id,title,status,created_at,profiles!completed_work_developer_id_fkey(full_name)', { count: 'exact' })
            .eq('status', 'PENDING_VERIFICATION')
            .order('created_at', { ascending: false })
            .limit(5),
        ])

      if (tasksRes.error) errorMessages.push(`Tasks: ${tasksRes.error.message}`)
      if (projectsRes.error) errorMessages.push(`Projects: ${projectsRes.error.message}`)
      if (clientsCountRes.error) errorMessages.push(`Clients: ${clientsCountRes.error.message}`)
      if (devsCountRes.error) errorMessages.push(`Developers: ${devsCountRes.error.message}`)
      if (timeRes.error) errorMessages.push(`Time entries: ${timeRes.error.message}`)
      if (subsPendingRes.error) errorMessages.push(`Submissions: ${subsPendingRes.error.message}`)
      if (workPendingRes.error) errorMessages.push(`Completed work: ${workPendingRes.error.message}`)

      taskRows = (tasksRes.data || []).map(raw => flatten('tasks', raw as unknown as Record<string, unknown>))
      totalTaskCount = taskRows.length
      const projRows = projectsRes.data || []
      totalProjectsCount = projRows.length
      activeProjectsCount = projRows.filter(p => p.status === 'ACTIVE').length
      totalClientsCount = clientsCountRes.count ?? 0
      totalDevelopersCount = devsCountRes.count ?? 0
      timeEntryRows = (timeRes.data || []) as Array<{ work_date?: unknown; duration_minutes?: unknown; [key: string]: unknown }>

      const pendingSubs = (subsPendingRes.data || []).map(raw => {
        const rec = raw as unknown as Record<string, unknown>
        const prof = rec.profiles as { full_name?: string } | null
        return {
          id: String(rec.id),
          title: String(rec.title || ''),
          developer_name: prof?.full_name || 'Developer',
          status: String(rec.status || ''),
          created_at: String(rec.created_at || ''),
          href: `/admin/verifications/${String(rec.id)}`,
        }
      })
      const pendingWork = (workPendingRes.data || []).map(raw => {
        const rec = raw as unknown as Record<string, unknown>
        const prof = rec.profiles as { full_name?: string } | null
        return {
          id: String(rec.id),
          title: String(rec.title || ''),
          developer_name: prof?.full_name || 'Developer',
          status: String(rec.status || ''),
          created_at: String(rec.created_at || ''),
          href: `/admin/verifications/work_${String(rec.id)}`,
        }
      })
      adminPendingCount = (subsPendingRes.count ?? pendingSubs.length) + (workPendingRes.count ?? pendingWork.length)
      adminPendingReviews = [...pendingSubs, ...pendingWork]
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, 5)
    } else {
      const [tasksRes, projectsRes, subsRes, workRes, timeRes, notifsRes] = await Promise.all([
        db
          .from('tasks')
          .select('id,title,status,deadline,project_id,created_at,projects(name)')
          .order('created_at', { ascending: false })
          .limit(500),
        db.from('projects').select('id,status').limit(500),
        me
          ? db
              .from('submissions')
              .select('id,task_id,title,work_date,status,created_at')
              .eq('developer_id', me.id)
              .order('created_at', { ascending: false })
              .limit(500)
          : Promise.resolve({ data: [], error: null }),
        me
          ? db
              .from('completed_work')
              .select('id,title,work_date,status,created_at')
              .eq('developer_id', me.id)
              .order('created_at', { ascending: false })
              .limit(500)
          : Promise.resolve({ data: [], error: null }),
        me
          ? db
              .from('time_entries')
              .select('work_date,duration_minutes')
              .eq('developer_id', me.id)
              .limit(500)
          : Promise.resolve({ data: [], error: null }),
        db
          .from('notifications')
          .select('id,title,message,read_at,created_at')
          .order('created_at', { ascending: false })
          .limit(4),
      ])

      if (tasksRes.error) errorMessages.push(`Tasks: ${tasksRes.error.message}`)
      if (projectsRes.error) errorMessages.push(`Projects: ${projectsRes.error.message}`)
      if (subsRes.error) errorMessages.push(`Submissions: ${subsRes.error.message}`)
      if (workRes.error) errorMessages.push(`Completed work: ${workRes.error.message}`)
      if (timeRes.error) errorMessages.push(`Time entries: ${timeRes.error.message}`)
      if (notifsRes.error) errorMessages.push(`Notifications: ${notifsRes.error.message}`)

      taskRows = (tasksRes.data || []).map(raw => flatten('tasks', raw as unknown as Record<string, unknown>))
      totalTaskCount = taskRows.length
      totalProjectsCount = (projectsRes.data || []).length
      devSubmissions = (subsRes.data || []) as Entity[]
      devCompletedWork = (workRes.data || []) as Entity[]
      timeEntryRows = (timeRes.data || []) as Array<{ work_date?: unknown; duration_minutes?: unknown; [key: string]: unknown }>
      devNotifications = (notifsRes.data || []) as Entity[]
    }
  } else {
    const devFilter = !isAdmin && me ? { developer_id: me.id } : undefined
    const [tasks, submissions, completedWork, timeEntries, projects, clients, people, notifications] = await Promise.all([
      list('tasks', { limit: 500 }),
      list('submissions', { limit: 500, eq: devFilter }),
      list('completed_work', { limit: 500, eq: devFilter }),
      list('time_entries', { limit: 500, eq: devFilter }),
      list('projects', { limit: 500 }),
      isAdmin ? list('clients', { limit: 500 }) : Promise.resolve(emptyPage),
      isAdmin ? list('profiles', { limit: 500, eq: { role: 'DEVELOPER' } }) : Promise.resolve(emptyPage),
      isAdmin ? Promise.resolve(emptyPage) : list('notifications', { limit: 6 }),
    ])

    errorMessages.push(
      tasks.error && `Tasks: ${tasks.error}`,
      submissions.error && `Submissions: ${submissions.error}`,
      completedWork.error && `Completed work: ${completedWork.error}`,
      timeEntries.error && `Time entries: ${timeEntries.error}`,
      projects.error && `Projects: ${projects.error}`,
      clients.error && `Clients: ${clients.error}`,
      people.error && `Developers: ${people.error}`,
      notifications.error && `Notifications: ${notifications.error}`,
    )

    taskRows = tasks.rows
    totalTaskCount = tasks.total
    totalProjectsCount = projects.total
    activeProjectsCount = projects.rows.filter(r => r.status === 'ACTIVE').length
    totalClientsCount = clients.total
    totalDevelopersCount = people.total
    timeEntryRows = timeEntries.rows
    devSubmissions = submissions.rows
    devCompletedWork = completedWork.rows
    devNotifications = notifications.rows

    if (isAdmin) {
      const pendingAll = [
        ...submissions.rows
          .filter(r => r.status === 'PENDING_VERIFICATION')
          .map(r => ({
            id: r.id,
            title: String(r.title || ''),
            developer_name: String(r.developer_name || 'Developer'),
            status: String(r.status || ''),
            href: `/admin/verifications/${r.id}`,
          })),
        ...completedWork.rows
          .filter(r => r.status === 'PENDING_VERIFICATION')
          .map(r => ({
            id: r.id,
            title: String(r.title || ''),
            developer_name: String(r.developer_name || 'Developer'),
            status: String(r.status || ''),
            href: `/admin/verifications/work_${r.id}`,
          })),
      ]
      adminPendingCount = pendingAll.length
      adminPendingReviews = pendingAll.slice(0, 5)
    }
  }

  const queryErrors = Array.from(new Set(errorMessages.filter((item): item is string => Boolean(item))))

  const developerRecentSubmissions = [...devSubmissions, ...devCompletedWork].sort((a, b) =>
    String(b.work_date || b.created_at || '').localeCompare(String(a.work_date || a.created_at || '')),
  )

  const totalHours = timeEntryRows.reduce((sum, entry) => sum + Number(entry.duration_minutes || 0) / 60, 0)

  let approvedTasksCount = 0
  let revisionTasksCount = 0
  let activeDevTasksCount = 0
  let overdueCount = 0
  for (const t of taskRows) {
    if (t.status === 'APPROVED') approvedTasksCount += 1
    if (t.status === 'REVISION_REQUIRED') revisionTasksCount += 1
    if (t.status === 'IN_PROGRESS' || t.status === 'ASSIGNED') activeDevTasksCount += 1
    if (t.deadline && String(t.deadline) < today && t.status !== 'APPROVED' && t.status !== 'CANCELLED') {
      overdueCount += 1
    }
  }

  const chartData = buildDashboardChartData(taskRows, timeEntryRows)

  const metrics = isAdmin
    ? ([
        ['Total clients', totalClientsCount, Users],
        ['Active projects', activeProjectsCount, FolderKanban],
        ['Developers', totalDevelopersCount, Users],
        ['Total tasks', totalTaskCount, BarChart3],
        ['Completed tasks', approvedTasksCount, CheckCircle2],
        ['Pending reviews', adminPendingCount, Clock3],
        ['Revision required', revisionTasksCount, AlertCircle],
        ['Overdue tasks', overdueCount, AlertCircle],
      ] as const)
    : ([
        ['Assigned projects', totalProjectsCount, FolderKanban],
        ['Project tasks', totalTaskCount, BarChart3],
        ['Active tasks', activeDevTasksCount, Clock3],
        ['Completed tasks', approvedTasksCount, CheckCircle2],
        ['Pending reviews', developerRecentSubmissions.filter(r => r.status === 'PENDING_VERIFICATION').length, Clock3],
        ['Revision required', developerRecentSubmissions.filter(r => r.status === 'REVISION_REQUIRED').length, AlertCircle],
        ['My logged hours', `${totalHours.toFixed(1)} h`, BarChart3],
        ['Overdue tasks', overdueCount, AlertCircle],
      ] as const)

  const pageTitle = heading?.title || (isAdmin ? 'Good morning, Admin' : 'Your workspace')
  const pageDescription =
    heading?.description || (isAdmin ? 'Here is what is happening across your agency.' : 'Stay focused on the projects and tasks assigned to you.')

  return (
    <>
      <PageHeading title={pageTitle} description={pageDescription} />
      {queryErrors.length > 0 && (
        <div role="alert" className="mb-5 space-y-1 rounded-lg bg-amber-50 p-4 text-sm text-amber-800">
          {queryErrors.map(message => (
            <p key={message}>{message}</p>
          ))}
        </div>
      )}
      <div className="mb-7 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {metrics.map(([label, value, Icon]) => (
          <div className="card p-5" key={label}>
            <div className="flex items-center justify-between">
              <span className="muted text-sm">{label}</span>
              <Icon size={19} className="text-indigo-500" />
            </div>
            <div className="mt-3 text-3xl font-bold">{value}</div>
          </div>
        ))}
      </div>
      <LazyDashboardCharts chartData={chartData} />
      <div className="grid gap-6 xl:grid-cols-3">
        <section className="xl:col-span-2">
          <div className="mb-3 flex justify-between">
            <h2 className="font-bold">{isAdmin ? 'Recent tasks' : 'Project tasks'}</h2>
            <Link className="text-sm text-indigo-600 hover:underline" href={isAdmin ? '/admin/tasks' : '/developer/my-tasks'}>
              View all
            </Link>
          </div>
          <LazyDataTable
            rows={taskRows.slice(0, 6)}
            columns={['title', 'project_name', 'status', 'deadline']}
            hrefBase={isAdmin ? '/admin/tasks' : '/developer/my-tasks'}
          />
        </section>
        <div className="space-y-6">
          <section>
            <div className="mb-3 flex justify-between">
              <h2 className="font-bold">{isAdmin ? 'Pending reviews' : 'My recent submissions'}</h2>
              <Link
                className="text-sm text-indigo-600 hover:underline"
                href={isAdmin ? '/admin/verifications' : '/developer/my-submissions'}
              >
                View all
              </Link>
            </div>
            <div className="card divide-y divide-slate-100">
              {isAdmin ? (
                adminPendingReviews.length > 0 ? (
                  adminPendingReviews.map(row => (
                    <Link className="block p-4 hover:bg-slate-50" key={row.href} href={row.href}>
                      <p className="text-sm font-semibold">{row.title}</p>
                      <p className="muted mt-1 text-xs">
                        {row.developer_name} · {titleCase(row.status)}
                      </p>
                    </Link>
                  ))
                ) : (
                  <p className="muted p-5 text-sm">Nothing needs review right now.</p>
                )
              ) : developerRecentSubmissions.length > 0 ? (
                developerRecentSubmissions.slice(0, 5).map(row => (
                  <Link
                    key={row.id}
                    href={`/developer/my-submissions/${'task_id' in row ? row.id : `work_${row.id}`}`}
                    className="block p-4 hover:bg-slate-50"
                  >
                    <p className="text-sm font-semibold">{String(row.title || '')}</p>
                    <p className="muted mt-1 text-xs">
                      {String(row.work_date || '')} · {titleCase(String(row.status || ''))}
                    </p>
                  </Link>
                ))
              ) : (
                <p className="muted p-5 text-sm">No work submissions yet.</p>
              )}
            </div>
          </section>

          {!isAdmin && (
            <section>
              <div className="mb-3 flex items-center justify-between">
                <h2 className="flex items-center gap-2 font-bold">
                  <Bell size={16} className="text-indigo-500" />
                  <span>Recent notifications</span>
                </h2>
                <Link className="text-sm text-indigo-600 hover:underline" href="/developer/notifications">
                  View all
                </Link>
              </div>
              <div className="card divide-y divide-slate-100">
                {devNotifications.length > 0 ? (
                  devNotifications.slice(0, 4).map(item => (
                    <div key={item.id} className={`p-4 ${!item.read_at ? 'bg-indigo-50/40' : ''}`}>
                      <p className="text-sm font-semibold">{String(item.title || '')}</p>
                      <p className="muted mt-1 text-xs">{String(item.message || '')}</p>
                      <p className="muted mt-1 text-[11px]">
                        {formatDisplayDate(item.created_at) || String(item.created_at || '')}
                      </p>
                    </div>
                  ))
                ) : (
                  <p className="muted p-5 text-sm">No notifications yet.</p>
                )}
              </div>
            </section>
          )}
        </div>
      </div>
    </>
  )
}
