import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import { supabaseServer } from '@/lib/supabase/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { schemas, type FormKind } from '@/lib/forms'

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

  const adminKinds = ['clients', 'projects', 'tasks', 'reports']
  const developerKinds = ['submissions', 'completed_work', 'time_entries']
  if (
    (user.role === 'ADMIN' && !adminKinds.includes(input.kind)) ||
    (user.role === 'DEVELOPER' && !developerKinds.includes(input.kind))
  ) {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 })
  }
  if (update) {
    if (!input.id || user.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 })
    }
    if (!z.uuid().safeParse(input.id).success) {
      return NextResponse.json({ error: 'Invalid record ID' }, { status: 400 })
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
    const { data, error } = await db.rpc('create_task', { p_payload: values })
    if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
    return NextResponse.json({ id: data })
  }

  let taskAssignees: string[] | undefined
  if (input.kind === 'tasks') {
    const rawAssignees = values.assigned_developer_ids
    if (Array.isArray(rawAssignees)) {
      taskAssignees = rawAssignees.map(item => String(item))
    }
    delete values.assigned_developer_ids
    const { data: existing, error: existingError } = await db.from('tasks').select('status').eq('id', input.id!).single()
    if (existingError) {
      if (existingError.code === 'PGRST116') return NextResponse.json({ error: 'Task not found' }, { status: 404 })
      return NextResponse.json({ error: formatDatabaseError(existingError) }, { status: databaseErrorStatus(existingError, 500) })
    }
    if (!existing) return NextResponse.json({ error: 'Task not found' }, { status: 404 })
    if (!values.status) values.status = existing.status
  }

  if (update) {
    const { data, error } = await db.from(input.kind).update(values).eq('id', input.id!).select('id').maybeSingle()
    if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
    if (!data) return NextResponse.json({ error: 'Record not found' }, { status: 404 })

    if (input.kind === 'tasks' && taskAssignees !== undefined) {
      const { error: assignError } = await db.rpc('update_task_assignments', {
        p_task_id: input.id!,
        p_developer_ids: taskAssignees,
      })
      if (assignError) {
        return NextResponse.json({ error: formatDatabaseError(assignError) }, { status: databaseErrorStatus(assignError) })
      }
    }

    return NextResponse.json({ id: data.id })
  }

  const { data, error } = await db.from(input.kind).insert(values).select('id').single()
  if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
  return NextResponse.json({ id: data.id })
}
