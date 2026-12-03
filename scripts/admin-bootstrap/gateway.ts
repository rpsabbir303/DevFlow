// Supabase adapter for the bootstrap flow. The client passed in must be created with the
// service-role (Secret) key by the CLI only. Nothing here logs request bodies or keys.
import type { SupabaseClient } from '@supabase/supabase-js'
import { BootstrapError, emailExistsError, normalizeEmail } from './core.ts'
import type { BootstrapGateway, BootstrapInput, ProfileRow } from './core.ts'

const PROFILE_COLUMNS = 'id, email, full_name, role, status'
const USERS_PER_PAGE = 1000
const MAX_USER_PAGES = 100

interface PostgrestLikeError {
  code?: string
  message?: string
  details?: string | null
  hint?: string | null
}

function formatPostgrestError(error: PostgrestLikeError, status?: number, statusText?: string): string {
  const parts: string[] = []
  if (error.code) parts.push(`[${error.code}]`)
  if (error.message) parts.push(error.message)
  else if (status) parts.push(`HTTP ${status}${statusText ? ` ${statusText}` : ''}`)
  else parts.push('Unknown PostgREST error')
  if (error.hint) parts.push(`Hint: ${error.hint}`)
  return parts.join(' ')
}

export function createSupabaseGateway(client: SupabaseClient): BootstrapGateway {
  return {
    async checkProfilesTable() {
      // Use GET with limit(0) instead of HEAD so PostgREST returns the JSON error body
      // (code, message, hint) instead of an empty body on 401/403/400 responses.
      const { error, status, statusText } = await client.from('profiles').select(PROFILE_COLUMNS).limit(0)
      if (!error) return
      const missing = error.code === 'PGRST205' || error.code === '42P01' || error.code === '42703' || error.code === 'PGRST204'
      if (missing) {
        throw new BootstrapError(
          'SCHEMA_MISSING',
          `public.profiles is missing or does not have the columns DevFlow needs (id, email, full_name, role, status). ${formatPostgrestError(error, status, statusText)}`,
          {
            recovery: ['Nothing was created. Review and apply supabase/schema.sql through the approved migration process, then run this command again.'],
          },
        )
      }
      const denied = error.code === '42501' || status === 403 || /permission denied/i.test(error.message ?? '')
      if (denied) {
        throw new BootstrapError('PERMISSION_DENIED', `service_role cannot read public.profiles: ${formatPostgrestError(error, status, statusText)}`, {
          recovery: [
            'Nothing was created. public.profiles exists, but the PostgreSQL service_role lacks table privileges on it.',
            'In Supabase SQL Editor, grant table privileges to service_role (for example: GRANT USAGE ON SCHEMA public TO service_role; GRANT SELECT, UPDATE ON TABLE public.profiles TO service_role;), then run this command again.',
          ],
        })
      }
      throw new BootstrapError('SCHEMA_MISSING', `Unable to read public.profiles: ${formatPostgrestError(error, status, statusText)}`, {
        recovery: ['Nothing was created. Check SUPABASE_SERVICE_ROLE_KEY and the project URL in .env.local.'],
      })
    },

    async listActiveAdminIds() {
      const { data, error, status, statusText } = await client.from('profiles').select('id').eq('role', 'ADMIN').eq('status', 'ACTIVE').limit(50)
      if (error) {
        const code = error.code === '42501' || status === 403 ? 'PERMISSION_DENIED' : 'SCHEMA_MISSING'
        throw new BootstrapError(code, `Unable to read Admin profiles: ${formatPostgrestError(error, status, statusText)}`, { recovery: ['Nothing was created.'] })
      }
      return ((data ?? []) as { id: string }[]).map(row => row.id)
    },

    async authEmailExists(email) {
      const wanted = normalizeEmail(email)
      for (let page = 1; page <= MAX_USER_PAGES; page += 1) {
        const { data, error } = await client.auth.admin.listUsers({ page, perPage: USERS_PER_PAGE })
        if (error) {
          throw new BootstrapError('USER_LOOKUP_FAILED', `Unable to check existing Auth users: ${error.message}`, {
            recovery: ['Nothing was created. Check the Secret key and network access, then run the command again.'],
          })
        }
        const users = data?.users ?? []
        if (users.some(user => normalizeEmail(user.email ?? '') === wanted)) return true
        if (users.length < USERS_PER_PAGE) return false
      }
      throw new BootstrapError('USER_LOOKUP_FAILED', 'Too many Auth users to verify that the email is unused.', {
        recovery: ['Nothing was created. Create the Admin through a reviewed manual procedure instead.'],
      })
    },

    async profileEmailExists(email) {
      const { data, error, status, statusText } = await client.from('profiles').select('id').eq('email', normalizeEmail(email)).limit(1)
      if (error) {
        throw new BootstrapError('USER_LOOKUP_FAILED', `Unable to check existing profiles: ${formatPostgrestError(error, status, statusText)}`, {
          recovery: ['Nothing was created.'],
        })
      }
      return (data ?? []).length > 0
    },

    async createConfirmedUser(input: BootstrapInput) {
      const { data, error } = await client.auth.admin.createUser({
        email: input.email,
        password: input.password,
        email_confirm: true,
        user_metadata: { full_name: input.fullName },
      })
      if (error || !data?.user) {
        if (error && (error.code === 'email_exists' || /already (been )?registered/i.test(error.message))) throw emailExistsError()
        const trigger = /database error/i.test(error?.message ?? '')
        throw new BootstrapError('AUTH_CREATE_FAILED', `Supabase could not create the Auth user: ${error?.message ?? 'no user returned'}`, {
          recovery: trigger
            ? [
                'A database trigger on auth.users probably failed, so Supabase rolled the user back. Verify in Dashboard -> Authentication -> Users that no account was created.',
                'Review public.create_profile() and the on_auth_user_created trigger, then run the command again.',
              ]
            : ['Verify in Dashboard -> Authentication -> Users whether an account was created before running the command again.'],
        })
      }
      return { id: data.user.id }
    },

    async getProfile(id) {
      const { data, error, status, statusText } = await client.from('profiles').select(PROFILE_COLUMNS).eq('id', id).maybeSingle()
      if (error) {
        throw new BootstrapError('PROFILE_MISSING', `Unable to read the new profile: ${formatPostgrestError(error, status, statusText)}`, {
          userId: id,
          recovery: [`The Auth user ${id} exists and was not promoted.`],
        })
      }
      return (data as ProfileRow | null) ?? null
    },

    async promoteToAdmin(id, fullName) {
      const { data, error, status, statusText } = await client
        .from('profiles')
        .update({ role: 'ADMIN', status: 'ACTIVE', full_name: fullName })
        .eq('id', id)
        .eq('role', 'DEVELOPER')
        .select(PROFILE_COLUMNS)
        .maybeSingle()
      if (error) {
        const code = error.code === '42501' || status === 403 ? 'PERMISSION_DENIED' : 'PROMOTION_FAILED'
        throw new BootstrapError(code, `Unable to promote the profile: ${formatPostgrestError(error, status, statusText)}`, {
          userId: id,
          recovery: [`The Auth user ${id} exists and was not promoted.`],
        })
      }
      return (data as ProfileRow | null) ?? null
    },
  }
}
