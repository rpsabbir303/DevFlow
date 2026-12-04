import { NextResponse } from 'next/server'
import { currentUser } from '@/lib/auth'
import { list } from '@/lib/repository'
import { supabaseServer } from '@/lib/supabase/server'

type MemberProfile = { id?: string; full_name?: string; email?: string; role?: string; status?: string; job_title?: string | null }

export async function GET(request: Request) {
  const user = await currentUser()
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 })

  // Task assignee choices are an Admin-only workflow: they are always project-scoped
  // (only developers who are already members of a project can be assigned to its tasks).
  const db = await supabaseServer()

  const kind = new URL(request.url).searchParams.get('kind')
  const taskForm = kind === 'tasks'
  const needsClients = !kind || kind === 'projects' || kind === 'completed_work' || kind === 'reports'
  const needsProjects = !kind || taskForm || kind === 'completed_work'
  const needsTasks = !kind || kind === 'submissions' || kind === 'time_entries'

  const [clients, projects, tasks, memberRows] = await Promise.all([
    needsClients
      ? list('clients', { limit: 500, select: 'id,name,status', order: 'name', ascending: true, includeCount: false })
      : Promise.resolve({ rows: [], total: 0, error: undefined }),
    needsProjects && taskForm && db
      ? db.from('projects').select('id,name,client_id,status').order('name').limit(500)
          .then(({ data, error }) => ({ rows: data || [], total: data?.length || 0, error: error?.message }))
      : needsProjects
        ? list('projects', { limit: 500, select: 'id,name,client_id,status', order: 'name', ascending: true, includeCount: false })
        : Promise.resolve({ rows: [], total: 0, error: undefined }),
    needsTasks && kind && db
      ? db.from('tasks').select('id,title,project_id,status').order('title').limit(500)
          .then(({ data, error }) => ({ rows: data || [], total: data?.length || 0, error: error?.message }))
      : needsTasks
        ? list('tasks', { limit: 500, select: 'id,title,project_id,status', order: 'title', ascending: true, includeCount: false })
        : Promise.resolve({ rows: [], total: 0, error: undefined }),
    db && user.role === 'ADMIN' && (taskForm || !kind)
      ? db
          .from('project_members')
          .select('project_id,developer_id,profiles!project_members_developer_id_fkey(id,full_name,email,job_title,role,status)')
          .limit(2000)
      : Promise.resolve({ data: [], error: null }),
  ])

  const errors = Array.from(
    new Set(
      [
        clients.error && `Clients: ${clients.error}`,
        projects.error && `Projects: ${projects.error}`,
        tasks.error && `Tasks: ${tasks.error}`,
        memberRows.error && `Project members: ${memberRows.error.message}`,
      ].filter((item): item is string => Boolean(item)),
    ),
  )
  if (errors.length > 0) {
    return NextResponse.json({ error: errors.join(' · ') }, { status: 500 })
  }

  const byDev = new Map<
    string,
    { id: string; label: string; email: string; job_title: string | null; status: string; projectIds: Set<string> }
  >()
  for (const raw of (memberRows.data || []) as unknown as Array<Record<string, unknown>>) {
    const devId = String(raw.developer_id || '')
    const projectId = String(raw.project_id || '')
    const profile = raw.profiles as MemberProfile | null
    if (!devId || !projectId || !profile || profile.role !== 'DEVELOPER') continue
    const existing = byDev.get(devId)
    if (existing) {
      existing.projectIds.add(projectId)
    } else {
      byDev.set(devId, {
        id: devId,
        label: String(profile.full_name || profile.email || 'Developer'),
        email: String(profile.email || ''),
        job_title: profile.job_title ?? null,
        status: String(profile.status || 'ACTIVE'),
        projectIds: new Set([projectId]),
      })
    }
  }
  const developerChoices = Array.from(byDev.values()).map(item => ({
    id: item.id,
    label: item.label,
    email: item.email,
    job_title: item.job_title,
    status: item.status,
    project_ids: Array.from(item.projectIds),
  }))

  return NextResponse.json({
    client_id: clients.rows.map(r => ({
      id: r.id,
      label: r.status === 'ARCHIVED' ? `${String(r.name)} (Archived)` : String(r.name),
      status: String(r.status || 'ACTIVE'),
    })),
    project_id: projects.rows.map(r => ({
      id: r.id,
      label: r.status === 'CANCELLED' ? `${String(r.name)} (Cancelled)` : String(r.name),
      client_id: r.client_id ? String(r.client_id) : undefined,
      status: String(r.status || 'PLANNING'),
    })),
    task_id: tasks.rows.map(r => ({
      id: r.id,
      label: String(r.title),
      project_id: r.project_id ? String(r.project_id) : undefined,
      status: String(r.status || 'BACKLOG'),
    })),
    assigned_developer_ids: developerChoices,
  })
}
