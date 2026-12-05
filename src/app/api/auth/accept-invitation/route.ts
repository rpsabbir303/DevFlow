import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import {
  logInvitationActivity,
  markExpiredPendingInvitations,
  notifyActiveAdmins,
  validateInvitationAcceptance,
  type DeveloperInvitation,
} from '@/lib/invitations'
import { supabaseAdmin } from '@/lib/supabase/admin'
import { supabaseServer } from '@/lib/supabase/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

const acceptSchema = z
  .object({
    password: z.string().min(8, 'Password must be at least 8 characters').max(128),
    confirmPassword: z.string().min(8, 'Confirm password must be at least 8 characters').max(128),
    invitationId: z.uuid().optional().nullable(),
  })
  .refine(data => data.password === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  })

async function loadAuthenticatedInvitationContext(requestedInvitationId: string | null) {
  const db = await supabaseServer()
  if (!db) {
    return { error: 'Supabase is not configured.', status: 503 as const }
  }

  const {
    data: { user: authUser },
    error: authError,
  } = await db.auth.getUser()

  if (authError || !authUser) {
    return {
      error: 'Your invitation link is missing, invalid, or expired. Ask an administrator to resend your invitation.',
      status: 401 as const,
      code: 'unauthenticated' as const,
    }
  }

  const admin = supabaseAdmin()
  if (!admin) {
    return {
      error: 'Account activation requires SUPABASE_SERVICE_ROLE_KEY on the server.',
      status: 503 as const,
    }
  }

  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('id, email, full_name, role, status, joined_on')
    .eq('id', authUser.id)
    .maybeSingle()

  if (profileError) {
    return {
      error: formatDatabaseError(profileError),
      status: databaseErrorStatus(profileError, 500),
    }
  }
  if (!profile) {
    return {
      error: 'No DevFlow profile was found for this invitation. Contact an administrator.',
      status: 404 as const,
    }
  }

  const now = new Date()
  await markExpiredPendingInvitations(admin, authUser.id, now)

  const { data: latestInvitation, error: invError } = await admin
    .from('developer_invitations')
    .select('*')
    .eq('developer_id', authUser.id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (invError) {
    return {
      error: formatDatabaseError(invError),
      status: databaseErrorStatus(invError, 500),
    }
  }

  const validation = validateInvitationAcceptance({
    profileStatus: String(profile.status),
    profileRole: String(profile.role),
    userEmail: String(authUser.email || ''),
    requestedInvitationId,
    latestInvitation: latestInvitation as DeveloperInvitation | null,
    now,
  })

  if (!validation.valid) {
    return {
      error: validation.message,
      status: validation.httpStatus,
      code: validation.code,
    }
  }

  // Secondary check against server-controlled app_metadata if present
  const activeMetaId =
    authUser.app_metadata && typeof authUser.app_metadata.active_invitation_id === 'string'
      ? authUser.app_metadata.active_invitation_id
      : null
  if (requestedInvitationId && activeMetaId && activeMetaId !== requestedInvitationId) {
    return {
      error: 'This invitation link has been superseded by a newer invitation.',
      status: 410 as const,
      code: 'superseded' as const,
    }
  }

  return {
    admin,
    authUser,
    profile,
    invitation: validation.invitation,
    now,
  }
}

export async function GET(request: NextRequest) {
  const rawId = request.nextUrl.searchParams.get('invitation_id')
  const requestedInvitationId = rawId && z.uuid().safeParse(rawId).success ? rawId : null

  const ctx = await loadAuthenticatedInvitationContext(requestedInvitationId)
  if ('error' in ctx) {
    return NextResponse.json(
      { valid: false, code: 'code' in ctx ? ctx.code : 'invalid', error: ctx.error },
      { status: ctx.status },
    )
  }

  return NextResponse.json({
    valid: true,
    email: ctx.profile.email,
    full_name: ctx.profile.full_name,
    invitation_id: ctx.invitation.id,
    expires_at: ctx.invitation.expires_at,
  })
}

export async function POST(request: NextRequest) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const parsed = acceptSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message || 'Invalid password details' },
      { status: 400 },
    )
  }

  const ctx = await loadAuthenticatedInvitationContext(parsed.data.invitationId ?? null)
  if ('error' in ctx) {
    return NextResponse.json(
      { error: ctx.error, code: 'code' in ctx ? ctx.code : 'invalid' },
      { status: ctx.status },
    )
  }

  const { admin, authUser, profile, invitation, now } = ctx
  const acceptedAt = now.toISOString()
  const today = acceptedAt.slice(0, 10)

  // 1. Set the developer's password in Supabase Auth first; do not activate until this succeeds.
  const { error: passwordError } = await admin.auth.admin.updateUserById(authUser.id, {
    password: parsed.data.password,
    email_confirm: true,
    ban_duration: 'none',
    app_metadata: { active_invitation_id: null },
    user_metadata: { activation_email: false },
  })
  if (passwordError) {
    return NextResponse.json({ error: passwordError.message }, { status: 400 })
  }

  // 2. Mark invitation as ACCEPTED
  const { error: invUpdateError } = await admin
    .from('developer_invitations')
    .update({
      status: 'ACCEPTED',
      accepted_at: acceptedAt,
    })
    .eq('id', invitation.id)
    .eq('status', 'PENDING')

  if (invUpdateError) {
    return NextResponse.json(
      { error: formatDatabaseError(invUpdateError) },
      { status: databaseErrorStatus(invUpdateError, 500) },
    )
  }

  // 3. Activate the Developer profile ONLY after password setup & invitation acceptance succeed
  const { error: profileUpdateError } = await admin
    .from('profiles')
    .update({
      status: 'ACTIVE',
      joined_on: profile.joined_on || today,
    })
    .eq('id', authUser.id)
    .eq('role', 'DEVELOPER')

  if (profileUpdateError) {
    return NextResponse.json(
      { error: formatDatabaseError(profileUpdateError) },
      { status: databaseErrorStatus(profileUpdateError, 500) },
    )
  }

  // 4. Record audit trail & notify active admins (never log tokens or passwords)
  await Promise.all([
    logInvitationActivity(admin, {
      actorId: authUser.id,
      action: 'Invitation accepted',
      developerId: authUser.id,
      details: {
        invitation_id: invitation.id,
        email: invitation.email,
        accepted_at: acceptedAt,
      },
    }),
    logInvitationActivity(admin, {
      actorId: authUser.id,
      action: 'Developer activated',
      developerId: authUser.id,
      details: {
        email: invitation.email,
        activated_via: 'invitation',
      },
    }),
    notifyActiveAdmins(admin, {
      title: 'Developer activated',
      message: `${profile.full_name || invitation.email} accepted their invitation and activated their DevFlow account.`,
      type: 'success',
    }),
  ])

  return NextResponse.json({
    ok: true,
    email: String(authUser.email || profile.email),
    redirectTo: '/developer/dashboard',
  })
}
