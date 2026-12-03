import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { BootstrapError, bootstrapFirstAdmin, readBootstrapEnvironment } from './core.ts'
import type { BootstrapInput, ProfileRow } from './core.ts'
import { createSupabaseGateway } from './gateway.ts'

// Fake Supabase client. No network access and no real credentials are involved.
interface FakeOptions {
  authUsers?: { id: string; email: string }[]
  profiles?: ProfileRow[]
  trigger?: boolean
  createError?: { code?: string; message: string }
  selectError?: { code?: string; message: string; hint?: string; status?: number; statusText?: string }
  updateReturnsNothing?: boolean
  onCreate?: (profiles: ProfileRow[]) => void
}

const input: BootstrapInput = { fullName: 'Founding Admin', email: 'Founder@Example.com', password: 'Correct-Horse-9-Battery' }
const developer = (id: string, email: string): ProfileRow => ({ id, email, full_name: 'Dev', role: 'DEVELOPER', status: 'ACTIVE' })
const admin = (id: string, email: string, status = 'ACTIVE'): ProfileRow => ({ id, email, full_name: 'Admin', role: 'ADMIN', status })

function fakeClient(options: FakeOptions = {}) {
  const authUsers = [...(options.authUsers ?? [])]
  const profiles = [...(options.profiles ?? [])]
  const calls = {
    createUser: [] as Record<string, unknown>[],
    updates: [] as { values: Record<string, unknown>; filters: [string, unknown][] }[],
  }

  function query(kind: 'select' | 'update', values: Record<string, unknown> | undefined, head: boolean) {
    const filters: [string, unknown][] = []
    let max = Infinity
    const run = (single: boolean) => {
      if (kind === 'select' && options.selectError) {
        const { status = 400, statusText = 'Error', ...err } = options.selectError
        return { data: null, error: err, status, statusText }
      }
      const matched = profiles.filter(row => filters.every(([column, value]) => (row as unknown as Record<string, unknown>)[column] === value))
      if (kind === 'update') {
        if (options.updateReturnsNothing) return { data: null, error: null }
        calls.updates.push({ values: values ?? {}, filters: [...filters] })
        matched.forEach(row => Object.assign(row, values))
      }
      const rows = matched.slice(0, max)
      if (head) return { data: null, count: rows.length, error: null }
      return { data: single ? (rows[0] ?? null) : rows, error: null }
    }
    const builder = {
      eq(column: string, value: unknown) {
        filters.push([column, value])
        return builder
      },
      limit(count: number) {
        max = count
        return builder
      },
      select() {
        return builder
      },
      maybeSingle: () => Promise.resolve(run(true)),
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve(run(false)).then(resolve, reject),
    }
    return builder
  }

  const client = {
    auth: {
      admin: {
        listUsers: async () => ({ data: { users: authUsers }, error: null }),
        createUser: async (attributes: Record<string, unknown>) => {
          calls.createUser.push(attributes)
          if (options.createError) return { data: { user: null }, error: options.createError }
          const id = 'new-admin-id'
          authUsers.push({ id, email: String(attributes.email) })
          if (options.trigger !== false) {
            profiles.push({ id, email: String(attributes.email), full_name: '', role: 'DEVELOPER', status: 'ACTIVE' })
          }
          options.onCreate?.(profiles)
          return { data: { user: { id, email: attributes.email } }, error: null }
        },
      },
    },
    from: () => ({
      select: (_columns: string, selectOptions?: { head?: boolean }) => query('select', undefined, Boolean(selectOptions?.head)),
      update: (values: Record<string, unknown>) => query('update', values, false),
    }),
  }
  return { client: client as unknown as SupabaseClient, calls, profiles, authUsers }
}

function run(options: FakeOptions = {}, bootstrapInput: BootstrapInput = input) {
  const fake = fakeClient(options)
  const logs: string[] = []
  const result = bootstrapFirstAdmin(createSupabaseGateway(fake.client), bootstrapInput, {
    log: message => logs.push(message),
    sleep: async () => {},
    profileRetries: 2,
  })
  return { fake, logs, result }
}

