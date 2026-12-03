import type { SupabaseClient } from '@supabase/supabase-js'

export type DeveloperLifecycleStatus = 'PENDING' | 'ACTIVE' | 'EXPIRED' | 'CANCELLED' | 'INACTIVE'
export type InvitationRecordStatus = 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'CANCELLED' | 'SUPERSEDED'

export interface DeveloperInvitation {
  id: string
  developer_id: string
  email: string
  full_name: string
  status: InvitationRecordStatus
  invited_by: string | null
  invited_at: string
  expires_at: string
  accepted_at: string | null
  cancelled_at: string | null
  cancelled_by: string | null
  superseded_at: string | null
  superseded_by_invitation_id: string | null
  created_at: string
}

export const DEFAULT_INVITATION_EXPIRY_HOURS = 24
export const RESEND_COOLDOWN_SECONDS = 60
export const CANCELLED_BAN_DURATION = '876000h'

export function normalizeInviteEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function getInvitationExpiryHours(): number {
  const raw = Number(process.env.INVITATION_EXPIRY_HOURS)
  if (Number.isFinite(raw) && raw >= 1 && raw <= 168) {
    return Math.floor(raw)
  }
  return DEFAULT_INVITATION_EXPIRY_HOURS
}

export function computeInvitationExpiry(invitedAt = new Date(), hours = getInvitationExpiryHours()): string {
  return new Date(invitedAt.getTime() + hours * 60 * 60 * 1000).toISOString()
}

export function isInvitationExpired(
  invitation: Pick<DeveloperInvitation, 'status' | 'expires_at'>,
  now = new Date(),
): boolean {
  if (invitation.status === 'EXPIRED') return true
  if (invitation.status !== 'PENDING') return false
  const expiresMs = Date.parse(invitation.expires_at)
  if (!Number.isFinite(expiresMs)) return true
  return expiresMs <= now.getTime()
}

export function resolveEffectiveInvitationStatus(
  invitation: Pick<DeveloperInvitation, 'status' | 'expires_at'>,
  now = new Date(),
): InvitationRecordStatus {
  if (invitation.status === 'PENDING' && isInvitationExpired(invitation, now)) {
    return 'EXPIRED'
  }
  return invitation.status
}

export function resolveEffectiveDeveloperStatus(
  profileStatus: string,
  latestInvitation?: Pick<DeveloperInvitation, 'status' | 'expires_at'> | null,
  now = new Date(),
): DeveloperLifecycleStatus {
  if (profileStatus === 'ACTIVE') return 'ACTIVE'
  if (profileStatus === 'INACTIVE') return 'INACTIVE'
  if (profileStatus === 'CANCELLED') return 'CANCELLED'
  if (profileStatus === 'PENDING') {
    if (latestInvitation) {
      const effectiveInvite = resolveEffectiveInvitationStatus(latestInvitation, now)
      if (effectiveInvite === 'EXPIRED') return 'EXPIRED'
      if (effectiveInvite === 'CANCELLED') return 'CANCELLED'
    }
    return 'PENDING'
  }
  return 'INACTIVE'
}

export function canResendInvitation(
  profileStatus: string,
  latestInvitation?: Pick<DeveloperInvitation, 'status' | 'invited_at' | 'expires_at'> | null,
  now = new Date(),
): { allowed: boolean; retryAfterSeconds?: number; reason?: string } {
  if (profileStatus === 'ACTIVE') {
    return { allowed: false, reason: 'This developer account is already active.' }
  }
  if (profileStatus === 'INACTIVE') {
    return { allowed: false, reason: 'Inactive accounts must be reactivated instead of re-invited.' }
  }
  if (profileStatus === 'CANCELLED') {
    return { allowed: false, reason: 'Cancelled invitations cannot be resent. Create a fresh invitation instead.' }
  }
  if (profileStatus !== 'PENDING') {
    return { allowed: false, reason: 'Only pending or expired invitations can be resent.' }
  }
  if (latestInvitation && latestInvitation.status === 'PENDING' && !isInvitationExpired(latestInvitation, now)) {
    const invitedMs = Date.parse(latestInvitation.invited_at)
    if (Number.isFinite(invitedMs)) {
      const elapsedSeconds = Math.floor((now.getTime() - invitedMs) / 1000)
      if (elapsedSeconds < RESEND_COOLDOWN_SECONDS) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, RESEND_COOLDOWN_SECONDS - elapsedSeconds),
          reason: `Please wait ${Math.max(1, RESEND_COOLDOWN_SECONDS - elapsedSeconds)} seconds before resending this invitation.`,
        }
      }
    }
  }
  return { allowed: true }
}

