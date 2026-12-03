import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'

const schema = z.object({
  status: z.enum(['CANCELLED', 'COMPLETED', 'ON_HOLD']).default('CANCELLED'),
})

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser()
  if (!user || user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 })
  }
  const { id } = await params
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid project ID' }, { status: 400 })
  }

  let targetStatus: 'CANCELLED' | 'COMPLETED' | 'ON_HOLD' = 'CANCELLED'
  const text = await request.text()
  if (text.trim()) {
    try {
      const parsed = schema.safeParse(JSON.parse(text))
      if (!parsed.success) return NextResponse.json({ error: 'Invalid project status' }, { status: 400 })
      targetStatus = parsed.data.status
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
  }

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const { data, error } = await db
    .from('projects')
    .update({ status: targetStatus })
    .eq('id', id)
    .select('id,status')
    .maybeSingle()

  if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
  if (!data) return NextResponse.json({ error: 'Project not found' }, { status: 404 })
  return NextResponse.json({ ok: true, id: data.id, status: data.status })
}