async function failure(promise: Promise<unknown>): Promise<BootstrapError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(BootstrapError)
    return error as BootstrapError
  }
  throw new Error('Expected the bootstrap to fail')
}

describe('first admin bootstrap', () => {
  it('creates a confirmed user, then promotes only that profile', async () => {
    const bystander = developer('dev-1', 'dev@example.com')
    const { fake, logs, result } = run({ profiles: [bystander] })
    await expect(result).resolves.toEqual({ userId: 'new-admin-id', email: 'founder@example.com', fullName: 'Founding Admin' })

    expect(fake.calls.createUser).toHaveLength(1)
    expect(fake.calls.createUser[0]).toMatchObject({ email: 'founder@example.com', email_confirm: true, user_metadata: { full_name: 'Founding Admin' } })
    expect(Object.keys(fake.calls.createUser[0].user_metadata as object)).toEqual(['full_name'])
    expect(fake.calls.createUser[0]).not.toHaveProperty('app_metadata')

    expect(fake.calls.updates).toHaveLength(1)
    expect(fake.calls.updates[0].filters).toContainEqual(['id', 'new-admin-id'])
    expect(fake.profiles.filter(row => row.role === 'ADMIN').map(row => row.id)).toEqual(['new-admin-id'])
    expect(bystander.role).toBe('DEVELOPER')
    expect(logs.join('\n')).not.toContain(input.password)
  })

  it('refuses to bootstrap when an active admin already exists', async () => {
    const { fake, result } = run({ profiles: [admin('admin-1', 'owner@example.com')] })
    const error = await failure(result)
    expect(error.code).toBe('ACTIVE_ADMIN_EXISTS')
    expect(fake.calls.createUser).toHaveLength(0)
    expect(fake.calls.updates).toHaveLength(0)
  })

  it('allows bootstrap when the only admin is inactive', async () => {
    const { fake, result } = run({ profiles: [admin('old', 'old@example.com', 'INACTIVE')] })
    await expect(result).resolves.toMatchObject({ userId: 'new-admin-id' })
    expect(fake.profiles.find(row => row.id === 'old')?.status).toBe('INACTIVE')
  })

  it('does not silently promote an email that already exists in Auth', async () => {
    const existing = developer('existing-1', 'founder@example.com')
    const { fake, result } = run({ authUsers: [{ id: 'existing-1', email: 'FOUNDER@example.com' }], profiles: [existing] })
    const error = await failure(result)
    expect(error.code).toBe('EMAIL_EXISTS')
    expect(fake.calls.createUser).toHaveLength(0)
    expect(fake.calls.updates).toHaveLength(0)
    expect(existing.role).toBe('DEVELOPER')
  })

  it('does not promote an email that exists only as a profile', async () => {
    const { fake, result } = run({ profiles: [developer('p-1', 'founder@example.com')] })
    expect((await failure(result)).code).toBe('EMAIL_EXISTS')
    expect(fake.calls.createUser).toHaveLength(0)
    expect(fake.calls.updates).toHaveLength(0)
  })

  it('maps an Auth email_exists error without promoting anyone', async () => {
    const { fake, result } = run({ createError: { code: 'email_exists', message: 'A user with this email address has already been registered' } })
    expect((await failure(result)).code).toBe('EMAIL_EXISTS')
    expect(fake.calls.updates).toHaveLength(0)
  })

  it('stops with recovery steps and no promotion when the profile trigger did not create a profile', async () => {
    const { fake, result } = run({ trigger: false })
    const error = await failure(result)
    expect(error.code).toBe('PROFILE_MISSING')
    expect(error.userId).toBe('new-admin-id')
    expect(error.recovery.join(' ')).toContain('NOT an Admin')
    expect(fake.calls.updates).toHaveLength(0)
    expect(fake.profiles).toHaveLength(0)
  })

  it('does not promote when another admin appears after the account is created', async () => {
    const { fake, result } = run({ onCreate: profiles => profiles.push(admin('racer', 'racer@example.com')) })
    expect((await failure(result)).code).toBe('ACTIVE_ADMIN_EXISTS')
    expect(fake.calls.updates).toHaveLength(0)
    expect(fake.profiles.find(row => row.id === 'new-admin-id')?.role).toBe('DEVELOPER')
  })

  it('reports a failed promotion instead of claiming success', async () => {
    const { result } = run({ updateReturnsNothing: true })
    const error = await failure(result)
    expect(error.code).toBe('PROMOTION_FAILED')
    expect(error.userId).toBe('new-admin-id')
  })

  it('rejects weak input before any Supabase call', async () => {
    const weak = { ...input, password: 'short' }
    const { fake, result } = run({}, weak)
    const error = await failure(result)
    expect(error.code).toBe('INVALID_INPUT')
    expect(error.message).not.toContain('short')
    expect(fake.calls.createUser).toHaveLength(0)
  })

  it('reports permission denied (42501) separately from missing schema', async () => {
    const { fake, result } = run({
      selectError: {
        code: '42501',
        message: 'permission denied for table profiles',
        hint: 'Grant the required privileges to the current role with: GRANT SELECT ON public.profiles TO service_role;',
        status: 403,
        statusText: 'Forbidden',
      },
    })
    const error = await failure(result)
    expect(error.code).toBe('PERMISSION_DENIED')
    expect(error.message).toContain('42501')
    expect(error.message).toContain('permission denied for table profiles')
    expect(error.message).toContain('GRANT SELECT ON public.profiles TO service_role;')
    expect(fake.calls.createUser).toHaveLength(0)
  })

  it('reports missing table or column as SCHEMA_MISSING with the PostgREST code', async () => {
    const { result } = run({
      selectError: { code: 'PGRST205', message: "Could not find the table 'public.profiles' in the schema cache", status: 404, statusText: 'Not Found' },
    })
    const error = await failure(result)
    expect(error.code).toBe('SCHEMA_MISSING')
    expect(error.message).toContain('PGRST205')
  })

  it('rejects a password that contains the email address', async () => {
    const { result } = run({}, { ...input, password: 'xx-founder@example.com-Zz9' })
    expect((await failure(result)).code).toBe('INVALID_INPUT')
  })
})

