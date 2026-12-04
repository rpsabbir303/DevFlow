import { NextRequest, NextResponse } from 'next/server'
import { createServerClient, type CookieOptions } from '@supabase/ssr'
import { isDemoMode } from '@/lib/config'
import { getCachedJwks } from '@/lib/supabase/jwks-cache'
import { normalizeSupabaseUrl } from '@/lib/supabase/project-url'

export async function proxy(request: NextRequest) {
  let response = NextResponse.next({ request })
  const pathname = request.nextUrl.pathname
  const protectedPath = pathname.startsWith('/admin') || pathname.startsWith('/developer')

  if (isDemoMode()) return response

  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim()
  let url = ''
  try {
    url = normalizeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL)
  } catch {
    return response
  }
  if (!key) return response

  const hasAuthCookie = request.cookies.getAll().some(cookie => cookie.name.startsWith('sb-'))
  if (!hasAuthCookie) {
    if (protectedPath) {
      return NextResponse.redirect(new URL('/login', request.url))
    }
    return response
  }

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

  const jwks = await getCachedJwks(url, key)
  const { data, error } = await db.auth.getClaims(undefined, jwks ? { jwks } : undefined)
  if ((error || !data?.claims?.sub) && protectedPath) {
    return NextResponse.redirect(new URL('/login', request.url))
  }
  return response
}

export const config = {
  matcher: [
    {
      source: '/',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
    {
      source: '/admin/:path*',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
    {
      source: '/developer/:path*',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
    {
      source: '/login',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
    {
      source: '/forgot-password',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
    {
      source: '/reset-password',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
    {
      source: '/accept-invitation',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
}
