// First-admin bootstrap logic. Server-side CLI only: this module is not imported by
// any application route or component, and it never reads or prints secrets itself.
//
// It runs under Node's built-in TypeScript support, so keep to erasable syntax:
// no enums, no parameter properties, and explicit ".ts" extensions on relative imports.
import { z } from 'zod'
import { normalizeSupabaseUrl } from '../../src/lib/supabase/project-url.ts'

export type BootstrapErrorCode =
  | 'ENV_INVALID'
  | 'INVALID_INPUT'
  | 'SCHEMA_MISSING'
  | 'PERMISSION_DENIED'
  | 'ACTIVE_ADMIN_EXISTS'
  | 'EMAIL_EXISTS'
  | 'USER_LOOKUP_FAILED'
  | 'AUTH_CREATE_FAILED'
  | 'PROFILE_MISSING'
  | 'PROFILE_UNEXPECTED'
  | 'PROMOTION_FAILED'
  | 'VERIFICATION_FAILED'

export class BootstrapError extends Error {
  code: BootstrapErrorCode
  recovery: string[]
  userId?: string

  constructor(code: BootstrapErrorCode, message: string, options: { recovery?: string[]; userId?: string } = {}) {
    super(message)
    this.name = 'BootstrapError'
    this.code = code
    this.recovery = options.recovery ?? []
    this.userId = options.userId
  }
}

export interface ProfileRow {
  id: string
  email: string
  full_name: string
  role: string
  status: string
}

export interface BootstrapInput {
  fullName: string
  email: string
  password: string
}

/** Everything the bootstrap needs from Supabase. The real implementation is in gateway.ts. */
export interface BootstrapGateway {
  /** Confirms public.profiles is reachable with the columns DevFlow needs. Throws SCHEMA_MISSING. */
  checkProfilesTable(): Promise<void>
  /** IDs of profiles that are ADMIN and ACTIVE. */
  listActiveAdminIds(): Promise<string[]>
  /** True when Supabase Auth already has this email. Compared case-insensitively. */
  authEmailExists(email: string): Promise<boolean>
  /** True when public.profiles already has this email. */
  profileEmailExists(email: string): Promise<boolean>
  /** Creates an email-confirmed Auth user. Throws EMAIL_EXISTS or AUTH_CREATE_FAILED. */
  createConfirmedUser(input: BootstrapInput): Promise<{ id: string }>
  getProfile(id: string): Promise<ProfileRow | null>
  /** Sets role ADMIN and status ACTIVE for exactly this id, only while it is still a DEVELOPER. */
  promoteToAdmin(id: string, fullName: string): Promise<ProfileRow | null>
}

export interface BootstrapOptions {
  log?: (message: string) => void
  sleep?: (ms: number) => Promise<void>
  profileRetries?: number
  profileRetryDelayMs?: number
}

export interface BootstrapResult {
  userId: string
  email: string
  fullName: string
}

const README_RECOVERY = 'See "Recovering from a failed or partial bootstrap" in README.md.'

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

