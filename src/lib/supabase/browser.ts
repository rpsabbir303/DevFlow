'use client'
import { createBrowserClient } from '@supabase/ssr'
import { normalizeSupabaseUrl } from './project-url'

export function supabaseBrowser() {
  const url = normalizeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL)
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim()
  if (!key) throw new Error('Supabase is not configured. Add NEXT_PUBLIC_SUPABASE_ANON_KEY in .env.local.')
  return createBrowserClient(url, key)
}
