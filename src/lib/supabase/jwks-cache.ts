export interface CachedJwk {
  kty: 'RSA' | 'EC' | 'oct' | (string & {})
  key_ops: string[]
  alg?: string
  kid?: string
  [key: string]: unknown
}

export interface CachedJwksPayload {
  keys: CachedJwk[]
}

interface CachedJwksEntry extends CachedJwksPayload {
  expiresAt: number
}

const JWKS_CACHE_TTL_MS = 10 * 60 * 1000
const jwksCache = new Map<string, CachedJwksEntry>()
const inflightRequests = new Map<string, Promise<CachedJwksPayload | undefined>>()

export async function getCachedJwks(
  supabaseUrl: string,
  anonKey?: string,
): Promise<CachedJwksPayload | undefined> {
  if (!supabaseUrl) return undefined
  const cached = jwksCache.get(supabaseUrl)
  const now = Date.now()
  if (cached && cached.expiresAt > now && cached.keys.length > 0) {
    return { keys: cached.keys }
  }

  const existing = inflightRequests.get(supabaseUrl)
  if (existing) return existing

  const promise = (async () => {
    try {
      const headers: Record<string, string> = {}
      if (anonKey) headers.apikey = anonKey
      const res = await fetch(`${supabaseUrl}/auth/v1/.well-known/jwks.json`, {
        headers,
        cache: 'no-store',
        signal: AbortSignal.timeout(3000),
      })
      if (!res.ok) return undefined
      const payload = (await res.json()) as { keys?: CachedJwk[] }
      if (!Array.isArray(payload.keys) || payload.keys.length === 0) return undefined
      jwksCache.set(supabaseUrl, {
        keys: payload.keys,
        expiresAt: Date.now() + JWKS_CACHE_TTL_MS,
      })
      return { keys: payload.keys }
    } catch {
      return undefined
    } finally {
      inflightRequests.delete(supabaseUrl)
    }
  })()

  inflightRequests.set(supabaseUrl, promise)
  return promise
}
