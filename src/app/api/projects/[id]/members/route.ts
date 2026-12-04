import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import {
  ACTIVE_ASSIGNMENTS_CODE,
  assignmentErrorStatus,
  isActiveAssignmentsError,
} from '@/lib/project-assignments'
import { loadProjectMembersData } from '@/lib/project-team-server'
import { formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'

const putSchema = z.object({
  developer_ids: z.array(z.uuid()).max(500),
  release_active_assignments: z.boolean().optional().default(false),
})

async function adminOrDeny() {
  const user = await currentUser()
  if (!user || user.role !== 'ADMIN') {
    return { error: NextResponse.json({ error: 'Access denied' }, { status: 403 }) }
  }
  return { user }
}

/** Admin-only: current project team plus every ACTIVE developer available to assign. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await adminOrDeny()
  if (auth.error) return auth.error
  const { id } = await params
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid project ID' }, { status: 400 })
  }
  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const scope = request.nextUrl.searchParams.get('scope')
  if (scope === 'candidates') {
    const { data, error } = await db
      .from('profiles')
      .select('id,full_name,email,job_title')
      .eq('role', 'DEVELOPER')
      .eq('status', 'ACTIVE')
      .order('full_name', { ascending: true })
      .limit(500)
    if (error) {
      return NextResponse.json({ error: formatDatabaseError(error) }, { status: assignmentErrorStatus(error) })
    }
    const developers = ((data || []) as Array<Record<string, unknown>>).map(row => ({
      id: String(row.id),
      full_name: String(row.full_name || row.email || 'Developer'),
      email: String(row.email || ''),
      job_title: row.job_title ? String(row.job_title) : null,
    }))
    return NextResponse.json({ project_id: id, developers })
  }

  const result = await loadProjectMembersData(db, id, { includeDevelopers: true })
  if (result.error) {
    return NextResponse.json({ error: formatDatabaseError(result.error) }, { status: assignmentErrorStatus(result.error) })
  }
  if (result.notFound) return NextResponse.json({ error: 'Project not found' }, { status: 404 })

  return NextResponse.json({
    project_id: id,
    project_status: result.project_status,
    members: result.members,
    developers: result.developers || [],
  })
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
