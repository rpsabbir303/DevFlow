'use client'
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { Entity } from '@/types/models'
import { titleCase } from '@/config/pages'

const colors = ['#4f46e5', '#818cf8', '#06b6d4', '#f59e0b', '#10b981', '#ef4444']

export function DashboardCharts({ tasks, timeEntries }: { tasks: Entity[]; timeEntries: Entity[] }) {
  const statusData = Array.from(new Set(tasks.map(task => String(task.status || 'Unknown')))).map(status => ({
    name: titleCase(status),
    value: tasks.filter(task => String(task.status || 'Unknown') === status).length,
  }))

  const projectCounts = new Map<string, number>()
  for (const task of tasks) {
    const label = String(task.project_name || 'Unassigned')
    projectCounts.set(label, (projectCounts.get(label) || 0) + 1)
  }
  const projectData = [...projectCounts.entries()].map(([fullName, count]) => ({
    name: fullName.length > 15 ? `${fullName.slice(0, 15)}…` : fullName,
    fullName,
    tasks: count,
  }))

  const hoursByMonth = new Map<string, number>()
  for (const entry of timeEntries) {
    const month = String(entry.work_date || '').slice(0, 7)
    if (month) hoursByMonth.set(month, (hoursByMonth.get(month) || 0) + Number(entry.duration_minutes || 0) / 60)
  }
  const hoursData = [...hoursByMonth]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-6)
    .map(([name, hours]) => ({ name, hours: Math.round(hours * 10) / 10 }))

  return (
    <div className="mb-7 grid gap-5 xl:grid-cols-3">
      <section className="card p-5">
        <h2 className="font-bold">Task status distribution</h2>
        <div className="h-64 min-w-0">
          {statusData.length ? (
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={statusData} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={78} innerRadius={47}>
                  {statusData.map((_, i) => (
                    <Cell key={i} fill={colors[i % colors.length]} />
                  ))}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          ) : (
            <p className="muted pt-20 text-center text-sm">No task data</p>
          )}
        </div>
      </section>
      <section className="card p-5">
        <h2 className="font-bold">Project workload</h2>
        <div className="h-64 min-w-0">
          {projectData.length ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={projectData} margin={{ top: 20, right: 10, bottom: 20, left: -25 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e5e9f1" />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Bar dataKey="tasks" fill="#4f46e5" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <p className="muted pt-20 text-center text-sm">No project data</p>
          )}
        </div>
      </section>
      <section className="card p-5">
        <h2 className="font-bold">Monthly work hours</h2>
        <div className="h-64 min-w-0">
          {hoursData.length ? (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={hoursData} margin={{ top: 20, right: 10, bottom: 20, left: -25 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e5e9f1" />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis />
                <Tooltip />
                <Bar dataKey="hours" fill="#06b6d4" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          ) : (
            <p className="muted pt-20 text-center text-sm">No time entries yet</p>
          )}
        </div>
      </section>
    </div>
  )
}
