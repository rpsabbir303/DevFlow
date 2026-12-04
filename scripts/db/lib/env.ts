import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export type TargetEnv = 'local' | 'staging' | 'production'

export interface EnvTargetConfig {
  env: TargetEnv
  projectRef: string | null
  supabaseUrl: string | null
  anonKey: string | null
  serviceRoleKey: string | null
  dbPassword: string | null
  dbUrl: string | null
  accessToken: string | null
  vaultEncryptionKeyPresent: boolean
  cliLinkedRefPresent: boolean
}

export interface CapabilitySummary {
  env: TargetEnv
  hasSupabaseUrl: boolean
  hasAnonKey: boolean
  hasServiceRoleKey: boolean
  hasProjectRef: boolean
  hasAccessToken: boolean
  hasDbPassword: boolean
  hasDbUrl: boolean
  hasVaultEncryptionKey: boolean
  cliLinked: boolean
}

export function extractProjectRefFromUrl(rawUrl: string | undefined | null): string | null {
  if (!rawUrl) return null
  try {
    const u = new URL(rawUrl.trim())
    const host = u.hostname.toLowerCase()
    const match = host.match(/^([a-z0-9]{10,32})\.supabase\.co$/)
    return match ? match[1] : null
  } catch {
    return null
  }
}

export function getLinkedProjectRef(cwd = process.cwd()): string | null {
  const refPath = join(cwd, 'supabase', '.temp', 'project-ref')
  if (!existsSync(refPath)) return null
  const val = readFileSync(refPath, 'utf8').trim()
  return val || null
}

export function resolveTargetEnv(args: string[]): TargetEnv {
  const envArg = args.find(a => a.startsWith('--env='))?.split('=')[1]?.trim().toLowerCase()
  if (envArg === 'staging') return 'staging'
  if (envArg === 'production' || envArg === 'prod') return 'production'
  if (envArg === 'local') return 'local'
  return 'production'
}

export function loadEnvTargetConfig(targetEnv: TargetEnv, env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): EnvTargetConfig {
  const accessToken = env.SUPABASE_ACCESS_TOKEN?.trim() || null
  const linkedRef = getLinkedProjectRef(cwd)
  const vaultEncryptionKeyPresent = Boolean(env.PROJECT_VAULT_ENCRYPTION_KEY?.trim())

  if (targetEnv === 'staging') {
    const supabaseUrl = env.SUPABASE_STAGING_URL?.trim() || null
    const projectRef =
      env.SUPABASE_STAGING_PROJECT_REF?.trim() ||
      extractProjectRefFromUrl(supabaseUrl) ||
      null
    return {
      env: 'staging',
      projectRef,
      supabaseUrl,
      anonKey: env.SUPABASE_STAGING_ANON_KEY?.trim() || null,
      serviceRoleKey: env.SUPABASE_STAGING_SERVICE_ROLE_KEY?.trim() || null,
      dbPassword: env.SUPABASE_STAGING_DB_PASSWORD?.trim() || null,
      dbUrl: env.SUPABASE_STAGING_DB_URL?.trim() || null,
      accessToken,
      vaultEncryptionKeyPresent,
      cliLinkedRefPresent: Boolean(linkedRef),
    }
  }

  if (targetEnv === 'local') {
    const supabaseUrl = env.SUPABASE_LOCAL_URL?.trim() || 'http://127.0.0.1:54321'
    return {
      env: 'local',
      projectRef: null,
      supabaseUrl,
      anonKey: env.SUPABASE_LOCAL_ANON_KEY?.trim() || null,
      serviceRoleKey: env.SUPABASE_LOCAL_SERVICE_ROLE_KEY?.trim() || null,
      dbPassword: env.SUPABASE_LOCAL_DB_PASSWORD?.trim() || 'postgres',
      dbUrl: env.SUPABASE_LOCAL_DB_URL?.trim() || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
      accessToken,
      vaultEncryptionKeyPresent,
      cliLinkedRefPresent: Boolean(linkedRef),
    }
  }

  const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim() || null
  const projectRef =
    env.SUPABASE_PROJECT_REF?.trim() ||
    extractProjectRefFromUrl(supabaseUrl) ||
    linkedRef ||
    null

  return {
    env: 'production',
    projectRef,
    supabaseUrl,
    anonKey: env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || null,
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY?.trim() || null,
    dbPassword: env.SUPABASE_DB_PASSWORD?.trim() || null,
    dbUrl: env.SUPABASE_DB_URL?.trim() || env.DATABASE_URL?.trim() || null,
    accessToken,
    vaultEncryptionKeyPresent,
    cliLinkedRefPresent: Boolean(linkedRef),
  }
}

export function summarizeCapabilities(cfg: EnvTargetConfig): CapabilitySummary {
  return {
    env: cfg.env,
    hasSupabaseUrl: Boolean(cfg.supabaseUrl),
    hasAnonKey: Boolean(cfg.anonKey),
    hasServiceRoleKey: Boolean(cfg.serviceRoleKey),
    hasProjectRef: Boolean(cfg.projectRef),
    hasAccessToken: Boolean(cfg.accessToken),
    hasDbPassword: Boolean(cfg.dbPassword),
    hasDbUrl: Boolean(cfg.dbUrl),
    hasVaultEncryptionKey: cfg.vaultEncryptionKeyPresent,
    cliLinked: cfg.cliLinkedRefPresent,
  }
}

const SENSITIVE_ENV_KEYS = [
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_STAGING_SERVICE_ROLE_KEY',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'SUPABASE_STAGING_ANON_KEY',
  'SUPABASE_ACCESS_TOKEN',
  'SUPABASE_DB_PASSWORD',
  'SUPABASE_STAGING_DB_PASSWORD',
  'SUPABASE_DB_URL',
  'SUPABASE_STAGING_DB_URL',
  'DATABASE_URL',
  'DEVFLOW_BACKUP_DB_HOST',
  'PROJECT_VAULT_ENCRYPTION_KEY',
  'PROJECT_VAULT_ENCRYPTION_KEYS_JSON',
  'NEXT_PUBLIC_SUPABASE_URL',
  'SUPABASE_STAGING_URL',
  'SUPABASE_PROJECT_REF',
  'SUPABASE_STAGING_PROJECT_REF',
] as const

export function redactSecrets(input: string, env: Record<string, string | undefined> = process.env): string {
  let out = input
  for (const key of SENSITIVE_ENV_KEYS) {
    const val = env[key]?.trim()
    if (val && val.length >= 6) {
      out = out.split(val).join(`[REDACTED:${key}]`)
      const encoded = encodeURIComponent(val)
      if (encoded !== val) out = out.split(encoded).join(`[REDACTED:${key}]`)
      const ref = extractProjectRefFromUrl(val)
      if (ref) out = out.split(ref).join('[REDACTED_REF]')
    }
  }
  out = out.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[REDACTED_DB_URL]')
  out = out.replace(/sbp_[a-zA-Z0-9_-]{10,}/g, '[REDACTED_SUPABASE_TOKEN]')
  out = out.replace(/sb_secret_[a-zA-Z0-9_-]{10,}/g, '[REDACTED_SECRET_KEY]')
  out = out.replace(/sb_publishable_[a-zA-Z0-9_-]{10,}/g, '[REDACTED_PUBLISHABLE_KEY]')
  out = out.replace(/eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}/g, '[REDACTED_JWT]')
  return out
}
