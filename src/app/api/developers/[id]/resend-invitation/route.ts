import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import {
  buildAcceptInvitationUrl,
  canResendInvitation,
  computeInvitationExpiry,
  deliverSupabaseInvitationEmail,
  logInvitationActivity,
  markExpiredPendingInvitations,
  normalizeInviteEmail,
  type DeveloperInvitation,
} from '@/lib/invitations'
import { resolveAppOrigin, SiteUrlConfigError } from '@/lib/site-url'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
      { error: 'Resending invitations requires SUPABASE_SERVICE_ROLE_KEY on the server.' },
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

  const now = new Date()
  await markExpiredPendingInvitations(admin, id, now)

  const { data: latestInvitation, error: invError } = await admin
    .from('developer_invitations')
    .select('*')
    .eq('developer_id', id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (invError) {
    return NextResponse.json(
      { error: formatDatabaseError(invError) },
      { status: databaseErrorStatus(invError, 500) },
    )
  }

  const eligibility = canResendInvitation(
    String(profile.status),
    latestInvitation as DeveloperInvitation | null,
    now,
  )

  if (!eligibility.allowed) {
    const status = eligibility.retryAfterSeconds ? 429 : 409
    const response = NextResponse.json({ error: eligibility.reason || 'Invitation cannot be resent.' }, { status })
    if (eligibility.retryAfterSeconds) {
      response.headers.set('Retry-After', String(eligibility.retryAfterSeconds))
    }
    return response
  }

  const normalizedEmail = normalizeInviteEmail(String(profile.email))
  const fullName = String(profile.full_name || '')
  const invitationId = randomUUID()
  const invitedAt = now.toISOString()
  const expiresAt = computeInvitationExpiry(now)
  let redirectTo: string
  try {
    redirectTo = buildAcceptInvitationUrl(resolveAppOrigin(request.nextUrl.origin), invitationId)
  } catch (error) {
    if (error instanceof SiteUrlConfigError) {
      return NextResponse.json({ error: error.message }, { status: 503 })
    }
    throw error
  }

  const delivery = await deliverSupabaseInvitationEmail(admin, {
    email: normalizedEmail,
    fullName,
    invitationId,
    redirectTo,
    existingUserId: id,
  })

  if (!delivery.ok) {
    return NextResponse.json({ error: delivery.error }, { status: delivery.status })
  }

  // Supersede any remaining PENDING invitations before inserting the new PENDING row
  await admin
    .from('developer_invitations')
    .update({
      status: 'SUPERSEDED',
      superseded_at: invitedAt,
    })
    .eq('developer_id', id)
    .eq('status', 'PENDING')

  const { error: insertError } = await admin.from('developer_invitations').insert({
    id: invitationId,
    developer_id: id,
    email: normalizedEmail,
    full_name: fullName,
    status: 'PENDING',
    invited_by: user.id,
    invited_at: invitedAt,
    expires_at: expiresAt,
  })

  if (insertError) {
    return NextResponse.json(
      { error: formatDatabaseError(insertError) },
      { status: databaseErrorStatus(insertError, 500) },
    )
  }

  if (latestInvitation && latestInvitation.status === 'PENDING') {
    await admin
      .from('developer_invitations')
      .update({ superseded_by_invitation_id: invitationId })
      .eq('id', latestInvitation.id)
  }

  await logInvitationActivity(admin, {
    actorId: user.id,
    action: 'Invitation resent',
    developerId: id,
    details: {
      invitation_id: invitationId,
      previous_invitation_id: latestInvitation?.id ?? null,
      email: normalizedEmail,
      expires_at: expiresAt,
      delivery_method: delivery.method,
    },
  })

  return NextResponse.json({
    ok: true,
    developer_id: id,
    invitation_id: invitationId,
    email: normalizedEmail,
    status: 'PENDING',
    invited_at: invitedAt,
    expires_at: expiresAt,
  })
}
