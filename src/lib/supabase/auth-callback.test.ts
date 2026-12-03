import { describe, expect, it, vi } from 'vitest'
import {
  establishAuthCallbackSession,
  establishSessionFromHash,
  hasImplicitSessionTokens,
  type AuthCallbackClient,
} from '@/lib/supabase/auth-callback'

function makeClient(overrides: Partial<AuthCallbackClient['auth']> = {}): AuthCallbackClient {
  return {
    auth: {
      getSession: vi.fn().mockResolvedValue({ data: { session: null }, error: null }),
      verifyOtp: vi.fn().mockResolvedValue({ error: null }),
      exchangeCodeForSession: vi.fn().mockResolvedValue({ error: null }),
      setSession: vi.fn().mockResolvedValue({ error: null }),
      ...overrides,
    },
  }
}

describe('establishSessionFromHash (implicit-flow invitation callback)', () => {
  it('sets the session from #access_token / #refresh_token', async () => {
    const setSession = vi.fn().mockResolvedValue({ error: null })
    const hash = new URLSearchParams('access_token=at&refresh_token=rt&type=invite&expires_in=3600')
    expect(hasImplicitSessionTokens(hash)).toBe(true)
    await expect(establishSessionFromHash({ auth: { setSession } }, hash)).resolves.toBe(true)
    expect(setSession).toHaveBeenCalledWith({ access_token: 'at', refresh_token: 'rt' })
  })

  it('does nothing when the hash has no tokens (e.g. error redirect or plain visit)', async () => {
    const setSession = vi.fn()
    const hash = new URLSearchParams('error=access_denied&error_code=otp_expired')
    expect(hasImplicitSessionTokens(hash)).toBe(false)
    await expect(establishSessionFromHash({ auth: { setSession } }, hash)).resolves.toBe(false)
    expect(setSession).not.toHaveBeenCalled()
  })

  it('throws when Supabase rejects the token so the page can show the expired message', async () => {
    const setSession = vi.fn().mockResolvedValue({ error: { message: 'Invalid Refresh Token' } })
    const hash = new URLSearchParams('access_token=bad&refresh_token=bad')
    await expect(establishSessionFromHash({ auth: { setSession } }, hash)).rejects.toThrow('Invalid Refresh Token')
  })
})

describe('establishAuthCallbackSession (implicit hash, PKCE ?code=, token_hash)', () => {
  it('handles implicit hash tokens (#access_token & #refresh_token)', async () => {
    const fakeSession = { user: { id: 'u1' } }
    const db = makeClient({
      getSession: vi.fn().mockResolvedValue({ data: { session: fakeSession }, error: null }),
    })
    const res = await establishAuthCallbackSession(
      db,
      new URLSearchParams('invitation_id=abc'),
      new URLSearchParams('access_token=at&refresh_token=rt&type=invite'),
    )
    expect(db.auth.setSession).toHaveBeenCalledWith({ access_token: 'at', refresh_token: 'rt' })
    expect(res).toEqual({ session: fakeSession, method: 'implicit_hash' })
  })

  it('exchanges PKCE ?code= when no session exists yet', async () => {
    const fakeSession = { user: { id: 'u2' } }
    const getSession = vi
      .fn()
      .mockResolvedValueOnce({ data: { session: null }, error: null })
      .mockResolvedValueOnce({ data: { session: fakeSession }, error: null })
    const db = makeClient({ getSession })

    const res = await establishAuthCallbackSession(
      db,
      new URLSearchParams('code=pkce-123&invitation_id=abc'),
      new URLSearchParams(),
    )
    expect(db.auth.exchangeCodeForSession).toHaveBeenCalledWith('pkce-123')
    expect(res).toEqual({ session: fakeSession, method: 'pkce_code' })
  })

  it('skips redundant PKCE exchange when detectSessionInUrl already established the session', async () => {
    const fakeSession = { user: { id: 'u3' } }
    const db = makeClient({
      getSession: vi.fn().mockResolvedValue({ data: { session: fakeSession }, error: null }),
    })
    const res = await establishAuthCallbackSession(
      db,
      new URLSearchParams('code=already-consumed'),
      new URLSearchParams(),
    )
    expect(db.auth.exchangeCodeForSession).not.toHaveBeenCalled()
    expect(res).toEqual({ session: fakeSession, method: 'pkce_code' })
  })

  it('throws when PKCE ?code= exchange fails and no session exists', async () => {
    const db = makeClient({
      exchangeCodeForSession: vi.fn().mockResolvedValue({ error: { message: 'Email link is invalid or has expired' } }),
    })
    await expect(
      establishAuthCallbackSession(db, new URLSearchParams('code=expired-code'), new URLSearchParams()),
    ).rejects.toThrow('Email link is invalid or has expired')
  })

  it('verifies ?token_hash=&type=invite OTP links', async () => {
    const fakeSession = { user: { id: 'u4' } }
    const db = makeClient({
      getSession: vi.fn().mockResolvedValue({ data: { session: fakeSession }, error: null }),
    })
    const res = await establishAuthCallbackSession(
      db,
      new URLSearchParams('token_hash=th-1&type=invite'),
      new URLSearchParams(),
    )
    expect(db.auth.verifyOtp).toHaveBeenCalledWith({ token_hash: 'th-1', type: 'invite' })
    expect(res).toEqual({ session: fakeSession, method: 'token_hash' })
  })

  it('returns session: null when no callback params or session exist', async () => {
    const db = makeClient()
    const res = await establishAuthCallbackSession(db, new URLSearchParams(), new URLSearchParams())
    expect(res).toEqual({ session: null, method: 'none' })
  })
})
