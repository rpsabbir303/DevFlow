import Link from 'next/link'
import { BarChart3, Bell, CheckCircle2, Clock3, FolderKanban, Users, AlertCircle } from 'lucide-react'
import { list } from '@/lib/repository'
import { dhakaToday, formatDisplayDate } from '@/lib/dates'
import { titleCase } from '@/config/pages'
import { currentUser, type Role } from '@/lib/auth'
import type { Entity, Page } from '@/types/models'
import { DataTable } from './data-table'
import { PageHeading } from './page-heading'
import { DashboardCharts } from './dashboard-charts'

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

  const queryErrors = Array.from(
    new Set(
      [
        tasks.error && `Tasks: ${tasks.error}`,
        submissions.error && `Submissions: ${submissions.error}`,
        completedWork.error && `Completed work: ${completedWork.error}`,
        timeEntries.error && `Time entries: ${timeEntries.error}`,
        projects.error && `Projects: ${projects.error}`,
        clients.error && `Clients: ${clients.error}`,
        people.error && `Developers: ${people.error}`,
        notifications.error && `Notifications: ${notifications.error}`,
      ].filter((item): item is string => Boolean(item)),
    ),
  )

  const allPendingReviews = [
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

  const developerRecentSubmissions = [...submissions.rows, ...completedWork.rows]
    .sort((a, b) => String(b.work_date || b.created_at || '').localeCompare(String(a.work_date || a.created_at || '')))

  const totalHours = timeEntries.rows.reduce((sum, entry) => sum + Number(entry.duration_minutes || 0) / 60, 0)

  const overdueCount = tasks.rows.filter(
    r => r.deadline && String(r.deadline) < today && r.status !== 'APPROVED' && r.status !== 'CANCELLED',
  ).length

  const metrics = isAdmin
    ? ([
        ['Total clients', clients.total, Users],
        ['Active projects', projects.rows.filter(r => r.status === 'ACTIVE').length, FolderKanban],
        ['Developers', people.total, Users],
        ['Total tasks', tasks.total, BarChart3],
        ['Completed tasks', tasks.rows.filter(r => r.status === 'APPROVED').length, CheckCircle2],
        ['Pending reviews', allPendingReviews.length, Clock3],
        ['Revision required', tasks.rows.filter(r => r.status === 'REVISION_REQUIRED').length, AlertCircle],
        ['Overdue tasks', overdueCount, AlertCircle],
      ] as const)
    : ([
        ['Assigned projects', projects.total, FolderKanban],
        ['Project tasks', tasks.total, BarChart3],
        ['Active tasks', tasks.rows.filter(r => r.status === 'IN_PROGRESS' || r.status === 'ASSIGNED').length, Clock3],
        ['Completed tasks', tasks.rows.filter(r => r.status === 'APPROVED').length, CheckCircle2],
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
      <DashboardCharts tasks={tasks.rows} timeEntries={timeEntries.rows} />
      <div className="grid gap-6 xl:grid-cols-3">
        <section className="xl:col-span-2">
          <div className="mb-3 flex justify-between">
            <h2 className="font-bold">{isAdmin ? 'Recent tasks' : 'Project tasks'}</h2>
            <Link className="text-sm text-indigo-600 hover:underline" href={isAdmin ? '/admin/tasks' : '/developer/my-tasks'}>
              View all
            </Link>
          </div>
          <DataTable
            rows={tasks.rows.slice(0, 6)}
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
                allPendingReviews.length > 0 ? (
                  allPendingReviews.slice(0, 5).map(row => (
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
                {notifications.rows.length > 0 ? (
                  notifications.rows.slice(0, 4).map(item => (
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
