import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import { assignmentErrorStatus, type AssignableDeveloper } from '@/lib/project-assignments'
import { formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'
import { addedAssigneeIds, notifyTaskAssignees, readTaskAssigneeIds } from '@/lib/task-assignment-email'

const putSchema = z.object({
  developer_ids: z.array(z.uuid()).max(100),
})

type MemberRow = {
  developer_id: string
  profiles: { id?: string; full_name?: string; email?: string; job_title?: string | null; status?: string } | null
}

async function adminOrDeny() {
  const user = await currentUser()
  if (!user || user.role !== 'ADMIN') {
    return { error: NextResponse.json({ error: 'Access denied' }, { status: 403 }) }
  }
  return { user }
}

/** Admin-only: current assignees plus ACTIVE members of the task's project. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await adminOrDeny()
  if (auth.error) return auth.error
  const { id } = await params
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid task ID' }, { status: 400 })
  }
  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const { data: task, error: taskError } = await db
    .from('tasks')
    .select('id,project_id,status')
    .eq('id', id)
    .maybeSingle()
  if (taskError) {
    return NextResponse.json({ error: formatDatabaseError(taskError) }, { status: assignmentErrorStatus(taskError) })
  }
  if (!task) return NextResponse.json({ error: 'Task not found' }, { status: 404 })

  const [assignmentsRes, membersRes] = await Promise.all([
    db.from('task_assignments').select('developer_id').eq('task_id', id).limit(200),
    db
      .from('project_members')
      .select('developer_id,profiles!project_members_developer_id_fkey(id,full_name,email,job_title,status)')
      .eq('project_id', task.project_id)
      .limit(500),
  ])
  const failure = assignmentsRes.error || membersRes.error
  if (failure) {
    return NextResponse.json({ error: formatDatabaseError(failure) }, { status: assignmentErrorStatus(failure) })
  }

  const assigneeIds = ((assignmentsRes.data || []) as Array<{ developer_id: string }>).map(row => String(row.developer_id))
  const assigned = new Set(assigneeIds)
  const candidates: Array<AssignableDeveloper & { status: string }> = []
  for (const row of (membersRes.data || []) as unknown as MemberRow[]) {
    const profile = row.profiles
    if (!profile) continue
    const active = profile.status === 'ACTIVE'
    // Show inactive members only when they are already assigned (so Admin can remove them).
    if (!active && !assigned.has(row.developer_id)) continue
    candidates.push({
      id: row.developer_id,
      full_name: String(profile.full_name || profile.email || 'Developer'),
      email: String(profile.email || ''),
      job_title: profile.job_title ?? null,
      status: String(profile.status || 'ACTIVE'),
    })
  }
  candidates.sort((a, b) => a.full_name.localeCompare(b.full_name))

  return NextResponse.json({
    task_id: id,
    project_id: task.project_id,
    task_status: task.status,
    assignee_ids: assigneeIds,
    candidates,
  })
}

/** Admin-only: replace task assignees atomically via update_task_assignments. */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await adminOrDeny()
  if (auth.error) return auth.error
  const { id } = await params
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid task ID' }, { status: 400 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const parsed = putSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid assignee selection' }, { status: 400 })
  }

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  let previousAssignees: string[] | undefined
  try {
    previousAssignees = await readTaskAssigneeIds(db, id)
  } catch {
    console.error('Task assignment email comparison failed', { taskId: id })
  }

  const { error } = await db.rpc('update_task_assignments', {
    p_task_id: id,
    p_developer_ids: Array.from(new Set(parsed.data.developer_ids)),
  })
  if (error) {
    return NextResponse.json({ error: formatDatabaseError(error) }, { status: assignmentErrorStatus(error) })
  }
  if (previousAssignees) {
    try {
      const currentAssignees = await readTaskAssigneeIds(db, id)
      await notifyTaskAssignees(db, id, addedAssigneeIds(previousAssignees, currentAssignees), auth.user!.name, request.nextUrl?.origin || new URL(request.url).origin)
    } catch {
      console.error('Task assignment email comparison failed after update', { taskId: id })
    }
  }
  return NextResponse.json({ ok: true })
}
