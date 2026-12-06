import Link from 'next/link'
import { AlertCircle, CheckCircle2, Clock3, Layers, TrendingUp } from 'lucide-react'
import { list, flatten } from '@/lib/repository'
import { isDemoMode } from '@/lib/config'
import { dhakaToday, formatDisplayDate } from '@/lib/dates'
import { titleCase } from '@/config/pages'
import { buildDashboardChartData } from '@/lib/dashboard-charts-data'
import { supabaseServer } from '@/lib/supabase/server'
import type { Entity } from '@/types/models'
import { LazyDashboardCharts } from './dynamic-modules'
import { PageHeading } from './page-heading'

export async function AdminAnalytics({ title, description }: { title: string; description: string }) {
  const today = dhakaToday()
  const db = isDemoMode() ? null : await supabaseServer()

  let taskRows: Entity[] = []
  let subRows: Array<{ developer_id: string; hours: number; status: string }> = []
  let workRows: Array<{ developer_id: string; hours: number; status: string }> = []
  let timeRows: Array<{ developer_id?: unknown; work_date?: unknown; duration_minutes?: unknown; [key: string]: unknown }> = []
  let projectRows: Entity[] = []
  let devRows: Entity[] = []
  const errMsgs: Array<string | undefined> = []

  if (db) {
    const [tasksRes, subsRes, workRes, timeRes, projectsRes, devsRes] = await Promise.all([
      db
        .from('tasks')
        .select('id,title,status,deadline,project_id,projects(name),task_assignments(developer_id)')
        .limit(500),
      db.from('submissions').select('developer_id,hours,status').limit(500),
      db.from('completed_work').select('developer_id,hours,status').limit(500),
      db.from('time_entries').select('developer_id,work_date,duration_minutes').limit(500),
      db.from('projects').select('id,name,status,clients(name)').limit(500),
      db.from('profiles').select('id,full_name,email,status').eq('role', 'DEVELOPER').limit(500),
    ])
    if (tasksRes.error) errMsgs.push(`Tasks: ${tasksRes.error.message}`)
    if (subsRes.error) errMsgs.push(`Submissions: ${subsRes.error.message}`)
    if (workRes.error) errMsgs.push(`Completed work: ${workRes.error.message}`)
    if (timeRes.error) errMsgs.push(`Time entries: ${timeRes.error.message}`)
    if (projectsRes.error) errMsgs.push(`Projects: ${projectsRes.error.message}`)
    if (devsRes.error) errMsgs.push(`Developers: ${devsRes.error.message}`)

    taskRows = (tasksRes.data || []).map(raw => flatten('tasks', raw as unknown as Record<string, unknown>))
    subRows = (subsRes.data || []) as Array<{ developer_id: string; hours: number; status: string }>
    workRows = (workRes.data || []) as Array<{ developer_id: string; hours: number; status: string }>
    timeRows = (timeRes.data || []) as Array<{ developer_id?: unknown; work_date?: unknown; duration_minutes?: unknown; [key: string]: unknown }>
    projectRows = (projectsRes.data || []).map(raw => flatten('projects', raw as unknown as Record<string, unknown>))
    devRows = (devsRes.data || []) as Entity[]
  } else {
    const [tasks, submissions, completedWork, timeEntries, projects, developers] = await Promise.all([
      list('tasks', { limit: 500 }),
      list('submissions', { limit: 500 }),
      list('completed_work', { limit: 500 }),
      list('time_entries', { limit: 500 }),
      list('projects', { limit: 500 }),
      list('profiles', { limit: 500, eq: { role: 'DEVELOPER' } }),
    ])
    errMsgs.push(
      tasks.error && `Tasks: ${tasks.error}`,
      submissions.error && `Submissions: ${submissions.error}`,
      completedWork.error && `Completed work: ${completedWork.error}`,
      timeEntries.error && `Time entries: ${timeEntries.error}`,
      projects.error && `Projects: ${projects.error}`,
      developers.error && `Developers: ${developers.error}`,
    )
    taskRows = tasks.rows
    subRows = submissions.rows.map(r => ({ developer_id: String(r.developer_id || ''), hours: Number(r.hours || 0), status: String(r.status || '') }))
    workRows = completedWork.rows.map(r => ({ developer_id: String(r.developer_id || ''), hours: Number(r.hours || 0), status: String(r.status || '') }))
    timeRows = timeEntries.rows
    projectRows = projects.rows
    devRows = developers.rows
  }

  const queryErrors = Array.from(new Set(errMsgs.filter((item): item is string => Boolean(item))))

  const nonCancelledTasks = taskRows.filter(t => t.status !== 'CANCELLED')
  const approvedTasks = nonCancelledTasks.filter(t => t.status === 'APPROVED')
  const completionRate = nonCancelledTasks.length
    ? Math.round((approvedTasks.length / nonCancelledTasks.length) * 100)
    : 0

  const allWork = [...subRows, ...workRows]
  const approvedWork = allWork.filter(w => w.status === 'APPROVED')
  const pendingWork = allWork.filter(w => w.status === 'PENDING_VERIFICATION')
  const approvedHours = approvedWork.reduce((sum, w) => sum + Number(w.hours || 0), 0)
  const loggedHours = timeRows.reduce((sum, e) => sum + Number(e.duration_minutes || 0) / 60, 0)

  const overdueTasks = nonCancelledTasks.filter(
    t => t.deadline && String(t.deadline) < today && t.status !== 'APPROVED',
  )

  const projectTaskStats = new Map<string, { total: number; done: number }>()
  const devTaskStats = new Map<string, { assigned: number; active: number }>()
  for (const t of taskRows) {
    if (t.status !== 'CANCELLED' && t.project_id) {
      const pid = String(t.project_id)
      const prev = projectTaskStats.get(pid) || { total: 0, done: 0 }
      prev.total += 1
      if (t.status === 'APPROVED') prev.done += 1
      projectTaskStats.set(pid, prev)
    }
    if (Array.isArray(t.assigned_developer_ids)) {
      const isActive = t.status !== 'APPROVED' && t.status !== 'CANCELLED'
      for (const devId of t.assigned_developer_ids) {
        const key = String(devId)
        const prev = devTaskStats.get(key) || { assigned: 0, active: 0 }
        prev.assigned += 1
        if (isActive) prev.active += 1
        devTaskStats.set(key, prev)
      }
    }
  }

  const devTimeHours = new Map<string, number>()
  for (const e of timeRows) {
    const devId = String(e.developer_id || '')
    if (devId) devTimeHours.set(devId, (devTimeHours.get(devId) || 0) + Number(e.duration_minutes || 0) / 60)
  }

  const devApprovedStats = new Map<string, { count: number; hours: number }>()
  for (const w of approvedWork) {
    const devId = String(w.developer_id || '')
    if (!devId) continue
    const prev = devApprovedStats.get(devId) || { count: 0, hours: 0 }
    prev.count += 1
    prev.hours += Number(w.hours || 0)
    devApprovedStats.set(devId, prev)
  }

  const projectProgress = projectRows.map(project => {
    const stats = projectTaskStats.get(project.id) || { total: 0, done: 0 }
    const progress = stats.total ? Math.round((stats.done / stats.total) * 100) : 0
    return {
      id: project.id,
      name: String(project.name || ''),
      client: String(project.client_name || '—'),
      status: String(project.status || ''),
      total: stats.total,
      done: stats.done,
      progress,
    }
  })

  const developerWorkload = devRows.map(dev => {
    const tStats = devTaskStats.get(dev.id) || { assigned: 0, active: 0 }
    const wStats = devApprovedStats.get(dev.id) || { count: 0, hours: 0 }
    return {
      id: dev.id,
      name: String(dev.full_name || dev.email || 'Developer'),
      status: String(dev.status || 'ACTIVE'),
      assignedCount: tStats.assigned,
      activeCount: tStats.active,
      loggedHours: devTimeHours.get(dev.id) || 0,
      approvedItems: wStats.count,
      verifiedHours: wStats.hours,
    }
  })

  const chartData = buildDashboardChartData(taskRows, timeRows)

  const stats = [
    ['Task completion rate', `${completionRate}%`, `${approvedTasks.length} of ${nonCancelledTasks.length} tasks`, TrendingUp],
    ['Approved work items', approvedWork.length, `${approvedHours.toFixed(1)} verified hours`, CheckCircle2],
    ['Pending reviews', pendingWork.length, `${subRows.filter(s => s.status === 'PENDING_VERIFICATION').length} task · ${workRows.filter(c => c.status === 'PENDING_VERIFICATION').length} direct`, Clock3],
    ['Tracked time', `${loggedHours.toFixed(1)} h`, `${timeRows.length} time entries`, Layers],
    ['Overdue tasks', overdueTasks.length, 'Past deadline and incomplete', AlertCircle],
  ] as const

  return (
    <>
      <PageHeading title={title} description={description} />
      {queryErrors.length > 0 && (
        <div role="alert" className="mb-5 space-y-1 rounded-lg bg-warning p-4 text-sm text-warning-foreground">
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
              <Icon size={18} className="text-primary" />
            </div>
            <div className="mt-3 text-2xl font-bold">{value}</div>
            <p className="muted mt-1 text-xs">{sub}</p>
          </div>
        ))}
      </div>

      <LazyDashboardCharts chartData={chartData} />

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
                    <Link href={`/admin/projects/${project.id}`} className="font-semibold hover:text-primary">
                      {project.name}
                    </Link>
                    <span className="muted text-xs">
                      {project.client} · {project.done}/{project.total} ({project.progress}%)
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary transition-all"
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
                        <Link href={`/admin/developers/${dev.id}`} className="font-semibold text-primary hover:underline">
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
            <div className="rounded-xl border border-border p-4">
              <dt className="muted text-xs">Assigned task submissions</dt>
              <dd className="mt-1 text-xl font-bold">{subRows.length}</dd>
              <dd className="muted text-xs">
                {subRows.filter(s => s.status === 'APPROVED').length} approved
              </dd>
            </div>
            <div className="rounded-xl border border-border p-4">
              <dt className="muted text-xs">Self-reported completed work</dt>
              <dd className="mt-1 text-xl font-bold">{workRows.length}</dd>
              <dd className="muted text-xs">
                {workRows.filter(c => c.status === 'APPROVED').length} approved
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
                  className="flex items-center justify-between rounded-xl border border-border p-3 hover:border-primary/40"
                >
                  <div>
                    <p className="text-sm font-semibold">{String(task.title || '')}</p>
                    <p className="muted text-xs">
                      {String(task.project_name || 'Project')} · {titleCase(String(task.status || ''))}
                    </p>
                  </div>
                  <span className="badge !bg-destructive !text-destructive-foreground">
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
