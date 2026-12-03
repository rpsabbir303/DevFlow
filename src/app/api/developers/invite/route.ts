import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import {
  buildAcceptInvitationUrl,
  computeInvitationExpiry,
  deliverSupabaseInvitationEmail,
  logInvitationActivity,
  markExpiredPendingInvitations,
  normalizeInviteEmail,
} from '@/lib/invitations'
import { resolveAppOrigin, SiteUrlConfigError } from '@/lib/site-url'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

const schema = z.object({
  name: z.string().trim().min(2, 'Full name must be at least 2 characters').max(120),
  email: z.string().trim().email('Enter a valid email address'),
  job_title: z.string().trim().max(120).optional(),
  skills: z.array(z.string().trim().min(1).max(40)).max(25).optional(),
})

export async function POST(request: NextRequest) {
  const user = await currentUser()
  if (!user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  }
  if (user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid developer information' },
      { status: 400 },
    )
  }

  const admin = supabaseAdmin()
  if (!admin) {
    return NextResponse.json(
      { error: 'Developer invitations require SUPABASE_SERVICE_ROLE_KEY on the server.' },
      { status: 503 },
    )
  }

  const normalizedEmail = normalizeInviteEmail(parsed.data.email)
  const { data: existingProfile, error: existingError } = await admin
    .from('profiles')
    .select('id, status, role')
    .ilike('email', normalizedEmail)
    .limit(1)
    .maybeSingle()

  if (existingError) {
    return NextResponse.json(
      { error: formatDatabaseError(existingError) },
      { status: databaseErrorStatus(existingError, 500) },
    )
  }

  if (existingProfile) {
    if (existingProfile.status === 'ACTIVE') {
      return NextResponse.json(
        { error: 'An active account with this email already exists.' },
        { status: 409 },
      )
    }
    if (existingProfile.status === 'INACTIVE') {
      return NextResponse.json(
        { error: 'An inactive account with this email already exists. Reactivate it from Developers instead.' },
        { status: 409 },
      )
    }
    if (existingProfile.status === 'PENDING') {
      await markExpiredPendingInvitations(admin, existingProfile.id)
      return NextResponse.json(
        { error: 'An invitation already exists for this email. Use Resend Invitation from the Developers list.' },
        { status: 409 },
      )
    }
    if (existingProfile.role !== 'DEVELOPER') {
      return NextResponse.json(
        { error: 'This email belongs to a non-developer account.' },
        { status: 409 },
      )
    }
  }

  const now = new Date()
  const invitedAt = now.toISOString()
  const expiresAt = computeInvitationExpiry(now)
  const invitationId = randomUUID()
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
    fullName: parsed.data.name,
    invitationId,
    redirectTo,
    existingUserId: existingProfile?.status === 'CANCELLED' ? existingProfile.id : undefined,
  })

  if (!delivery.ok) {
    return NextResponse.json({ error: delivery.error }, { status: delivery.status })
  }

  const developerId = delivery.userId
  const updatePayload: Record<string, unknown> = {
    full_name: parsed.data.name,
    job_title: parsed.data.job_title || null,
    status: 'PENDING',
  }
  if (parsed.data.skills) updatePayload.skills = parsed.data.skills

  const { error: profileUpdateError } = await admin
    .from('profiles')
    .update(updatePayload)
    .eq('id', developerId)

  if (profileUpdateError) {
    return NextResponse.json(
      { error: `Invitation email sent, but profile update failed: ${formatDatabaseError(profileUpdateError)}` },
      { status: databaseErrorStatus(profileUpdateError, 500) },
    )
  }

  const { error: inviteInsertError } = await admin.from('developer_invitations').insert({
    id: invitationId,
    developer_id: developerId,
    email: normalizedEmail,
    full_name: parsed.data.name,
    status: 'PENDING',
    invited_by: user.id,
    invited_at: invitedAt,
    expires_at: expiresAt,
  })

  if (inviteInsertError) {
    return NextResponse.json(
      { error: `Invitation email sent, but lifecycle record failed: ${formatDatabaseError(inviteInsertError)}` },
      { status: databaseErrorStatus(inviteInsertError, 500) },
    )
  }

  await logInvitationActivity(admin, {
    actorId: user.id,
    action: 'Developer invitation sent',
    developerId,
    details: {
      invitation_id: invitationId,
      email: normalizedEmail,
      expires_at: expiresAt,
      reinvited_from_cancelled: existingProfile?.status === 'CANCELLED',
    },
  })

  return NextResponse.json({
    ok: true,
    developer_id: developerId,
    invitation_id: invitationId,
    email: normalizedEmail,
    status: 'PENDING',
    invited_at: invitedAt,
    expires_at: expiresAt,
  })
}
