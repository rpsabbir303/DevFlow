const generatedServicePaths = ['/rest/v1', '/auth/v1', '/storage/v1', '/realtime/v1', '/functions/v1']

export function normalizeSupabaseUrl(value: string | undefined): string {
  const trimmed = value?.trim().replace(/^['"]|['"]$/g, '') ?? ''
  if (!trimmed) throw new Error('Supabase is not configured. Add NEXT_PUBLIC_SUPABASE_URL in .env.local.')
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error('NEXT_PUBLIC_SUPABASE_URL is not a valid URL. Copy the Project URL from the Supabase Connect dialog.')
  }
  if (parsed.protocol !== 'https:') throw new Error('NEXT_PUBLIC_SUPABASE_URL must begin with https://.')
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('NEXT_PUBLIC_SUPABASE_URL must contain only the project origin, without a query, hash, or embedded key.')
  }
  let path = parsed.pathname.replace(/\/+$/, '')
  for (const suffix of generatedServicePaths) {
    if (path === suffix) {
      path = ''
      break
    }
  }
  if (path) {
    throw new Error('NEXT_PUBLIC_SUPABASE_URL must be the Project URL only, with nothing after the host. In Supabase, click Connect and copy Project URL. Do not copy the REST endpoint ending in /rest/v1/.')
  }
  return parsed.origin
}