export function canCancelInvitation(
  profileStatus: string,
  latestInvitation?: Pick<DeveloperInvitation, 'status' | 'expires_at'> | null,
): { allowed: boolean; reason?: string } {
  if (profileStatus === 'ACTIVE') {
    return { allowed: false, reason: 'Active developer accounts cannot be cancelled. Deactivate the account instead.' }
  }
  if (profileStatus === 'INACTIVE') {
    return { allowed: false, reason: 'Deactivated developer accounts cannot be cancelled.' }
  }
  if (profileStatus === 'CANCELLED' || latestInvitation?.status === 'CANCELLED') {
    return { allowed: false, reason: 'This invitation has already been cancelled.' }
  }
  if (profileStatus !== 'PENDING') {
    return { allowed: false, reason: 'Only unaccepted invitations can be cancelled.' }
  }
  return { allowed: true }
}

export type AcceptanceValidationResult =
  | { valid: true; invitation: DeveloperInvitation }
  | {
      valid: false
      code:
        | 'invalid_role'
        | 'already_active'
        | 'cancelled'
        | 'not_pending'
        | 'missing_invitation'
        | 'superseded'
        | 'expired'
        | 'email_mismatch'
      message: string
      httpStatus: number
    }

export function validateInvitationAcceptance(params: {
  profileStatus: string
  profileRole: string
  userEmail: string
  requestedInvitationId?: string | null
  latestInvitation: DeveloperInvitation | null
  now?: Date
}): AcceptanceValidationResult {
  const { profileStatus, profileRole, userEmail, requestedInvitationId, latestInvitation, now = new Date() } = params

  if (profileRole !== 'DEVELOPER') {
    return {
      valid: false,
      code: 'invalid_role',
      message: 'This invitation is not valid for this account role.',
      httpStatus: 403,
    }
  }

  if (profileStatus === 'ACTIVE') {
    return {
      valid: false,
      code: 'already_active',
      message: 'This developer account is already active. Please sign in with your password.',
      httpStatus: 409,
    }
  }

  if (profileStatus === 'CANCELLED') {
    return {
      valid: false,
      code: 'cancelled',
      message: 'This invitation has been cancelled by an administrator.',
      httpStatus: 410,
    }
  }

  if (profileStatus !== 'PENDING') {
    return {
      valid: false,
      code: 'not_pending',
      message: 'This account is not eligible for invitation activation.',
      httpStatus: 403,
    }
  }

  if (!latestInvitation) {
    return {
      valid: false,
      code: 'missing_invitation',
      message: 'No active invitation was found for this account. Contact an administrator.',
      httpStatus: 404,
    }
  }

  if (latestInvitation.status === 'CANCELLED') {
    return {
      valid: false,
      code: 'cancelled',
      message: 'This invitation has been cancelled by an administrator.',
      httpStatus: 410,
    }
  }

  if (requestedInvitationId && latestInvitation.id !== requestedInvitationId) {
    return {
      valid: false,
      code: 'superseded',
      message: 'This invitation link has been replaced by a newer invitation. Please use the latest email link.',
      httpStatus: 410,
    }
  }

  if (latestInvitation.status === 'SUPERSEDED') {
    return {
      valid: false,
      code: 'superseded',
      message: 'This invitation link has been replaced by a newer invitation. Please use the latest email link.',
      httpStatus: 410,
    }
  }

  if (latestInvitation.status === 'ACCEPTED') {
    return {
      valid: false,
      code: 'already_active',
      message: 'This invitation has already been accepted. Please sign in with your password.',
      httpStatus: 409,
    }
  }

  if (isInvitationExpired(latestInvitation, now)) {
    return {
      valid: false,
      code: 'expired',
      message: 'This invitation has expired. Ask your administrator to resend a new invitation.',
      httpStatus: 410,
    }
  }

  if (normalizeInviteEmail(userEmail) !== normalizeInviteEmail(latestInvitation.email)) {
    return {
      valid: false,
      code: 'email_mismatch',
      message: 'This invitation does not match your authenticated email address.',
      httpStatus: 403,
    }
  }

  return { valid: true, invitation: latestInvitation }
}

export function buildAcceptInvitationUrl(origin: string, invitationId: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '')
  return `${cleanOrigin}/accept-invitation?invitation_id=${encodeURIComponent(invitationId)}`
}

const SENSITIVE_DETAIL_KEYS = new Set(['token', 'token_hash', 'access_token', 'refresh_token', 'password', 'secret', 'code'])

