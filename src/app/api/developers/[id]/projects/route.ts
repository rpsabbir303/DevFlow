import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import {
  ACTIVE_ASSIGNMENTS_CODE,
  assignmentErrorStatus,
  isActiveAssignmentsError,
  isFinalTaskStatus,
  type AssignableProject,
  type DeveloperMembershipRow,
} from '@/lib/project-assignments'
import { formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'

const putSchema = z.object({
  project_ids: z.array(z.uuid()).max(500),
  release_active_assignments: z.boolean().optional().default(false),
})

type MembershipQueryRow = {
  project_id: string
  created_at: string | null
  projects: { id?: string; name?: string; code?: string; status?: string } | null
}

type AssignmentQueryRow = {
  tasks: { project_id?: string; status?: string } | null
}

async function adminOrDeny() {
  const user = await currentUser()
  if (!user || user.role !== 'ADMIN') {
    return { error: NextResponse.json({ error: 'Access denied' }, { status: 403 }) }
  }
  return { user }
}

/** Admin-only: projects a developer belongs to plus every project that can still be assigned. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await adminOrDeny()
  if (auth.error) return auth.error
  const { id } = await params
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid developer ID' }, { status: 400 })
  }
  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const { data: developer, error: developerError } = await db
    .from('profiles')
    .select('id,status')
    .eq('id', id)
    .eq('role', 'DEVELOPER')
    .maybeSingle()
  if (developerError) {
    return NextResponse.json({ error: formatDatabaseError(developerError) }, { status: assignmentErrorStatus(developerError) })
  }
  if (!developer) return NextResponse.json({ error: 'Developer not found' }, { status: 404 })

  const [membershipsRes, assignmentsRes, projectsRes] = await Promise.all([
    db
      .from('project_members')
      .select('project_id,created_at,projects(id,name,code,status)')
      .eq('developer_id', id)
      .order('created_at', { ascending: false })
      .limit(500),
    db
      .from('task_assignments')
      .select('task_id,tasks!inner(project_id,status)')
      .eq('developer_id', id)
      .limit(5000),
    db.from('projects').select('id,name,code,status').order('name', { ascending: true }).limit(500),
  ])

  const failure = membershipsRes.error || assignmentsRes.error || projectsRes.error
  if (failure) {
    return NextResponse.json({ error: formatDatabaseError(failure) }, { status: assignmentErrorStatus(failure) })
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

  const memberIds = new Set(memberships.map(m => m.project_id))
  const projects: AssignableProject[] = ((projectsRes.data || []) as Array<Record<string, unknown>>)
    .filter(row => String(row.status) !== 'CANCELLED' || memberIds.has(String(row.id)))
    .map(row => ({
      id: String(row.id),
      name: String(row.name || 'Project'),
      code: String(row.code || ''),
      status: String(row.status || ''),
    }))

  return NextResponse.json({
    developer_id: id,
    developer_status: developer.status,
    memberships,
    projects,
  })
}

/** Admin-only: set the complete project list for a developer atomically via set_developer_projects. */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await adminOrDeny()
  if (auth.error) return auth.error
  const { id } = await params
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid developer ID' }, { status: 400 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const parsed = putSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid project selection' }, { status: 400 })
  }

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const { data, error } = await db.rpc('set_developer_projects', {
    p_developer_id: id,
    p_project_ids: Array.from(new Set(parsed.data.project_ids)),
    p_release_active_assignments: parsed.data.release_active_assignments,
  })
  if (error) {
    return NextResponse.json(
      {
        error: isActiveAssignmentsError(error)
          ? 'This developer still has active task assignments in the removed projects. Confirm to release them from those tasks.'
          : formatDatabaseError(error),
        ...(isActiveAssignmentsError(error) ? { code: ACTIVE_ASSIGNMENTS_CODE } : {}),
      },
      { status: assignmentErrorStatus(error) },
    )
  }
  return NextResponse.json({ ok: true, result: data })
}
