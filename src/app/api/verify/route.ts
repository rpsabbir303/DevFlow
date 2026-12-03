import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'

const schema = z.object({
  id: z.uuid(),
  kind: z.enum(['submissions', 'completed_work']),
  decision: z.enum(['APPROVED', 'REVISION_REQUIRED', 'REJECTED']),
  feedback: z.string().max(5000),
})

export async function POST(request: NextRequest) {
  const user = await currentUser()
  if (!user || user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const parsed = schema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: 'Invalid review' }, { status: 400 })
  const { kind, id, decision, feedback } = parsed.data
  if (decision !== 'APPROVED' && !feedback.trim()) {
    return NextResponse.json({ error: 'Feedback is required' }, { status: 400 })
  }

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const { data, error } = await db
    .from(kind)
    .update({
      status: decision,
      review_feedback: feedback,
      reviewed_by: user.id,
      reviewed_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('status', 'PENDING_VERIFICATION')
    .select('id')
    .maybeSingle()

  if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
  if (!data) {
    return NextResponse.json({ error: 'Work item not found or already reviewed' }, { status: 409 })
  }
  return NextResponse.json({ ok: true })
}
