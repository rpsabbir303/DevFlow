import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import {
  ACTIVE_ASSIGNMENTS_CODE,
  assignmentErrorStatus,
  isActiveAssignmentsError,
} from '@/lib/project-assignments'
import { loadDeveloperProjectsData } from '@/lib/project-team-server'
import { formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'

const putSchema = z.object({
  project_ids: z.array(z.uuid()).max(500),
  release_active_assignments: z.boolean().optional().default(false),
})

async function adminOrDeny() {
  const user = await currentUser()
  if (!user || user.role !== 'ADMIN') {
    return { error: NextResponse.json({ error: 'Access denied' }, { status: 403 }) }
  }
  return { user }
}

/** Admin-only: projects a developer belongs to plus every project that can still be assigned. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await adminOrDeny()
  if (auth.error) return auth.error
  const { id } = await params
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid developer ID' }, { status: 400 })
  }
  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const scope = request.nextUrl.searchParams.get('scope')
  if (scope === 'candidates') {
    const { data, error } = await db
      .from('projects')
      .select('id,name,code,status')
      .order('name', { ascending: true })
      .limit(500)
    if (error) {
      return NextResponse.json({ error: formatDatabaseError(error) }, { status: assignmentErrorStatus(error) })
    }
    const projects = ((data || []) as Array<Record<string, unknown>>).map(row => ({
      id: String(row.id),
      name: String(row.name || 'Project'),
      code: String(row.code || ''),
      status: String(row.status || ''),
    }))
    return NextResponse.json({ developer_id: id, projects })
  }

  const result = await loadDeveloperProjectsData(db, id, { includeProjects: true })
  if (result.error) {
    return NextResponse.json({ error: formatDatabaseError(result.error) }, { status: assignmentErrorStatus(result.error) })
  }
  if (result.notFound) return NextResponse.json({ error: 'Developer not found' }, { status: 404 })

  return NextResponse.json({
    developer_id: id,
    developer_status: result.developer_status,
    memberships: result.memberships,
    projects: result.projects || [],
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
