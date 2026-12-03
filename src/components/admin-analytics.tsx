import Link from 'next/link'
import { AlertCircle, CheckCircle2, Clock3, Layers, TrendingUp } from 'lucide-react'
import { list } from '@/lib/repository'
import { dhakaToday, formatDisplayDate } from '@/lib/dates'
import { titleCase } from '@/config/pages'
import { PageHeading } from './page-heading'
import { DashboardCharts } from './dashboard-charts'

export async function AdminAnalytics({ title, description }: { title: string; description: string }) {
  const today = dhakaToday()
  const [tasks, submissions, completedWork, timeEntries, projects, developers] = await Promise.all([
    list('tasks', { limit: 500 }),
    list('submissions', { limit: 500 }),
    list('completed_work', { limit: 500 }),
    list('time_entries', { limit: 500 }),
    list('projects', { limit: 500 }),
    list('profiles', { limit: 500, eq: { role: 'DEVELOPER' } }),
  ])

  const queryErrors = Array.from(
    new Set(
      [
        tasks.error && `Tasks: ${tasks.error}`,
        submissions.error && `Submissions: ${submissions.error}`,
        completedWork.error && `Completed work: ${completedWork.error}`,
        timeEntries.error && `Time entries: ${timeEntries.error}`,
        projects.error && `Projects: ${projects.error}`,
        developers.error && `Developers: ${developers.error}`,
      ].filter((item): item is string => Boolean(item)),
    ),
  )

  const nonCancelledTasks = tasks.rows.filter(t => t.status !== 'CANCELLED')
  const approvedTasks = nonCancelledTasks.filter(t => t.status === 'APPROVED')
  const completionRate = nonCancelledTasks.length
    ? Math.round((approvedTasks.length / nonCancelledTasks.length) * 100)
    : 0

  const allWork = [...submissions.rows, ...completedWork.rows]
  const approvedWork = allWork.filter(w => w.status === 'APPROVED')
  const pendingWork = allWork.filter(w => w.status === 'PENDING_VERIFICATION')
  const approvedHours = approvedWork.reduce((sum, w) => sum + Number(w.hours || 0), 0)
  const loggedHours = timeEntries.rows.reduce((sum, e) => sum + Number(e.duration_minutes || 0) / 60, 0)

  const overdueTasks = nonCancelledTasks.filter(
    t => t.deadline && String(t.deadline) < today && t.status !== 'APPROVED',
  )

  const projectProgress = projects.rows.map(project => {
    const projectTasks = tasks.rows.filter(t => t.project_id === project.id && t.status !== 'CANCELLED')
    const done = projectTasks.filter(t => t.status === 'APPROVED').length
    const progress = projectTasks.length ? Math.round((done / projectTasks.length) * 100) : 0
    return {
      id: project.id,
      name: String(project.name || ''),
      client: String(project.client_name || '—'),
      status: String(project.status || ''),
      total: projectTasks.length,
      done,
      progress,
    }
  })

  const developerWorkload = developers.rows.map(dev => {
    const assignedTasks = tasks.rows.filter(
      t => Array.isArray(t.assigned_developer_ids) && t.assigned_developer_ids.includes(dev.id),
    )
    const activeTasks = assignedTasks.filter(t => t.status !== 'APPROVED' && t.status !== 'CANCELLED')
    const devHours = timeEntries.rows
      .filter(e => e.developer_id === dev.id)
      .reduce((sum, e) => sum + Number(e.duration_minutes || 0) / 60, 0)
    const devApprovedWork = approvedWork.filter(w => w.developer_id === dev.id)
    const devVerifiedHours = devApprovedWork.reduce((sum, w) => sum + Number(w.hours || 0), 0)
    return {
      id: dev.id,
      name: String(dev.full_name || dev.email || 'Developer'),
      status: String(dev.status || 'ACTIVE'),
      assignedCount: assignedTasks.length,
      activeCount: activeTasks.length,
      loggedHours: devHours,
      approvedItems: devApprovedWork.length,
      verifiedHours: devVerifiedHours,
    }
  })

  const stats = [
    ['Task completion rate', `${completionRate}%`, `${approvedTasks.length} of ${nonCancelledTasks.length} tasks`, TrendingUp],
    ['Approved work items', approvedWork.length, `${approvedHours.toFixed(1)} verified hours`, CheckCircle2],
    ['Pending reviews', pendingWork.length, `${submissions.rows.filter(s => s.status === 'PENDING_VERIFICATION').length} task · ${completedWork.rows.filter(c => c.status === 'PENDING_VERIFICATION').length} direct`, Clock3],
    ['Tracked time', `${loggedHours.toFixed(1)} h`, `${timeEntries.rows.length} time entries`, Layers],
    ['Overdue tasks', overdueTasks.length, 'Past deadline and incomplete', AlertCircle],
  ] as const

  return (
    <>
      <PageHeading title={title} description={description} />
      {queryErrors.length > 0 && (
        <div role="alert" className="mb-5 space-y-1 rounded-lg bg-amber-50 p-4 text-sm text-amber-800">
          {queryErrors.map(message => (
            <p key={message}>{message}</p>
          ))}
        </div>
      )}

      <div className="mb-7 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {stats.map(([label, value, sub, Icon]) => (
          <div key={label} className="card p-5">
            <div className="flex items-center justify-between">
              <span className="muted text-sm">{label}</span>
              <Icon size={18} className="text-indigo-500" />
            </div>
            <div className="mt-3 text-2xl font-bold">{value}</div>
            <p className="muted mt-1 text-xs">{sub}</p>
          </div>
        ))}
      </div>

      <DashboardCharts tasks={tasks.rows} timeEntries={timeEntries.rows} />

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="card p-6">
          <h2 className="font-bold">Project progress</h2>
          <p className="muted mt-1 text-xs">Approved tasks relative to total active tasks per project.</p>
          <div className="mt-4 space-y-4">
            {projectProgress.length === 0 ? (
              <p className="muted text-sm">No projects yet.</p>
            ) : (
              projectProgress.map(project => (
                <div key={project.id} className="space-y-1.5">
                  <div className="flex items-center justify-between text-sm">
                    <Link href={`/admin/projects/${project.id}`} className="font-semibold hover:text-indigo-600">
                      {project.name}
                    </Link>
                    <span className="muted text-xs">
                      {project.client} · {project.done}/{project.total} ({project.progress}%)
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="h-full rounded-full bg-indigo-600 transition-all"
                      style={{ width: `${project.progress}%` }}
                    />
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="card p-6">
          <h2 className="font-bold">Developer workload & verified output</h2>
          <div className="table-wrap mt-4">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Developer</th>
                  <th>Active tasks</th>
                  <th>Logged time</th>
                  <th>Approved work</th>
                </tr>
              </thead>
              <tbody>
                {developerWorkload.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="muted text-center">
                      No developers yet.
                    </td>
                  </tr>
                ) : (
                  developerWorkload.map(dev => (
                    <tr key={dev.id}>
                      <td>
                        <Link href={`/admin/developers/${dev.id}`} className="font-semibold text-indigo-600 hover:underline">
                          {dev.name}
                        </Link>
                      </td>
                      <td>{dev.activeCount} / {dev.assignedCount}</td>
                      <td>{dev.loggedHours.toFixed(1)} h</td>
                      <td>{dev.approvedItems} ({dev.verifiedHours.toFixed(1)} h)</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card p-6">
          <h2 className="font-bold">Work distribution</h2>
          <dl className="mt-4 grid gap-4 sm:grid-cols-2 text-sm">
            <div className="rounded-xl border border-slate-200 p-4">
              <dt className="muted text-xs">Assigned task submissions</dt>
              <dd className="mt-1 text-xl font-bold">{submissions.rows.length}</dd>
              <dd className="muted text-xs">
                {submissions.rows.filter(s => s.status === 'APPROVED').length} approved
              </dd>
            </div>
            <div className="rounded-xl border border-slate-200 p-4">
              <dt className="muted text-xs">Self-reported completed work</dt>
              <dd className="mt-1 text-xl font-bold">{completedWork.rows.length}</dd>
              <dd className="muted text-xs">
                {completedWork.rows.filter(c => c.status === 'APPROVED').length} approved
              </dd>
            </div>
          </dl>
        </section>

        <section className="card p-6">
          <h2 className="font-bold">Overdue tasks ({overdueTasks.length})</h2>
          <div className="mt-4 space-y-3">
            {overdueTasks.length === 0 ? (
              <p className="muted text-sm">No overdue tasks.</p>
            ) : (
              overdueTasks.slice(0, 8).map(task => (
                <Link
                  key={task.id}
                  href={`/admin/tasks/${task.id}`}
                  className="flex items-center justify-between rounded-xl border border-slate-200 p-3 hover:border-indigo-300"
                >
                  <div>
                    <p className="text-sm font-semibold">{String(task.title || '')}</p>
                    <p className="muted text-xs">
                      {String(task.project_name || 'Project')} · {titleCase(String(task.status || ''))}
                    </p>
                  </div>
                  <span className="badge !bg-rose-50 !text-rose-700">
                    Due {formatDisplayDate(task.deadline) || String(task.deadline)}
                  </span>
                </Link>
              ))
            )}
          </div>
        </section>
      </div>
    </>
  )
}
