import { describe, expect, it } from 'vitest'
import {
  buildAcceptInvitationUrl,
  buildResetPasswordUrl,
  parseSiteOrigin,
  resolveAppOrigin,
  SiteUrlConfigError,
} from '@/lib/site-url'
import { describeAuthLinkError, readAuthLinkError } from '@/lib/auth-link-errors'

const PROD = 'https://devflow-eight-umber.vercel.app'
const INVITATION_ID = '33333333-3333-4333-8333-333333333333'

describe('parseSiteOrigin', () => {
  it('accepts bare https origins and normalizes trailing slashes', () => {
    expect(parseSiteOrigin(PROD)).toBe(PROD)
    expect(parseSiteOrigin(`${PROD}/`)).toBe(PROD)
  })

  it('accepts http only for local hostnames', () => {
    expect(parseSiteOrigin('http://localhost:3000')).toBe('http://localhost:3000')
    expect(parseSiteOrigin('http://127.0.0.1:3000')).toBe('http://127.0.0.1:3000')
    expect(parseSiteOrigin('http://devflow-eight-umber.vercel.app')).toBeNull()
  })

  it('rejects paths, queries, hashes, credentials and garbage', () => {
    for (const bad of [
      `${PROD}/accept-invitation`,
      `${PROD}?x=1`,
      `${PROD}#frag`,
      'https://user:pw@devflow-eight-umber.vercel.app',
      'javascript:alert(1)',
      'not a url',
      '',
      undefined,
    ]) {
      expect(parseSiteOrigin(bad)).toBeNull()
    }
  })
})

describe('resolveAppOrigin', () => {
  it('production redirect: uses the canonical URL and ignores request, preview, and temporary deployment origins', () => {
    const env = {
      NEXT_PUBLIC_SITE_URL: PROD,
      VERCEL: '1',
      VERCEL_ENV: 'production',
      VERCEL_URL: 'devflow-4k44c4iu2-rpsabbirahmed-gmailcoms-projects.vercel.app',
      VERCEL_PROJECT_PRODUCTION_URL: 'devflow-five-tau.vercel.app',
    }
    expect(resolveAppOrigin('http://localhost:3000', env)).toBe(PROD)
    expect(resolveAppOrigin('https://devflow-4k44c4iu2-rpsabbirahmed-gmailcoms-projects.vercel.app', env)).toBe(PROD)
    expect(resolveAppOrigin('https://devflow-five-tau.vercel.app', env)).toBe(PROD)
    expect(resolveAppOrigin('https://attacker.example', env)).toBe(PROD)
    expect(buildAcceptInvitationUrl(resolveAppOrigin(null, env), INVITATION_ID)).toBe(
      `${PROD}/accept-invitation?invitation_id=${INVITATION_ID}`,
    )
    expect(buildResetPasswordUrl(resolveAppOrigin(null, env))).toBe(`${PROD}/reset-password`)
  })

  it('falls back to VERCEL_PROJECT_PRODUCTION_URL on Vercel, never the request origin', () => {
    const env = { VERCEL: '1', VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'devflow-eight-umber.vercel.app' }
    expect(resolveAppOrigin('http://localhost:3000', env)).toBe(PROD)
  })

  it('fails closed on Vercel when no canonical URL can be determined', () => {
    expect(() => resolveAppOrigin('http://localhost:3000', { VERCEL: '1', VERCEL_ENV: 'production' })).toThrow(
      SiteUrlConfigError,
    )
  })

  it('refuses a localhost canonical URL on Vercel', () => {
    expect(() =>
      resolveAppOrigin(null, { NEXT_PUBLIC_SITE_URL: 'http://localhost:3000', VERCEL: '1', VERCEL_ENV: 'production' }),
    ).toThrow(SiteUrlConfigError)
  })

  it('throws on a malformed NEXT_PUBLIC_SITE_URL instead of silently falling back', () => {
    expect(() => resolveAppOrigin('http://localhost:3000', { NEXT_PUBLIC_SITE_URL: `${PROD}/login` })).toThrow(
      SiteUrlConfigError,
    )
  })

  it('local development: allows the localhost request origin when running locally', () => {
    expect(resolveAppOrigin('http://localhost:3000', {})).toBe('http://localhost:3000')
    expect(resolveAppOrigin('http://localhost:3000', { NEXT_PUBLIC_SITE_URL: 'http://localhost:3000' })).toBe(
      'http://localhost:3000',
    )
  })

  it('local development: refuses a non-local request origin without a canonical URL', () => {
    expect(() => resolveAppOrigin('https://attacker.example', {})).toThrow(SiteUrlConfigError)
    expect(() => resolveAppOrigin(null, {})).toThrow(SiteUrlConfigError)
  })
})

describe('describeAuthLinkError', () => {
  it('reports otp_expired from the query string as an expired invitation with a friendly message', () => {
    const params = new URLSearchParams('error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired')
    const result = describeAuthLinkError(readAuthLinkError(params, new URLSearchParams()))
    expect(result?.kind).toBe('expired')
    expect(result?.message).toMatch(/invitation link is invalid or has expired/i)
    expect(result?.message).not.toMatch(/otp|access_denied/i)
  })

  it('reads errors from the URL hash fragment too', () => {
    const hash = new URLSearchParams('error=access_denied&error_code=otp_expired')
    expect(describeAuthLinkError(readAuthLinkError(new URLSearchParams(), hash))?.kind).toBe('expired')
  })

  it('uses recovery wording for password reset links', () => {
    const result = describeAuthLinkError({ errorCode: 'otp_expired' }, 'recovery')
    expect(result?.message).toMatch(/password reset link/i)
  })

  it('returns null when there is no error', () => {
    expect(describeAuthLinkError(readAuthLinkError(new URLSearchParams('invitation_id=x')))).toBeNull()
  })
})
