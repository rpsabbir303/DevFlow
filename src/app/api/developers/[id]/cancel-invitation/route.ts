import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import {
  CANCELLED_BAN_DURATION,
  canCancelInvitation,
  logInvitationActivity,
  type DeveloperInvitation,
} from '@/lib/invitations'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser()
  if (!user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  }
  if (user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 })
  }

  const { id } = await params
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid developer ID' }, { status: 400 })
  }

  const admin = supabaseAdmin()
  if (!admin) {
    return NextResponse.json(
      { error: 'Cancelling invitations requires SUPABASE_SERVICE_ROLE_KEY on the server.' },
      { status: 503 },
    )
  }

  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('id, email, full_name, role, status')
    .eq('id', id)
    .eq('role', 'DEVELOPER')
    .maybeSingle()

  if (profileError) {
    return NextResponse.json(
      { error: formatDatabaseError(profileError) },
      { status: databaseErrorStatus(profileError, 500) },
    )
  }
  if (!profile) {
    return NextResponse.json({ error: 'Developer not found' }, { status: 404 })
  }

  const { data: latestInvitation } = await admin
    .from('developer_invitations')
    .select('*')
    .eq('developer_id', id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  const eligibility = canCancelInvitation(
    String(profile.status),
    latestInvitation as DeveloperInvitation | null,
  )
  if (!eligibility.allowed) {
    return NextResponse.json(
      { error: eligibility.reason || 'This invitation cannot be cancelled.' },
      { status: 409 },
    )
  }

  const cancelledAt = new Date().toISOString()

  // Safely ban the unaccepted Auth user so previously issued invite tokens cannot be verified
  // or used to sign in, while preserving auth.users/profiles foreign keys and audit history.
  const { error: authError } = await admin.auth.admin.updateUserById(id, {
    ban_duration: CANCELLED_BAN_DURATION,
    app_metadata: { active_invitation_id: null },
  })
  if (authError) {
    return NextResponse.json({ error: authError.message }, { status: 500 })
  }

  const { error: invUpdateError } = await admin
    .from('developer_invitations')
    .update({
      status: 'CANCELLED',
      cancelled_at: cancelledAt,
      cancelled_by: user.id,
    })
    .eq('developer_id', id)
    .in('status', ['PENDING', 'EXPIRED'])

  if (invUpdateError) {
    return NextResponse.json(
      { error: formatDatabaseError(invUpdateError) },
      { status: databaseErrorStatus(invUpdateError, 500) },
    )
  }

  const { error: profileUpdateError } = await admin
    .from('profiles')
    .update({ status: 'CANCELLED' })
    .eq('id', id)
    .eq('role', 'DEVELOPER')

  if (profileUpdateError) {
    return NextResponse.json(
      { error: formatDatabaseError(profileUpdateError) },
      { status: databaseErrorStatus(profileUpdateError, 500) },
    )
  }

  await logInvitationActivity(admin, {
    actorId: user.id,
    action: 'Invitation cancelled',
    developerId: id,
    details: {
      invitation_id: latestInvitation?.id ?? null,
      email: String(profile.email).toLowerCase(),
      cancelled_at: cancelledAt,
    },
  })

  return NextResponse.json({
    ok: true,
    developer_id: id,
    status: 'CANCELLED',
    cancelled_at: cancelledAt,
  })
}
