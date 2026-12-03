import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import {
  ACTIVE_ASSIGNMENTS_CODE,
  assignmentErrorStatus,
  isActiveAssignmentsError,
  isFinalTaskStatus,
  type AssignableDeveloper,
  type ProjectMemberRow,
} from '@/lib/project-assignments'
import { formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'

const putSchema = z.object({
  developer_ids: z.array(z.uuid()).max(500),
  release_active_assignments: z.boolean().optional().default(false),
})

type MemberQueryRow = {
  developer_id: string
  created_at: string | null
  profiles: { id?: string; full_name?: string; email?: string; job_title?: string | null; status?: string } | null
}

type AssignmentQueryRow = {
  developer_id: string
  tasks: { project_id?: string; status?: string } | null
}

async function adminOrDeny() {
  const user = await currentUser()
  if (!user || user.role !== 'ADMIN') {
    return { error: NextResponse.json({ error: 'Access denied' }, { status: 403 }) }
  }
  return { user }
}

/** Admin-only: current project team plus every ACTIVE developer available to assign. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await adminOrDeny()
  if (auth.error) return auth.error
  const { id } = await params
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid project ID' }, { status: 400 })
  }
  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const { data: project, error: projectError } = await db.from('projects').select('id,status').eq('id', id).maybeSingle()
  if (projectError) {
    return NextResponse.json({ error: formatDatabaseError(projectError) }, { status: assignmentErrorStatus(projectError) })
  }
  if (!project) return NextResponse.json({ error: 'Project not found' }, { status: 404 })

  const [membersRes, assignmentsRes, developersRes] = await Promise.all([
    db
      .from('project_members')
      .select('developer_id,created_at,profiles!project_members_developer_id_fkey(id,full_name,email,job_title,status)')
      .eq('project_id', id)
      .order('created_at', { ascending: true })
      .limit(500),
    db
      .from('task_assignments')
      .select('developer_id,tasks!inner(project_id,status)')
      .eq('tasks.project_id', id)
      .limit(5000),
    db
      .from('profiles')
      .select('id,full_name,email,job_title')
      .eq('role', 'DEVELOPER')
      .eq('status', 'ACTIVE')
      .order('full_name', { ascending: true })
      .limit(500),
  ])

  const failure = membersRes.error || assignmentsRes.error || developersRes.error
  if (failure) {
    return NextResponse.json({ error: formatDatabaseError(failure) }, { status: assignmentErrorStatus(failure) })
  }

  const counts = new Map<string, { active: number; total: number }>()
  for (const row of (assignmentsRes.data || []) as unknown as AssignmentQueryRow[]) {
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

  const developers: AssignableDeveloper[] = ((developersRes.data || []) as Array<Record<string, unknown>>).map(row => ({
    id: String(row.id),
    full_name: String(row.full_name || row.email || 'Developer'),
    email: String(row.email || ''),
    job_title: row.job_title ? String(row.job_title) : null,
  }))

  return NextResponse.json({ project_id: id, project_status: project.status, members, developers })
}

/** Admin-only: set the complete project team atomically via the set_project_members RPC. */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await adminOrDeny()
  if (auth.error) return auth.error
  const { id } = await params
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid project ID' }, { status: 400 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const parsed = putSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid developer selection' }, { status: 400 })
  }

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const { data, error } = await db.rpc('set_project_members', {
    p_project_id: id,
    p_developer_ids: Array.from(new Set(parsed.data.developer_ids)),
    p_release_active_assignments: parsed.data.release_active_assignments,
  })
  if (error) {
    return NextResponse.json(
      {
        error: isActiveAssignmentsError(error)
          ? 'Some removed developers still have active task assignments. Confirm to release them from those tasks.'
          : formatDatabaseError(error),
        ...(isActiveAssignmentsError(error) ? { code: ACTIVE_ASSIGNMENTS_CODE } : {}),
      },
      { status: assignmentErrorStatus(error) },
    )
  }
  return NextResponse.json({ ok: true, result: data })
}
