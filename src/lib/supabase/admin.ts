import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { normalizeSupabaseUrl } from './project-url'

export function supabaseAdmin(): SupabaseClient | null {
  if (typeof window !== 'undefined') {
    throw new Error('supabaseAdmin() must only be called on the server.')
  }
  let url = ''
  try {
    url = normalizeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL)
  } catch {
    url = ''
  }
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!url || !key) return null
  return createClient(url, key, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  })
}
