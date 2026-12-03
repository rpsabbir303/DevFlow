import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'

const schema = z.object({
  status: z.enum([
    'BACKLOG',
    'ASSIGNED',
    'IN_PROGRESS',
    'SUBMITTED_FOR_REVIEW',
    'REVISION_REQUIRED',
    'APPROVED',
    'CANCELLED',
  ]),
})

const DEV_ALLOWED_STATUSES = new Set([
  'BACKLOG',
  'ASSIGNED',
  'IN_PROGRESS',
  'SUBMITTED_FOR_REVIEW',
  'REVISION_REQUIRED',
])

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser()
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 })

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

  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid task status' }, { status: 400 })
  }

  if (user.role === 'DEVELOPER' && !DEV_ALLOWED_STATUSES.has(parsed.data.status)) {
    return NextResponse.json({ error: 'Only Admins can approve or cancel tasks.' }, { status: 403 })
  }

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  if (user.role === 'DEVELOPER') {
    const { data, error } = await db.rpc('developer_update_task_status', {
      p_task_id: id,
      p_status: parsed.data.status,
    })
    if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
    return NextResponse.json({ id, status: data })
  }

  const { data, error } = await db
    .from('tasks')
    .update({ status: parsed.data.status })
    .eq('id', id)
    .select('id,status')
    .maybeSingle()

  if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
  if (!data) return NextResponse.json({ error: 'Task not found' }, { status: 404 })
  return NextResponse.json({ id: data.id, status: data.status })
}
