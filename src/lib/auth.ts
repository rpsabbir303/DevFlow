import { cache } from 'react'
import { redirect } from 'next/navigation'
import { isDemoMode } from './config'
import { getCachedJwks } from './supabase/jwks-cache'
import { normalizeSupabaseUrl } from './supabase/project-url'
import { supabaseServer } from './supabase/server'

export type Role = 'ADMIN' | 'DEVELOPER'

export interface AuthUser {
  id: string
  email: string
  name: string
  role: Role
  avatarPath?: string | null
}

export type AuthState =
  | { status: 'unauthenticated'; user: null }
  | { status: 'authenticated'; user: AuthUser }
  | { status: 'profile_error'; user: null; code?: string; message: string }
  | { status: 'profile_missing'; user: null }
  | { status: 'inactive'; user: null }

export const currentAuthState = cache(async (): Promise<AuthState> => {
  const db = await supabaseServer()
  if (!db) return { status: 'unauthenticated', user: null }

  let userId: string | null = null
  let userEmail = ''

  if (typeof db.auth.getClaims === 'function') {
    let url = ''
    try {
      url = normalizeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL)
    } catch {
      url = ''
    }
    const jwks = url ? await getCachedJwks(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim()) : undefined
    const { data, error } = await db.auth.getClaims(undefined, jwks ? { jwks } : undefined)
    if (!error && data?.claims?.sub) {
      userId = String(data.claims.sub)
      userEmail = typeof data.claims.email === 'string' ? data.claims.email : ''
    }
  } else {
    const {
      data: { user },
    } = await db.auth.getUser()
    if (user) {
      userId = user.id
      userEmail = user.email || ''
    }
  }

  if (!userId) return { status: 'unauthenticated', user: null }
  const { data: profile, error } = await db
    .from('profiles')
    .select('id, full_name, role, email, status, avatar_path')
    .eq('id', userId)
    .single()
  if (error) {
    if (error.code === 'PGRST116') return { status: 'profile_missing', user: null }
    return {
      status: 'profile_error',
      user: null,
      code: error.code,
      message: error.message || 'Unable to read user profile.',
    }
  }
  if (!profile) return { status: 'profile_missing', user: null }
  if (profile.status !== 'ACTIVE' || !['ADMIN', 'DEVELOPER'].includes(profile.role)) {
    return { status: 'inactive', user: null }
  }
  return {
    status: 'authenticated',
    user: {
      id: userId,
      email: userEmail || (profile.email as string) || '',
      name: profile.full_name as string,
      role: profile.role as Role,
      avatarPath: (profile.avatar_path as string | null) ?? null,
    },
  }
})

export async function currentUser(): Promise<AuthUser | null> {
  const state = await currentAuthState()
  return state.status === 'authenticated' ? state.user : null
}

export async function requireRole(role: Role): Promise<AuthUser> {
  if (isDemoMode()) return { id: 'demo', email: 'preview@devflow.local', name: 'Demo preview', role, avatarPath: null }
  const user = await currentUser()
  if (!user) redirect('/login')
  if (user.role !== role) redirect('/unauthorized')
  return user
}
