import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import { logInvitationActivity } from '@/lib/invitations'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser()
  if (!user || user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 })
  }
  const { id } = await params

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const parsed = z.object({ status: z.enum(['ACTIVE', 'INACTIVE']) }).safeParse(body)
  if (!z.uuid().safeParse(id).success || !parsed.success) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }
  if (id === user.id) {
    return NextResponse.json({ error: 'You cannot change your own account status here.' }, { status: 400 })
  }

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  // Prevent accidentally activating a PENDING or CANCELLED developer via status toggle
  const { data: currentProfile, error: lookupError } = await db
    .from('profiles')
    .select('id, email, status')
    .eq('id', id)
    .eq('role', 'DEVELOPER')
    .maybeSingle()

  if (lookupError) {
    return NextResponse.json({ error: formatDatabaseError(lookupError) }, { status: databaseErrorStatus(lookupError) })
  }
  if (!currentProfile) {
    return NextResponse.json({ error: 'Developer not found' }, { status: 404 })
  }
  if (currentProfile.status !== 'ACTIVE' && currentProfile.status !== 'INACTIVE') {
    return NextResponse.json(
      { error: 'Only activated or deactivated developers can have their status toggled here.' },
      { status: 409 },
    )
  }

  const { data, error } = await db
    .from('profiles')
    .update({ status: parsed.data.status })
    .eq('id', id)
    .eq('role', 'DEVELOPER')
    .select('id')
    .maybeSingle()
  if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
  if (!data) return NextResponse.json({ error: 'Developer not found' }, { status: 404 })

  const admin = supabaseAdmin()
  if (admin) {
    await logInvitationActivity(admin, {
      actorId: user.id,
      action: parsed.data.status === 'ACTIVE' ? 'Developer activated' : 'Developer deactivated',
      developerId: id,
      details: {
        email: currentProfile.email,
        previous_status: currentProfile.status,
        new_status: parsed.data.status,
      },
    })
  }

  return NextResponse.json({ ok: true })
}
