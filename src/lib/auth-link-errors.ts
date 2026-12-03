/**
 * Maps Supabase Auth email-link failures (returned in the redirect query string
 * or hash) to friendly, non-technical messages. Pure and server/client safe.
 */

export type AuthLinkErrorKind = 'expired' | 'invalid'

export interface AuthLinkError {
  kind: AuthLinkErrorKind
  message: string
}

export const EXPIRED_INVITATION_MESSAGE =
  'This invitation link is invalid or has expired. Ask an administrator to resend your invitation.'

export const EXPIRED_RECOVERY_MESSAGE = 'This password reset link is invalid or has expired. Request a new reset link.'

type ParamReader = { get(name: string): string | null }

export function readAuthLinkError(...sources: ParamReader[]): {
  error: string | null
  errorCode: string | null
  errorDescription: string | null
} {
  const read = (name: string) => {
    for (const source of sources) {
      const value = source.get(name)
      if (value) return value
    }
    return null
  }
  return { error: read('error'), errorCode: read('error_code'), errorDescription: read('error_description') }
}

export function describeAuthLinkError(
  input: { error?: string | null; errorCode?: string | null; errorDescription?: string | null },
  purpose: 'invitation' | 'recovery' = 'invitation',
): AuthLinkError | null {
  const error = input.error?.trim()
  const code = input.errorCode?.trim()
  const description = input.errorDescription?.trim()
  if (!error && !code && !description) return null

  const expiredOrInvalid =
    code === 'otp_expired' ||
    code === 'flow_state_expired' ||
    code === 'bad_oauth_callback' ||
    error === 'access_denied' ||
    /expired|invalid/i.test(description || '')

  const message = purpose === 'invitation' ? EXPIRED_INVITATION_MESSAGE : EXPIRED_RECOVERY_MESSAGE
  if (expiredOrInvalid) return { kind: 'expired', message }
  return { kind: 'invalid', message: description || message }
}
