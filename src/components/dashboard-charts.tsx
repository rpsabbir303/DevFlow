'use client'
import { useMemo } from 'react'
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { Entity } from '@/types/models'
import { buildDashboardChartData, type DashboardChartData } from '@/lib/dashboard-charts-data'
import { useTheme } from '@/components/theme-provider'

function readCssVar(name: string, fallback: string) {
  if (typeof window === 'undefined') return fallback
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

function chartTokens(resolved: 'light' | 'dark') {
  // `resolved` is a dependency so tokens refresh when the theme class changes.
  void resolved
  return {
    colors: [
      readCssVar('--chart-1', '#4f46e5'),
      readCssVar('--chart-2', '#818cf8'),
      readCssVar('--chart-3', '#06b6d4'),
      readCssVar('--chart-4', '#f59e0b'),
      readCssVar('--chart-5', '#10b981'),
      readCssVar('--chart-6', '#ef4444'),
    ],
    grid: readCssVar('--chart-grid', '#e5e9f1'),
    axis: readCssVar('--chart-axis', '#59657d'),
    tooltipBg: readCssVar('--popover', '#ffffff'),
    tooltipBorder: readCssVar('--border', '#e5e9f1'),
    tooltipText: readCssVar('--popover-foreground', '#19243b'),
  }
}

export function DashboardCharts({
  chartData,
  tasks = [],
  timeEntries = [],
}: {
  chartData?: DashboardChartData
  tasks?: Entity[]
  timeEntries?: Entity[]
}) {
  const { resolved } = useTheme()
  const theme = useMemo(() => chartTokens(resolved), [resolved])
  const computed = useMemo(
    () => chartData ?? buildDashboardChartData(tasks, timeEntries),
    [chartData, tasks, timeEntries],
  )
  const { statusData, projectData, hoursData } = computed
  const tooltipStyle = {
    backgroundColor: theme.tooltipBg,
    border: `1px solid ${theme.tooltipBorder}`,
    borderRadius: 10,
    color: theme.tooltipText,
  }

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
                    <Cell key={i} fill={theme.colors[i % theme.colors.length]} />
                  ))}
                </Pie>
                <Tooltip contentStyle={tooltipStyle} />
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
                <CartesianGrid strokeDasharray="3 3" stroke={theme.grid} />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: theme.axis }} stroke={theme.grid} />
                <YAxis allowDecimals={false} tick={{ fill: theme.axis }} stroke={theme.grid} />
                <Tooltip contentStyle={tooltipStyle} />
                <Bar dataKey="tasks" fill={theme.colors[0]} radius={[4, 4, 0, 0]} />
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
                <CartesianGrid strokeDasharray="3 3" stroke={theme.grid} />
                <XAxis dataKey="name" tick={{ fontSize: 11, fill: theme.axis }} stroke={theme.grid} />
                <YAxis tick={{ fill: theme.axis }} stroke={theme.grid} />
                <Tooltip contentStyle={tooltipStyle} />
                <Bar dataKey="hours" fill={theme.colors[2]} radius={[4, 4, 0, 0]} />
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
