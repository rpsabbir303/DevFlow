/**
 * Helpers for Supabase Auth email-link callbacks (browser side).
 *
 * Supports all three Supabase Auth callback modes:
 *  1. Token hash query params (`?token_hash=...&type=invite|recovery|email`)
 *  2. PKCE authorization code (`?code=...`), safely avoiding a double-exchange race
 *     when `@supabase/ssr`'s `detectSessionInUrl: true` has already exchanged the code
 *  3. Implicit-flow URL hash tokens (`#access_token=...&refresh_token=...`), which
 *     admin-generated invitations and server-dispatched recovery emails return and
 *     which a PKCE-configured browser client does not consume automatically
 */

export type AuthCallbackClient = {
  auth: {
    getSession(): Promise<{ data: { session: unknown | null }; error?: { message: string } | null }>
    verifyOtp(params: {
      token_hash: string
      type: 'invite' | 'recovery' | 'email'
    }): Promise<{ error: { message: string } | null }>
    exchangeCodeForSession(code: string): Promise<{ error: { message: string } | null }>
    setSession(tokens: {
      access_token: string
      refresh_token: string
    }): Promise<{ error: { message: string } | null }>
  }
}

type SessionSetter = {
  auth: Pick<AuthCallbackClient['auth'], 'setSession'>
}

type ParamReader = { get(name: string): string | null }

export type AuthCallbackMethod = 'token_hash' | 'pkce_code' | 'implicit_hash' | 'existing_session' | 'none'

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

const VALID_OTP_TYPES = new Set(['invite', 'recovery', 'email'])

/**
 * Establishes and returns a Supabase browser session from any supported email-link callback.
 */
export async function establishAuthCallbackSession(
  db: AuthCallbackClient,
  search: ParamReader,
  hash: ParamReader,
): Promise<{ session: unknown | null; method: AuthCallbackMethod }> {
  const tokenHash = search.get('token_hash')
  const rawOtpType = search.get('type')
  const otpType =
    rawOtpType && VALID_OTP_TYPES.has(rawOtpType) ? (rawOtpType as 'invite' | 'recovery' | 'email') : null
  const authCode = search.get('code')

  if (tokenHash && otpType) {
    const { error } = await db.auth.verifyOtp({ token_hash: tokenHash, type: otpType })
    if (error) throw new Error(error.message)
    const { data, error: sessionError } = await db.auth.getSession()
    if (sessionError) throw new Error(sessionError.message)
    return { session: data.session, method: 'token_hash' }
  }

  if (authCode) {
    // Wait for @supabase/ssr's internal detectSessionInUrl initialization first; if it
    // already exchanged the single-use PKCE code, avoid a redundant second exchange.
    const initial = await db.auth.getSession()
    if (initial.data.session) {
      return { session: initial.data.session, method: 'pkce_code' }
    }
    const { error: codeError } = await db.auth.exchangeCodeForSession(authCode)
    const after = await db.auth.getSession()
    if (after.data.session) {
      return { session: after.data.session, method: 'pkce_code' }
    }
    if (codeError) throw new Error(codeError.message)
    if (after.error) throw new Error(after.error.message)
    return { session: null, method: 'pkce_code' }
  }

  if (hasImplicitSessionTokens(hash)) {
    await establishSessionFromHash(db, hash)
    const { data, error: sessionError } = await db.auth.getSession()
    if (sessionError) throw new Error(sessionError.message)
    return { session: data.session, method: 'implicit_hash' }
  }

  const { data, error: sessionError } = await db.auth.getSession()
  if (sessionError) throw new Error(sessionError.message)
  return { session: data.session, method: data.session ? 'existing_session' : 'none' }
}
