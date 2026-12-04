'use client'
import { useMemo } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { Entity } from '@/types/models'
import { buildDashboardChartData, type DashboardChartData } from '@/lib/dashboard-charts-data'

const colors = ['#4f46e5', '#818cf8', '#06b6d4', '#f59e0b', '#10b981', '#ef4444']

export function DashboardCharts({
  chartData,
  tasks = [],
  timeEntries = [],
}: {
  chartData?: DashboardChartData
  tasks?: Entity[]
  timeEntries?: Entity[]
}) {
  const computed = useMemo(
    () => chartData ?? buildDashboardChartData(tasks, timeEntries),
    [chartData, tasks, timeEntries],
  )
  const { statusData, projectData, hoursData } = computed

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
