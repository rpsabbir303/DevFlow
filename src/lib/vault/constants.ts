export const CREDENTIAL_CATEGORIES = [
  'Apple Developer',
  'App Store Connect',
  'Google Play Console',
  'Google OAuth',
  'Apple Sign In',
  'Firebase',
  'Supabase',
  'GitHub',
  'Hosting / VPS',
  'Database',
  'API Credentials',
  'Payment Gateway',
  'Domain / DNS',
  'Other',
] as const

export type CredentialCategory = (typeof CREDENTIAL_CATEGORIES)[number]

export const ENV_PRESETS = ['Development', 'Staging', 'Production', 'Custom'] as const
export type EnvPreset = (typeof ENV_PRESETS)[number]

export const DOCUMENT_CATEGORIES = [
  'Requirements',
  'Technical Documentation',
  'API Documentation',
  'UI/UX Design',
  'Database Documentation',
  'Deployment Documentation',
  'Reports',
  'Agreements',
  'App Assets',
  'Other',
] as const

export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number]

export const LINK_CATEGORIES = [
  'GitHub',
  'Figma',
  'Live Website',
  'Staging Website',
  'Production Website',
  'Vercel',
  'Hosting / VPS',
  'Domain / DNS',
  'API Documentation',
  'Swagger',
  'App Store',
  'Google Play Store',
  'Firebase Console',
  'Google Cloud Console',
  'Apple Developer Console',
  'Other',
] as const

export type LinkCategory = (typeof LINK_CATEGORIES)[number]

export const VAULT_DOCUMENT_BUCKET = 'project-vault-files' as const
export const VAULT_DOCUMENT_MAX_BYTES = 25 * 1024 * 1024

export const VAULT_DOCUMENT_MIME_TYPES = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/csv',
  'text/plain',
  'text/markdown',
  'application/json',
  'application/zip',
  'image/png',
  'image/jpeg',
  'image/svg+xml',
] as const

export const MASKED_SECRET_VALUE = '••••••••••••'

export interface CredentialCustomField {
  label: string
  value: string
  is_secret?: boolean
}

export interface CredentialSecretPayload {
  username?: string
  password?: string
  client_id?: string
  client_secret?: string
  api_key?: string
  api_secret?: string
  custom_fields?: CredentialCustomField[]
}

export interface VaultCredentialSummary {
  id: string
  project_id: string
  name: string
  category: string
  account_url: string | null
  notes: string | null
  tags: string[]
  secret_field_names: string[]
  created_by: string | null
  updated_by: string | null
  created_by_name?: string
  updated_by_name?: string
  created_at: string
  updated_at: string
}

export interface VaultEnvVarItem {
  id: string
  project_id: string
  environment: string
  env_key: string
  value: string
  is_secret: boolean
  description: string | null
  can_reveal: boolean
  created_by: string | null
  updated_by: string | null
  created_by_name?: string
  updated_by_name?: string
  created_at: string
  updated_at: string
}

export interface VaultDocumentItem {
  id: string
  project_id: string
  name: string
  category: string
  description: string | null
  tags: string[]
  file_name: string
  size_bytes: number
  content_type: string
  uploaded_by: string | null
  uploaded_by_name?: string
  created_at: string
  updated_at: string
  can_preview: boolean
}

export interface VaultLinkItem {
  id: string
  project_id: string
  name: string
  url: string
  category: string
  description: string | null
  tags: string[]
  created_by: string | null
  updated_by: string | null
  created_by_name?: string
  updated_by_name?: string
  created_at: string
  updated_at: string
}

export interface VaultActivityItem {
  id: string
  project_id: string
  actor_id: string | null
  actor_name?: string
  resource_type: 'CREDENTIAL' | 'ENV_VAR' | 'DOCUMENT' | 'LINK'
  resource_id: string | null
  action: string
  metadata: Record<string, unknown> | null
  created_at: string
}

export function validateVaultUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false, error: 'URL is required.' }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: 'Enter a valid URL starting with https:// or http://.' }
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Only http:// and https:// URLs are allowed.' }
  }
  return { ok: true, url: parsed.toString() }
}

export function normalizeEnvironmentName(raw: string): string {
  const trimmed = raw.trim()
  const lower = trimmed.toLowerCase()
  if (lower === 'development' || lower === 'dev') return 'Development'
  if (lower === 'staging' || lower === 'stage') return 'Staging'
  if (lower === 'production' || lower === 'prod') return 'Production'
  return trimmed.slice(0, 40)
}

export function isProductionEnvironment(environment: string): boolean {
  const lower = environment.trim().toLowerCase()
  return lower === 'production' || lower === 'prod'
}

export function canPreviewMimeType(mime: string): boolean {
  return (
    mime === 'application/pdf' ||
    mime === 'image/png' ||
    mime === 'image/jpeg' ||
    mime === 'image/svg+xml' ||
    mime === 'text/plain' ||
    mime === 'text/markdown' ||
    mime === 'application/json' ||
    mime === 'text/csv'
  )
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}
