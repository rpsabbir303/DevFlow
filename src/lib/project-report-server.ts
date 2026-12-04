import type { SupabaseClient } from '@supabase/supabase-js'

export interface ProjectReportWorkRow {
  id: string
  source: 'submission' | 'completed_work'
  title: string
  description: string
  developer: string
  work_date: string
  hours: number
  status: string
}

export interface ProjectReportData {
  project: {
    id: string
    name: string
    code: string
    type: string
    status: string
    priority: string
    start_date: string | null
    due_date: string | null
    client_name: string
  }
  period: string
  summary: {
    total_tasks: number
    approved_tasks: number
    in_progress_tasks: number
    revision_tasks: number
    completion_pct: number
    estimated_hours: number
    logged_hours: number
    approved_work_items: number
    pending_work_items: number
    approved_hours: number
  }
  developer_breakdown: Array<{
    developer: string
    approved_items: number
    approved_hours: number
    total_items: number
  }>
  work_items: ProjectReportWorkRow[]
}

export interface CompanyReportSettings {
  name?: string | null
  email?: string | null
  phone?: string | null
  address?: string | null
  website?: string | null
  logo_path?: string | null
  report_title?: string | null
  report_footer?: string | null
  signature?: string | null
}

export async function buildProjectReportPayload(
  db: SupabaseClient,
  projectId: string,
  periodParam = '',
  options: { includeCompany?: boolean } = {},
): Promise<{
  data?: ProjectReportData
  company?: CompanyReportSettings | null
  error?: { code?: string; message?: string }
  notFound?: boolean
}> {
  const [projectRes, tasksRes, completedRes, companyRes] = await Promise.all([
    db
      .from('projects')
      .select('id,name,code,type,status,priority,start_date,due_date,clients(name,company_name)')
      .eq('id', projectId)
      .maybeSingle(),
    db
      .from('tasks')
      .select('id,title,status,priority,deadline,estimated_hours')
      .eq('project_id', projectId)
      .limit(500),
    db
      .from('completed_work')
      .select('id,title,description,work_date,hours,status,profiles!completed_work_developer_id_fkey(full_name)')
      .eq('project_id', projectId)
      .order('work_date', { ascending: false })
      .limit(500),
    options.includeCompany
      ? db
          .from('company_settings')
          .select('name,email,phone,address,website,logo_path,report_title,report_footer,signature')
          .limit(1)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ])

  const firstErr = projectRes.error || tasksRes.error || completedRes.error || companyRes.error
  if (firstErr) {
    return { error: firstErr }
  }
  if (!projectRes.data) {
    return { notFound: true }
  }

  const taskIds = (tasksRes.data || []).map(t => String(t.id))
  const [submissionsRes, timeRes] =
    taskIds.length > 0
      ? await Promise.all([
          db
            .from('submissions')
            .select('id,task_id,title,description,work_date,hours,status,profiles!submissions_developer_id_fkey(full_name)')
            .in('task_id', taskIds)
            .order('work_date', { ascending: false })
            .limit(500),
          db
            .from('time_entries')
            .select('id,task_id,work_date,duration_minutes,source,developer_id')
            .in('task_id', taskIds)
            .limit(1000),
        ])
      : [
          { data: [], error: null },
          { data: [], error: null },
        ]

  const secondErr = submissionsRes.error || timeRes.error
  if (secondErr) {
    return { error: secondErr }
  }

  const inPeriod = (dateStr: unknown) => !periodParam || String(dateStr || '').startsWith(periodParam)

  const workItems: ProjectReportWorkRow[] = [
    ...(submissionsRes.data || [])
      .filter(s => inPeriod(s.work_date))
      .map(s => {
        const rec = s as Record<string, unknown>
        const dev = rec.profiles as { full_name?: string } | null
        return {
          id: String(rec.id),
          source: 'submission' as const,
          title: String(rec.title || ''),
          description: String(rec.description || ''),
          developer: dev?.full_name || 'Developer',
          work_date: String(rec.work_date || ''),
          hours: Number(rec.hours || 0),
          status: String(rec.status || ''),
        }
      }),
    ...(completedRes.data || [])
      .filter(w => inPeriod(w.work_date))
      .map(w => {
        const rec = w as Record<string, unknown>
        const dev = rec.profiles as { full_name?: string } | null
        return {
          id: String(rec.id),
          source: 'completed_work' as const,
          title: String(rec.title || ''),
          description: String(rec.description || ''),
          developer: dev?.full_name || 'Developer',
          work_date: String(rec.work_date || ''),
          hours: Number(rec.hours || 0),
          status: String(rec.status || ''),
        }
      }),
  ].sort((a, b) => b.work_date.localeCompare(a.work_date))

  const filteredTime = (timeRes.data || []).filter(t => inPeriod(t.work_date))
  const loggedHours = filteredTime.reduce((sum, t) => sum + Number(t.duration_minutes || 0) / 60, 0)

  const tasks = tasksRes.data || []
  const activeTasks = tasks.filter(t => t.status !== 'CANCELLED')
  const approvedTasks = activeTasks.filter(t => t.status === 'APPROVED')
  const inProgressTasks = activeTasks.filter(t => t.status === 'IN_PROGRESS')
  const revisionTasks = activeTasks.filter(t => t.status === 'REVISION_REQUIRED')
  const estimatedHours = activeTasks.reduce((sum, t) => sum + Number(t.estimated_hours || 0), 0)
  const completionPct = activeTasks.length ? Math.round((approvedTasks.length / activeTasks.length) * 100) : 0

  const approvedWork = workItems.filter(w => w.status === 'APPROVED')
  const pendingWork = workItems.filter(w => w.status === 'PENDING_VERIFICATION')
  const approvedHours = approvedWork.reduce((sum, w) => sum + w.hours, 0)

  const devMap = new Map<string, { developer: string; approved_items: number; approved_hours: number; total_items: number }>()
  for (const w of workItems) {
    const prev = devMap.get(w.developer) || {
      developer: w.developer,
      approved_items: 0,
      approved_hours: 0,
      total_items: 0,
    }
    prev.total_items += 1
    if (w.status === 'APPROVED') {
      prev.approved_items += 1
      prev.approved_hours += w.hours
    }
    devMap.set(w.developer, prev)
  }

  const clientRec = projectRes.data.clients as { name?: string; company_name?: string } | null
  const data: ProjectReportData = {
    project: {
      id: String(projectRes.data.id),
      name: String(projectRes.data.name),
      code: String(projectRes.data.code),
      type: String(projectRes.data.type || ''),
      status: String(projectRes.data.status || ''),
      priority: String(projectRes.data.priority || ''),
      start_date: projectRes.data.start_date,
      due_date: projectRes.data.due_date,
      client_name: clientRec?.company_name || clientRec?.name || '',
    },
    period: periodParam || 'All time',
    summary: {
      total_tasks: activeTasks.length,
      approved_tasks: approvedTasks.length,
      in_progress_tasks: inProgressTasks.length,
      revision_tasks: revisionTasks.length,
      completion_pct: completionPct,
      estimated_hours: Number(estimatedHours.toFixed(2)),
      logged_hours: Number(loggedHours.toFixed(2)),
      approved_work_items: approvedWork.length,
      pending_work_items: pendingWork.length,
      approved_hours: Number(approvedHours.toFixed(2)),
    },
    developer_breakdown: [...devMap.values()].sort((a, b) => b.approved_hours - a.approved_hours),
    work_items: workItems,
  }

  return { data, company: companyRes.data as CompanyReportSettings | null }
}
