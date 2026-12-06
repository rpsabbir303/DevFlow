import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import { supabaseServer } from '@/lib/supabase/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { schemas, type FormKind } from '@/lib/forms'
import { isFinalTaskStatus } from '@/lib/project-assignments'
import { addedAssigneeIds, notifyTaskAssignees, readTaskAssigneeIds } from '@/lib/task-assignment-email'

const DEV_ALLOWED_TASK_STATUSES = new Set([
  'BACKLOG',
  'ASSIGNED',
  'IN_PROGRESS',
  'SUBMITTED_FOR_REVIEW',
  'REVISION_REQUIRED',
])

function parseDhakaInputTimestamp(raw: string): Date {
  const trimmed = raw.trim()
  const hasOffset = /(Z|[+-]\d{2}:\d{2})$/i.test(trimmed)
  return new Date(hasOffset ? trimmed : `${trimmed}+06:00`)
}

export async function POST(request: NextRequest) {
  return mutate(request, false)
}

export async function PATCH(request: NextRequest) {
  return mutate(request, true)
}

const deleteSchema = z.object({
  kind: z.enum(['clients', 'projects', 'tasks', 'submissions', 'completed_work', 'notifications']),
  ids: z.array(z.uuid()).min(1).max(100),
})

export async function DELETE(request: NextRequest) {
  const user = await currentUser()
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 })
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  const parsed = deleteSchema.safeParse(body)
  if (!parsed.success || new Set(parsed.data?.ids || []).size !== parsed.data?.ids.length) {
    return NextResponse.json({ error: 'Invalid record selection' }, { status: 400 })
  }
  const { kind, ids } = parsed.data
  if (kind !== 'notifications' && ids.length !== 1) {
    return NextResponse.json({ error: 'Delete one record at a time for this type' }, { status: 400 })
  }
  if ((kind === 'clients' || kind === 'projects') && user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 })
  }
  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })
  const { data, error } = await db.rpc('delete_devflow_records', { p_kind: kind, p_ids: ids })
  if (error) {
    const status = error.code === '23503' ? 409 : error.code === 'P0002' ? 404 : databaseErrorStatus(error)
    return NextResponse.json({ error: formatDatabaseError(error) }, { status })
  }
  return NextResponse.json({ deleted: data })
}

