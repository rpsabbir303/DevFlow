import { cache } from 'react'
import { cookies } from 'next/headers'
import { createServerClient, type CookieOptions } from '@supabase/ssr'
import { isSupabaseConfigured } from '../config'
import { normalizeSupabaseUrl } from './project-url'

export const configured = isSupabaseConfigured()

export const supabaseServer = cache(async () => {
  if (!isSupabaseConfigured()) return null
  const cookieStore = await cookies()
  return createServerClient(normalizeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL), process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!.trim(), {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (items: { name: string; value: string; options: CookieOptions }[]) => {
        try {
          items.forEach(({ name, value, options }) => cookieStore.set(name, value, options))
        } catch {
          /* Server Component: proxy middleware refreshes cookies. */
        }
      },
    },
  })
})
