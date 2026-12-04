import type { SupabaseClient } from '@supabase/supabase-js'
import {
  isFinalTaskStatus,
  type AssignableDeveloper,
  type AssignableProject,
  type DeveloperMembershipRow,
  type ProjectMemberRow,
} from './project-assignments'

type MemberQueryRow = {
  developer_id: string
  created_at: string | null
  profiles: { id?: string; full_name?: string; email?: string; job_title?: string | null; status?: string } | null
}

type AssignmentQueryRow = {
  developer_id?: string
  tasks: { project_id?: string; status?: string } | null
}

type MembershipQueryRow = {
  project_id: string
  created_at: string | null
  projects: { id?: string; name?: string; code?: string; status?: string } | null
}

export async function loadProjectMembersData(
  db: SupabaseClient,
  projectId: string,
  options: { includeDevelopers?: boolean; knownProjectStatus?: string } = {},
): Promise<{
  project_status: string
  members: ProjectMemberRow[]
  developers?: AssignableDeveloper[]
  error?: { code?: string; message?: string }
  notFound?: boolean
}> {
  const includeDevelopers = options.includeDevelopers ?? true
  const projectPromise = options.knownProjectStatus
    ? Promise.resolve({ data: { id: projectId, status: options.knownProjectStatus }, error: null })
    : db.from('projects').select('id,status').eq('id', projectId).maybeSingle()

  const [projectRes, membersRes, assignmentsRes, developersRes] = await Promise.all([
    projectPromise,
    db
      .from('project_members')
      .select('developer_id,created_at,profiles!project_members_developer_id_fkey(id,full_name,email,job_title,status)')
      .eq('project_id', projectId)
      .order('created_at', { ascending: true })
      .limit(500),
    db
      .from('task_assignments')
      .select('developer_id,tasks!inner(project_id,status)')
      .eq('tasks.project_id', projectId)
      .limit(5000),
    includeDevelopers
      ? db
          .from('profiles')
          .select('id,full_name,email,job_title')
          .eq('role', 'DEVELOPER')
          .eq('status', 'ACTIVE')
          .order('full_name', { ascending: true })
          .limit(500)
      : Promise.resolve({ data: null, error: null }),
  ])

  if (projectRes.error) {
    return { project_status: '', members: [], error: projectRes.error }
  }
  if (!projectRes.data) {
    return { project_status: '', members: [], notFound: true }
  }
  const failure = membersRes.error || assignmentsRes.error || developersRes.error
  if (failure) {
    return { project_status: String(projectRes.data.status || ''), members: [], error: failure }
  }

  const counts = new Map<string, { active: number; total: number }>()
  for (const row of (assignmentsRes.data || []) as unknown as AssignmentQueryRow[]) {
    if (!row.developer_id) continue
    const entry = counts.get(row.developer_id) || { active: 0, total: 0 }
    entry.total += 1
    if (!isFinalTaskStatus(row.tasks?.status)) entry.active += 1
    counts.set(row.developer_id, entry)
  }

  const members: ProjectMemberRow[] = ((membersRes.data || []) as unknown as MemberQueryRow[]).map(row => ({
    developer_id: row.developer_id,
    full_name: String(row.profiles?.full_name || row.profiles?.email || 'Developer'),
    email: String(row.profiles?.email || ''),
    job_title: row.profiles?.job_title ?? null,
    status: String(row.profiles?.status || 'ACTIVE'),
    added_at: row.created_at,
    active_task_count: counts.get(row.developer_id)?.active ?? 0,
    total_task_count: counts.get(row.developer_id)?.total ?? 0,
  }))

  const developers = includeDevelopers
    ? ((developersRes.data || []) as Array<Record<string, unknown>>).map(row => ({
        id: String(row.id),
        full_name: String(row.full_name || row.email || 'Developer'),
        email: String(row.email || ''),
        job_title: row.job_title ? String(row.job_title) : null,
      }))
    : undefined

  return {
    project_status: String(projectRes.data.status || ''),
    members,
    developers,
  }
}

export async function loadDeveloperProjectsData(
  db: SupabaseClient,
  developerId: string,
  options: { includeProjects?: boolean; knownDeveloperStatus?: string } = {},
): Promise<{
  developer_status: string
  memberships: DeveloperMembershipRow[]
  projects?: AssignableProject[]
  error?: { code?: string; message?: string }
  notFound?: boolean
}> {
  const includeProjects = options.includeProjects ?? true
  const devPromise = options.knownDeveloperStatus
    ? Promise.resolve({ data: { id: developerId, status: options.knownDeveloperStatus }, error: null })
    : db.from('profiles').select('id,status').eq('id', developerId).eq('role', 'DEVELOPER').maybeSingle()

  const [devRes, membershipsRes, assignmentsRes, projectsRes] = await Promise.all([
    devPromise,
    db
      .from('project_members')
      .select('project_id,created_at,projects(id,name,code,status)')
      .eq('developer_id', developerId)
      .order('created_at', { ascending: false })
      .limit(500),
    db
      .from('task_assignments')
      .select('task_id,tasks!inner(project_id,status)')
      .eq('developer_id', developerId)
      .limit(5000),
    includeProjects
      ? db.from('projects').select('id,name,code,status').order('name', { ascending: true }).limit(500)
      : Promise.resolve({ data: null, error: null }),
  ])

  if (devRes.error) {
    return { developer_status: '', memberships: [], error: devRes.error }
  }
  if (!devRes.data) {
    return { developer_status: '', memberships: [], notFound: true }
  }
  const failure = membershipsRes.error || assignmentsRes.error || projectsRes.error
  if (failure) {
    return { developer_status: String(devRes.data.status || ''), memberships: [], error: failure }
  }

  const counts = new Map<string, { active: number; total: number }>()
  for (const row of (assignmentsRes.data || []) as unknown as AssignmentQueryRow[]) {
    const projectId = row.tasks?.project_id
    if (!projectId) continue
    const entry = counts.get(projectId) || { active: 0, total: 0 }
    entry.total += 1
    if (!isFinalTaskStatus(row.tasks?.status)) entry.active += 1
    counts.set(projectId, entry)
  }

  const memberships: DeveloperMembershipRow[] = ((membershipsRes.data || []) as unknown as MembershipQueryRow[]).map(row => ({
    project_id: row.project_id,
    name: String(row.projects?.name || 'Project'),
    code: String(row.projects?.code || ''),
    status: String(row.projects?.status || ''),
    added_at: row.created_at,
    active_task_count: counts.get(row.project_id)?.active ?? 0,
    total_task_count: counts.get(row.project_id)?.total ?? 0,
  }))

  let projects: AssignableProject[] | undefined
  if (includeProjects) {
    const memberIds = new Set(memberships.map(m => m.project_id))
    projects = ((projectsRes.data || []) as Array<Record<string, unknown>>)
      .filter(row => String(row.status) !== 'CANCELLED' || memberIds.has(String(row.id)))
      .map(row => ({
        id: String(row.id),
        name: String(row.name || 'Project'),
        code: String(row.code || ''),
        status: String(row.status || ''),
      }))
  }

  return {
    developer_status: String(devRes.data.status || ''),
    memberships,
    projects,
  }
}