export function readBootstrapEnvironment(env: Record<string, string | undefined>): { url: string; serviceRoleKey: string } {
  let url: string
  try {
    url = normalizeSupabaseUrl(env.NEXT_PUBLIC_SUPABASE_URL)
  } catch (error) {
    throw new BootstrapError('ENV_INVALID', error instanceof Error ? error.message : 'NEXT_PUBLIC_SUPABASE_URL is invalid.', {
      recovery: ['Fix NEXT_PUBLIC_SUPABASE_URL in .env.local. Use the bare Project URL from the Supabase Connect dialog.'],
    })
  }

  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim().replace(/^['"]|['"]$/g, '') ?? ''
  if (!serviceRoleKey) {
    throw new BootstrapError('ENV_INVALID', 'SUPABASE_SERVICE_ROLE_KEY is not set.', {
      recovery: ['Add the Secret key from Supabase Dashboard -> Project Settings -> API Keys to SUPABASE_SERVICE_ROLE_KEY in .env.local.'],
    })
  }
  if (serviceRoleKey.startsWith('sb_publishable_')) {
    throw new BootstrapError('ENV_INVALID', 'SUPABASE_SERVICE_ROLE_KEY contains a Publishable key. A Secret key is required.', {
      recovery: ['Replace it with the Secret key (it starts with sb_secret_). Keep the Publishable key in NEXT_PUBLIC_SUPABASE_ANON_KEY.'],
    })
  }
  const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim().replace(/^['"]|['"]$/g, '')
  if (anonKey && anonKey === serviceRoleKey) {
    throw new BootstrapError('ENV_INVALID', 'SUPABASE_SERVICE_ROLE_KEY has the same value as NEXT_PUBLIC_SUPABASE_ANON_KEY.', {
      recovery: ['Put the Secret key in SUPABASE_SERVICE_ROLE_KEY and the Publishable key in NEXT_PUBLIC_SUPABASE_ANON_KEY.'],
    })
  }
  const exposedAs = Object.keys(env).find(name => name.startsWith('NEXT_PUBLIC_') && env[name]?.trim().replace(/^['"]|['"]$/g, '') === serviceRoleKey)
  if (exposedAs) {
    throw new BootstrapError('ENV_INVALID', `The service-role key is also stored in ${exposedAs}. NEXT_PUBLIC_ variables are sent to browsers.`, {
      recovery: [`Remove the secret value from ${exposedAs} immediately and rotate the Secret key in the Supabase dashboard.`],
    })
  }

  return { url, serviceRoleKey }
}

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

const passwordSchema = z
  .string()
  .min(12, 'Password must have at least 12 characters.')
  .max(72, 'Password must have at most 72 characters.')
  .refine(
    value => [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter(pattern => pattern.test(value)).length >= 3,
    'Password must mix at least three of: lowercase, uppercase, digits, symbols.',
  )

const nameSchema = z.string().min(2, 'Full name must have at least 2 characters.').max(120, 'Full name must have at most 120 characters.')

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase()
}

export function validateBootstrapInput(raw: BootstrapInput): BootstrapInput {
  const fullName = raw.fullName.trim().replace(/\s+/g, ' ')
  const email = normalizeEmail(raw.email)
  const problems: string[] = []

  const nameResult = nameSchema.safeParse(fullName)
  if (!nameResult.success) problems.push(nameResult.error.issues[0]?.message ?? 'Full name is invalid.')

  if (email.length > 254 || !z.email().safeParse(email).success) problems.push('Enter a valid email address.')

  const passwordResult = passwordSchema.safeParse(raw.password)
  if (!passwordResult.success) problems.push(passwordResult.error.issues[0]?.message ?? 'Password is invalid.')
  else {
    const localPart = email.split('@')[0] ?? ''
    const lowered = raw.password.toLowerCase()
    if (lowered.includes(email) || (localPart.length >= 4 && lowered.includes(localPart))) {
      problems.push('Password must not contain your email address.')
    }
  }

  if (problems.length > 0) {
    throw new BootstrapError('INVALID_INPUT', problems.join(' '), { recovery: ['Run the command again with corrected values.'] })
  }
  return { fullName, email, password: raw.password }
}

// ---------------------------------------------------------------------------
// Bootstrap flow
// ---------------------------------------------------------------------------

/** Checks that need no new user. Safe to run before asking for any credentials. */
export async function preflightBootstrap(gateway: BootstrapGateway): Promise<void> {
  await gateway.checkProfilesTable()
  const admins = await gateway.listActiveAdminIds()
  if (admins.length > 0) {
    throw new BootstrapError('ACTIVE_ADMIN_EXISTS', 'An active Admin already exists. This one-time bootstrap is refused.', {
      recovery: [
        'Sign in with the existing Admin account and invite new developers from /admin/developers/new.',
        'If you lost access to that Admin, reset its password with the "Forgot password?" link on /login.',
        README_RECOVERY,
      ],
    })
  }
}

export async function bootstrapFirstAdmin(
  gateway: BootstrapGateway,
  rawInput: BootstrapInput,
  options: BootstrapOptions = {},
): Promise<BootstrapResult> {
  const log = options.log ?? (() => {})
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
  const retries = options.profileRetries ?? 6
  const retryDelay = options.profileRetryDelayMs ?? 500

  const input = validateBootstrapInput(rawInput)

  log('[1/7] Checking the database and existing Admin accounts')
  await preflightBootstrap(gateway)

  log('[2/7] Checking that the email is not already registered')
  const alreadyRegistered = await gateway.authEmailExists(input.email)
  if (alreadyRegistered || (await gateway.profileEmailExists(input.email))) throw emailExistsError()

  log('[3/7] Creating the email-confirmed Auth user')
  const created = await gateway.createConfirmedUser(input)
  const userId = created.id
  const partial = (steps: string[]) => [
    `The Auth user ${userId} was created, but it is NOT an Admin. It was not deleted automatically.`,
    ...steps,
    README_RECOVERY,
  ]

  log('[4/7] Verifying the profile created by the database trigger')
  let profile: ProfileRow | null = null
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    profile = await gateway.getProfile(userId)
    if (profile) break
    if (attempt < retries) await sleep(retryDelay)
  }
  if (!profile) {
    throw new BootstrapError('PROFILE_MISSING', 'The Auth user exists but no public.profiles row was created. The profile trigger is missing or failing.', {
      userId,
      recovery: partial([
        'Nothing was promoted. This account cannot sign in to DevFlow without a profile.',
        'Apply or repair the on_auth_user_created trigger and public.create_profile() function from supabase/schema.sql after review.',
        'Then delete this unused Auth user in Dashboard -> Authentication -> Users and run the bootstrap again.',
      ]),
    })
  }
  if (profile.id !== userId || normalizeEmail(profile.email) !== input.email || profile.role !== 'DEVELOPER' || profile.status !== 'ACTIVE') {
    throw new BootstrapError('PROFILE_UNEXPECTED', 'The new profile does not match the safe default state (DEVELOPER, ACTIVE). Promotion was skipped.', {
      userId,
      recovery: partial(['Inspect the profile and the trigger before deciding how to proceed. No role was changed.']),
    })
  }

  log('[5/7] Re-checking that no other Admin appeared')
  const otherAdmins = await gateway.listActiveAdminIds()
  if (otherAdmins.length > 0) {
    throw new BootstrapError('ACTIVE_ADMIN_EXISTS', 'Another active Admin appeared while the account was being created. Promotion was skipped.', {
      userId,
      recovery: partial(['The new account remains a DEVELOPER. Remove or keep it as you prefer.']),
    })
  }

  log('[6/7] Promoting only the new profile to ADMIN')
  const promoted = await gateway.promoteToAdmin(userId, input.fullName)
  if (!promoted) {
    throw new BootstrapError('PROMOTION_FAILED', 'The profile could not be promoted to ADMIN.', {
      userId,
      recovery: partial(['Check Supabase API logs, then use the guarded SQL in README.md to promote this exact user.']),
    })
  }

  log('[7/7] Verifying the final role and status')
  const finalProfile = await gateway.getProfile(userId)
  const finalAdmins = await gateway.listActiveAdminIds()
  if (
    !finalProfile ||
    finalProfile.role !== 'ADMIN' ||
    finalProfile.status !== 'ACTIVE' ||
    finalAdmins.length !== 1 ||
    finalAdmins[0] !== userId
  ) {
    throw new BootstrapError('VERIFICATION_FAILED', 'The final role verification failed. Do not rely on this account until it is checked.', {
      userId,
      recovery: partial(['Inspect public.profiles for this user and for any other ADMIN rows in the Supabase dashboard.']),
    })
  }

  return { userId, email: input.email, fullName: input.fullName }
}

export function emailExistsError(): BootstrapError {
  return new BootstrapError('EMAIL_EXISTS', 'An account with this email already exists. It was not changed or promoted.', {
    recovery: [
      'Choose a different email address to create a brand-new Admin.',
      'To make the existing account an Admin, review it in Dashboard -> Authentication -> Users, then follow "Promoting an existing account" in README.md.',
    ],
  })
}
