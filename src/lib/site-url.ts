/**
 * Canonical application URL resolution for Supabase Auth redirects
 * (developer invitations and password recovery).
 *
 * Rules:
 *  - NEXT_PUBLIC_SITE_URL is the single source of truth. It must be a bare origin
 *    (https://host, or http://localhost[:port] for local development only).
 *  - On Vercel the request Host header is never trusted for auth redirects; when
 *    NEXT_PUBLIC_SITE_URL is missing we fall back to VERCEL_PROJECT_PRODUCTION_URL.
 *  - A localhost origin is only ever used when running locally (not on Vercel).
 */

export class SiteUrlConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SiteUrlConfigError'
  }
}

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

export function isLocalHostname(hostname: string): boolean {
  return LOCAL_HOSTNAMES.has(hostname.toLowerCase())
}

/**
 * Validates a bare origin. Returns the normalized origin or null when invalid.
 * https is always allowed; http is allowed only for local hostnames.
 */
export function parseSiteOrigin(raw: string | undefined | null): string | null {
  const value = raw?.trim()
  if (!value) return null
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  if (url.username || url.password) return null
  if (url.search || url.hash) return null
  if (url.pathname !== '/' && url.pathname !== '') return null
  if (url.protocol === 'https:') return url.origin
  if (url.protocol === 'http:' && isLocalHostname(url.hostname)) return url.origin
  return null
}

type EnvLike = Record<string, string | undefined>

function isHostedOnVercel(env: EnvLike): boolean {
  return Boolean(env.VERCEL || env.VERCEL_ENV)
}

/**
 * Server-side origin used to build Supabase Auth redirect URLs.
 * `requestOrigin` is only honoured for local development (never on Vercel).
 */
export function resolveAppOrigin(requestOrigin?: string | null, env: EnvLike = process.env): string {
  const rawCanonical = env.NEXT_PUBLIC_SITE_URL?.trim()
  if (rawCanonical) {
    const canonical = parseSiteOrigin(rawCanonical)
    if (!canonical) {
      throw new SiteUrlConfigError(
        'NEXT_PUBLIC_SITE_URL must be a bare origin such as https://devflow-eight-umber.vercel.app (no path, query or credentials).',
      )
    }
    if (isHostedOnVercel(env) && isLocalHostname(new URL(canonical).hostname)) {
      throw new SiteUrlConfigError('NEXT_PUBLIC_SITE_URL must not point to localhost on a Vercel deployment.')
    }
    return canonical
  }

  if (isHostedOnVercel(env)) {
    const productionHost = env.VERCEL_PROJECT_PRODUCTION_URL?.trim()
    const fromVercel = productionHost ? parseSiteOrigin(`https://${productionHost}`) : null
    if (fromVercel) return fromVercel
    throw new SiteUrlConfigError(
      'NEXT_PUBLIC_SITE_URL is not configured. Set it to the production application URL before sending invitations.',
    )
  }

  const local = parseSiteOrigin(requestOrigin)
  if (local && isLocalHostname(new URL(local).hostname)) return local

  throw new SiteUrlConfigError(
    'NEXT_PUBLIC_SITE_URL is not configured. Set it (for local development use http://localhost:3000).',
  )
}

/**
 * Browser-side origin for Supabase Auth redirects (password recovery).
 * Must reference process.env.NEXT_PUBLIC_SITE_URL literally so Next.js inlines it.
 */
export function resolveBrowserOrigin(browserOrigin: string): string {
  const canonical = parseSiteOrigin(process.env.NEXT_PUBLIC_SITE_URL)
  return canonical ?? browserOrigin.replace(/\/+$/, '')
}

export function buildAcceptInvitationUrl(origin: string, invitationId: string): string {
  return `${origin.replace(/\/+$/, '')}/accept-invitation?invitation_id=${encodeURIComponent(invitationId)}`
}

export function buildResetPasswordUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/reset-password`
}
