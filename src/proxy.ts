import { NextRequest, NextResponse } from 'next/server'
import { createServerClient, type CookieOptions } from '@supabase/ssr'
import { normalizeSupabaseUrl } from '@/lib/supabase/project-url'

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request })
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim()
  let url = ''
  try {
    url = normalizeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL)
  } catch {
    return response
  }
  if (!key) return response
  const db = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (items: { name: string; value: string; options: CookieOptions }[]) => {
        items.forEach(({ name, value }) => request.cookies.set(name, value))
        response = NextResponse.next({ request })
        items.forEach(({ name, value, options }) => response.cookies.set(name, value, options))
      },
    },
  })
  await db.auth.getUser()
  return response
}

export const config = {
  matcher: ['/', '/admin/:path*', '/developer/:path*', '/login', '/forgot-password', '/reset-password', '/accept-invitation'],
}