describe('bootstrap environment', () => {
  const secret = 'sb_secret_example_value_not_real'
  const base = { NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co/rest/v1/', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_example', SUPABASE_SERVICE_ROLE_KEY: secret }

  it('accepts a valid environment and normalizes the URL', () => {
    expect(readBootstrapEnvironment(base)).toEqual({ url: 'https://example.supabase.co', serviceRoleKey: secret })
  })

  it('requires the service-role key and never echoes it', () => {
    expect(() => readBootstrapEnvironment({ ...base, SUPABASE_SERVICE_ROLE_KEY: '' })).toThrow(/not set/)
    try {
      readBootstrapEnvironment({ ...base, SUPABASE_SERVICE_ROLE_KEY: 'sb_publishable_wrong' })
    } catch (error) {
      expect((error as Error).message).not.toContain('sb_publishable_wrong')
      expect((error as BootstrapError).code).toBe('ENV_INVALID')
    }
  })

  it('refuses a service-role key that is exposed through a NEXT_PUBLIC variable', () => {
    expect(() => readBootstrapEnvironment({ ...base, NEXT_PUBLIC_LEAKED: secret })).toThrow(/NEXT_PUBLIC_LEAKED/)
  })

  it('refuses a service-role key equal to the publishable key variable', () => {
    expect(() => readBootstrapEnvironment({ ...base, NEXT_PUBLIC_SUPABASE_ANON_KEY: secret })).toThrow(/same value/)
  })
})
