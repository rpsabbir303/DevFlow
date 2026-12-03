/**
 * Helpers for Supabase Auth email-link callbacks (browser side).
 *
 * Admin-generated invitations / recovery emails use Supabase's implicit flow and return the
 * session in the URL hash (#access_token=...&refresh_token=...). The app's browser client is
 * PKCE-based and ignores that hash, so the session is established explicitly here.
 */

type SessionSetter = {
  auth: {
    setSession(tokens: { access_token: string; refresh_token: string }): Promise<{ error: { message: string } | null }>
  }
}

type ParamReader = { get(name: string): string | null }

export function hasImplicitSessionTokens(hash: ParamReader): boolean {
  return Boolean(hash.get('access_token') && hash.get('refresh_token'))
}

/**
 * Establishes a session from implicit-flow hash params.
 * Returns true when a session was set, false when the hash carried no tokens.
 * Throws on a rejected/expired token so callers can show a friendly message.
 */
export async function establishSessionFromHash(db: SessionSetter, hash: ParamReader): Promise<boolean> {
  const accessToken = hash.get('access_token')
  const refreshToken = hash.get('refresh_token')
  if (!accessToken || !refreshToken) return false
  const { error } = await db.auth.setSession({ access_token: accessToken, refresh_token: refreshToken })
  if (error) throw new Error(error.message)
  return true
}