async function mutate(request: NextRequest, update: boolean) {
  const user = await currentUser()
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 })
  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase is not configured' }, { status: 503 })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  if (!body || typeof body !== 'object') {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }

  const input = body as { kind?: FormKind; id?: string; values?: unknown }
  if (!input.kind || !(input.kind in schemas)) {
    return NextResponse.json({ error: 'Unsupported record type' }, { status: 400 })
  }

  const adminCreateKinds: FormKind[] = ['clients', 'projects', 'tasks', 'reports']
  const adminUpdateKinds: FormKind[] = ['clients', 'projects', 'tasks']
  const developerCreateKinds: FormKind[] = ['tasks', 'submissions', 'completed_work', 'time_entries']
  const developerUpdateKinds: FormKind[] = ['projects', 'tasks']

  if (update) {
    if (!input.id) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }
    const allowed = user.role === 'ADMIN' ? adminUpdateKinds : developerUpdateKinds
    if (!allowed.includes(input.kind)) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }
    if (!z.uuid().safeParse(input.id).success) {
      return NextResponse.json({ error: 'Invalid record ID' }, { status: 400 })
    }
  } else {
    const allowed = user.role === 'ADMIN' ? adminCreateKinds : developerCreateKinds
    if (!allowed.includes(input.kind)) {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }
  }

  const parsed = schemas[input.kind].safeParse(input.values)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid fields' }, { status: 400 })
  }

  const values: Record<string, unknown> = { ...parsed.data }
  for (const field of ['start_date', 'due_date', 'deadline']) {
    if (values[field] === '') {
      if (update) values[field] = null
      else delete values[field]
    }
  }

  if (input.kind === 'submissions' || input.kind === 'completed_work' || input.kind === 'time_entries') {
    values.developer_id = user.id
  }
  if (input.kind === 'completed_work' || input.kind === 'submissions') {
    values.status = 'PENDING_VERIFICATION'
  }
  if (input.kind === 'time_entries') {
    const start = parseDhakaInputTimestamp(String(values.started_at || ''))
    const end = parseDhakaInputTimestamp(String(values.ended_at || ''))
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return NextResponse.json({ error: 'Invalid time entry' }, { status: 400 })
    }
    values.started_at = start.toISOString()
    values.ended_at = end.toISOString()
    const durationMinutes = Math.round((end.getTime() - start.getTime()) / 60000)
    values.duration_minutes = durationMinutes
    if (durationMinutes < 1 || durationMinutes > 1440) {
      return NextResponse.json({ error: 'Time entry must be between 1 minute and 24 hours' }, { status: 400 })
    }
  }
  if (input.kind === 'reports') {
    return NextResponse.json({ error: 'Use the report generation endpoint.' }, { status: 400 })
  }

  if (input.kind === 'tasks' && !update) {
    // Task assignment is an Admin-only workflow (also enforced inside create_task()).
    if (user.role !== 'ADMIN') {
      const requested = Array.isArray(values.assigned_developer_ids) ? values.assigned_developer_ids : []
      if (requested.length > 0) {
        return NextResponse.json({ error: 'Only Admins can assign developers to tasks' }, { status: 403 })
      }
      values.assigned_developer_ids = []
    }
    const { data, error } = await db.rpc('create_task', { p_payload: values })
    if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
    if (user.role === 'ADMIN' && Array.isArray(values.assigned_developer_ids) && values.assigned_developer_ids.length > 0) {
      await notifyTaskAssignees(db, String(data), [...new Set(values.assigned_developer_ids.map(String))], user.name, request.nextUrl?.origin || new URL(request.url).origin)
    }
    return NextResponse.json({ id: data })
  }

  if (input.kind === 'projects' && update && user.role === 'DEVELOPER') {
    const { data: existingProject, error: existingProjErr } = await db
      .from('projects')
      .select('id,client_id,code,status')
      .eq('id', input.id!)
      .maybeSingle()

    if (existingProjErr) {
      return NextResponse.json(
        { error: formatDatabaseError(existingProjErr) },
        { status: databaseErrorStatus(existingProjErr, 500) },
      )
    }
    if (!existingProject) {
      return NextResponse.json({ error: 'Project not found or access denied' }, { status: 403 })
    }
    if (existingProject.status === 'CANCELLED' || values.status === 'CANCELLED') {
      return NextResponse.json({ error: 'Only Admins can cancel or restore cancelled projects' }, { status: 403 })
    }
    // Preserve Admin-only identity fields (also enforced by DB trigger)
    delete values.client_id
    delete values.code
  }

  let taskAssignees: string[] | undefined
  let previousAssignees: string[] | undefined
  let existingTaskStatus: string | undefined
  if (input.kind === 'tasks') {
    const rawAssignees = values.assigned_developer_ids
    if (Array.isArray(rawAssignees)) {
      taskAssignees = rawAssignees.map(item => String(item))
    }
    delete values.assigned_developer_ids

    const { data: existing, error: existingError } = await db
      .from('tasks')
      .select('id,project_id,status')
      .eq('id', input.id!)
      .single()

    if (existingError) {
      if (existingError.code === 'PGRST116') {
        return NextResponse.json(
          { error: user.role === 'DEVELOPER' ? 'Task not found or access denied' : 'Task not found' },
          { status: user.role === 'DEVELOPER' ? 403 : 404 },
        )
      }
      return NextResponse.json({ error: formatDatabaseError(existingError) }, { status: databaseErrorStatus(existingError, 500) })
    }
    if (!existing) {
      return NextResponse.json(
        { error: user.role === 'DEVELOPER' ? 'Task not found or access denied' : 'Task not found' },
        { status: user.role === 'DEVELOPER' ? 403 : 404 },
      )
    }

    if (!values.status) values.status = existing.status
    existingTaskStatus = String(existing.status)

    if (user.role === 'DEVELOPER') {
      // Developers can never change task assignees (Admin-only workflow).
      if (taskAssignees && taskAssignees.length > 0) {
        const { data: currentAssignments } = await db
          .from('task_assignments')
          .select('developer_id')
          .eq('task_id', input.id!)
        const current = new Set(((currentAssignments || []) as Array<{ developer_id: string }>).map(r => String(r.developer_id)))
        const requested = new Set(taskAssignees)
        const unchanged = current.size === requested.size && Array.from(requested).every(devId => current.has(devId))
        if (!unchanged) {
          return NextResponse.json({ error: 'Only Admins can assign or remove task assignees' }, { status: 403 })
        }
      }
      taskAssignees = undefined

      if (values.project_id && values.project_id !== existing.project_id) {
        return NextResponse.json({ error: 'Developers cannot move tasks between projects' }, { status: 403 })
      }
      delete values.project_id

      const nextStatus = String(values.status)
      const prevStatus = String(existing.status)
      if (nextStatus !== prevStatus) {
        if (!DEV_ALLOWED_TASK_STATUSES.has(nextStatus) || !DEV_ALLOWED_TASK_STATUSES.has(prevStatus)) {
          return NextResponse.json(
            { error: 'Only Admins can approve, cancel, or reopen approved/cancelled tasks' },
            { status: 403 },
          )
        }
      }
    }
    if (user.role === 'ADMIN' && taskAssignees !== undefined) {
      try {
        previousAssignees = await readTaskAssigneeIds(db, input.id!)
      } catch {
        console.error('Task assignment email comparison failed', { taskId: input.id })
      }
    }
  }

  if (update) {
    const { data, error } = await db.from(input.kind).update(values).eq('id', input.id!).select('id').maybeSingle()
    if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
    if (!data) return NextResponse.json({ error: 'Record not found' }, { status: 404 })

    // Assignees of approved/cancelled tasks are preserved history; skip reassignment for pure edits of those.
    const historicalTask = isFinalTaskStatus(existingTaskStatus) && isFinalTaskStatus(values.status)
    if (input.kind === 'tasks' && taskAssignees !== undefined && !historicalTask) {
      const { error: assignError } = await db.rpc('update_task_assignments', {
        p_task_id: input.id!,
        p_developer_ids: taskAssignees,
      })
      if (assignError) {
        return NextResponse.json({ error: formatDatabaseError(assignError) }, { status: databaseErrorStatus(assignError) })
      }
      if (user.role === 'ADMIN' && previousAssignees) {
        try {
          const currentAssignees = await readTaskAssigneeIds(db, input.id!)
          await notifyTaskAssignees(db, input.id!, addedAssigneeIds(previousAssignees, currentAssignees), user.name, request.nextUrl?.origin || new URL(request.url).origin)
        } catch {
          console.error('Task assignment email comparison failed after update', { taskId: input.id })
        }
      }
    }

    return NextResponse.json({ id: data.id })
  }

  const { data, error } = await db.from(input.kind).insert(values).select('id').single()
  if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
  return NextResponse.json({ id: data.id })
}
