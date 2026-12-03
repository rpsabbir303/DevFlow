import { describe, expect, it, vi } from 'vitest'
import { establishSessionFromHash, hasImplicitSessionTokens } from '@/lib/supabase/auth-callback'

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