export function sanitizeActivityDetails(details?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!details) return undefined
  const clean: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(details)) {
    if (SENSITIVE_DETAIL_KEYS.has(key.toLowerCase())) continue
    if (value !== undefined) clean[key] = value
  }
  return Object.keys(clean).length > 0 ? clean : undefined
}

export async function logInvitationActivity(
  admin: SupabaseClient,
  params: {
    actorId: string | null
    action: string
    developerId: string
    details?: Record<string, unknown>
  },
): Promise<void> {
  const details = sanitizeActivityDetails(params.details)
  await admin.from('activity_logs').insert({
    actor_id: params.actorId,
    action: params.action,
    entity_type: 'DeveloperInvitation',
    entity_id: params.developerId,
    details: details ?? null,
  })
}

export async function notifyActiveAdmins(
  admin: SupabaseClient,
  params: { title: string; message: string; type?: string },
): Promise<void> {
  const { data: admins } = await admin
    .from('profiles')
    .select('id')
    .eq('role', 'ADMIN')
    .eq('status', 'ACTIVE')
  if (!admins?.length) return
  await admin.from('notifications').insert(
    admins.map(item => ({
      user_id: item.id,
      title: params.title,
      message: params.message,
      type: params.type || 'info',
    })),
  )
}

export async function markExpiredPendingInvitations(
  admin: SupabaseClient,
  developerId: string,
  now = new Date(),
): Promise<boolean> {
  const { data: expiredRows } = await admin
    .from('developer_invitations')
    .update({ status: 'EXPIRED' })
    .eq('developer_id', developerId)
    .eq('status', 'PENDING')
    .lte('expires_at', now.toISOString())
    .select('id, email')

  if (expiredRows && expiredRows.length > 0) {
    await logInvitationActivity(admin, {
      actorId: null,
      action: 'Invitation expired',
      developerId,
      details: {
        invitation_id: expiredRows[0].id,
        email: expiredRows[0].email,
      },
    })
    return true
  }
  return false
}

export async function deliverSupabaseInvitationEmail(
  admin: SupabaseClient,
  params: {
    email: string
    fullName: string
    invitationId: string
    redirectTo: string
    existingUserId?: string
  },
): Promise<{ ok: true; userId: string; method: 'inviteUserByEmail' | 'resetPasswordForEmail' } | { ok: false; error: string; status: number }> {
  const { email, fullName, invitationId, redirectTo, existingUserId } = params

  if (existingUserId) {
    // Ensure previously cancelled/banned user is unbanned and tracks the latest invitation ID
    const { error: unbanError } = await admin.auth.admin.updateUserById(existingUserId, {
      ban_duration: 'none',
      user_metadata: { full_name: fullName, invited: true },
      app_metadata: { active_invitation_id: invitationId },
    })
    if (unbanError) {
      return { ok: false, error: unbanError.message, status: 500 }
    }
  }

  const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
    data: { full_name: fullName, invited: true },
    redirectTo,
  })

  if (!error && data.user) {
    await admin.auth.admin.updateUserById(data.user.id, {
      app_metadata: { active_invitation_id: invitationId },
    })
    return { ok: true, userId: data.user.id, method: 'inviteUserByEmail' }
  }

  const isRateLimit = error?.status === 429 || /rate limit|too many requests/i.test(error?.message || '')
  if (isRateLimit) {
    return {
      ok: false,
      error: 'Email rate limit reached. Wait a moment or configure Custom SMTP in Supabase.',
      status: 429,
    }
  }

  const isAlreadyRegistered = error?.code === 'email_exists' || /already (been )?registered/i.test(error?.message || '')
  if (isAlreadyRegistered && existingUserId) {
    // Supabase Auth already holds this unactivated user (e.g. resend or re-invite after cancel).
    // Dispatch a fresh one-time email link pointing to /accept-invitation?invitation_id=<newId>.
    const { error: fallbackError } = await admin.auth.resetPasswordForEmail(email, {
      redirectTo,
    })
    if (fallbackError) {
      const fallbackRateLimit = fallbackError.status === 429 || /rate limit|too many requests/i.test(fallbackError.message)
      return {
        ok: false,
        error: fallbackRateLimit
          ? 'Email rate limit reached. Wait a moment or configure Custom SMTP in Supabase.'
          : fallbackError.message,
        status: fallbackRateLimit ? 429 : 400,
      }
    }
    return { ok: true, userId: existingUserId, method: 'resetPasswordForEmail' }
  }

  return {
    ok: false,
    error: error?.message || 'Unable to send invitation email.',
    status: isAlreadyRegistered ? 409 : 400,
  }
}
