import { titleCase } from '@/config/pages'

export type ChartTaskInput = {
  status?: unknown
  project_name?: unknown
  [key: string]: unknown
}

export type ChartTimeEntryInput = {
  work_date?: unknown
  duration_minutes?: unknown
  [key: string]: unknown
}

export interface DashboardChartData {
  statusData: Array<{ name: string; value: number }>
  projectData: Array<{ name: string; fullName: string; tasks: number }>
  hoursData: Array<{ name: string; hours: number }>
}

export function buildDashboardChartData(
  tasks: ChartTaskInput[],
  timeEntries: ChartTimeEntryInput[],
): DashboardChartData {
  const statusCounts = new Map<string, number>()
  const projectCounts = new Map<string, number>()
  for (const task of tasks) {
    const statusKey = String(task.status || 'Unknown')
    statusCounts.set(statusKey, (statusCounts.get(statusKey) || 0) + 1)

    const projectLabel = String(task.project_name || 'Unassigned')
    projectCounts.set(projectLabel, (projectCounts.get(projectLabel) || 0) + 1)
  }

  const statusData = [...statusCounts.entries()].map(([status, value]) => ({
    name: titleCase(status),
    value,
  }))

  const projectData = [...projectCounts.entries()].map(([fullName, count]) => ({
    name: fullName.length > 15 ? `${fullName.slice(0, 15)}…` : fullName,
    fullName,
    tasks: count,
  }))

  const hoursByMonth = new Map<string, number>()
  for (const entry of timeEntries) {
    const month = String(entry.work_date || '').slice(0, 7)
    if (month) {
      hoursByMonth.set(month, (hoursByMonth.get(month) || 0) + Number(entry.duration_minutes || 0) / 60)
    }
  }
  const hoursData = [...hoursByMonth]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-6)
    .map(([name, hours]) => ({ name, hours: Math.round(hours * 10) / 10 }))

  return { statusData, projectData, hoursData }
}
