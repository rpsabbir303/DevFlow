import { redirect } from 'next/navigation'
import { isDemoMode } from './config'
import { supabaseServer } from './supabase/server'

export type Role = 'ADMIN' | 'DEVELOPER'

export interface AuthUser {
  id: string
  email: string
  name: string
  role: Role
}

export type AuthState =
  | { status: 'unauthenticated'; user: null }
  | { status: 'authenticated'; user: AuthUser }
  | { status: 'profile_error'; user: null; code?: string; message: string }
  | { status: 'profile_missing'; user: null }
  | { status: 'inactive'; user: null }

export async function currentAuthState(): Promise<AuthState> {
  const db = await supabaseServer()
  if (!db) return { status: 'unauthenticated', user: null }
  const {
    data: { user },
  } = await db.auth.getUser()
  if (!user) return { status: 'unauthenticated', user: null }
  const { data: profile, error } = await db
    .from('profiles')
    .select('id, full_name, role, email, status')
    .eq('id', user.id)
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
    user: { id: user.id, email: user.email || '', name: profile.full_name as string, role: profile.role as Role },
  }
}

export async function currentUser(): Promise<AuthUser | null> {
  const state = await currentAuthState()
  return state.status === 'authenticated' ? state.user : null
}

export async function requireRole(role: Role): Promise<AuthUser> {
  if (isDemoMode()) return { id: 'demo', email: 'preview@devflow.local', name: 'Demo preview', role }
  const user = await currentUser()
  if (!user) redirect('/login')
  if (user.role !== role) redirect('/unauthorized')
  return user
}
