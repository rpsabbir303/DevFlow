import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'

const actionSchema = z.object({
  action: z.enum(['START', 'PAUSE', 'RESUME', 'STOP', 'SAVE', 'DISCARD']),
  task_id: z.uuid().optional(),
  notes: z.string().max(2000).optional(),
})

export async function GET() {
  const user = await currentUser()
  if (!user || user.role !== 'DEVELOPER') {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 })
  }
  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const { data, error } = await db
    .from('active_timers')
    .select('*')
    .eq('developer_id', user.id)
    .maybeSingle()
  if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
  return NextResponse.json({ timer: data, server_time: new Date().toISOString() })
}

export async function POST(request: NextRequest) {
  const user = await currentUser()
  if (!user || user.role !== 'DEVELOPER') {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const parsed = actionSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: 'Invalid timer action' }, { status: 400 })

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const { data, error } = await db.rpc('timer_action', {
    p_action: parsed.data.action,
    p_task_id: parsed.data.task_id || null,
    p_notes: parsed.data.notes || '',
  })
  if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
  return NextResponse.json({ timer: data, server_time: new Date().toISOString() })
}
