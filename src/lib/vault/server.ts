import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { currentUser, type AuthUser } from '@/lib/auth'
import { supabaseServer } from '@/lib/supabase/server'
import { sanitizeStorageFileName } from '@/lib/supabase/storage'
import {
  canPreviewMimeType,
  MASKED_SECRET_VALUE,
  VAULT_DOCUMENT_BUCKET,
  VAULT_DOCUMENT_MAX_BYTES,
  VAULT_DOCUMENT_MIME_TYPES,
  type VaultActivityItem,
  type VaultCredentialSummary,
  type VaultDocumentItem,
  type VaultEnvVarItem,
  type VaultLinkItem,
} from './constants'

export interface AuthorizedVaultContext {
  user: AuthUser
  db: SupabaseClient
  project: { id: string; name: string; code: string; status: string }
}

export async function authorizeProjectVault(
  projectId: string,
): Promise<{ ok: true; ctx: AuthorizedVaultContext } | { ok: false; status: number; error: string }> {
  if (!z.uuid().safeParse(projectId).success) {
    return { ok: false, status: 400, error: 'Invalid project ID.' }
  }

  const user = await currentUser()
  if (!user) {
    return { ok: false, status: 401, error: 'Authentication required.' }
  }

  const db = await supabaseServer()
  if (!db) {
    return { ok: false, status: 503, error: 'Supabase is not configured.' }
  }

  // RLS on public.projects ensures Developers only see projects with assigned tasks,
  // while Admins see all projects.
  const { data: project, error } = await db
    .from('projects')
    .select('id, name, code, status')
    .eq('id', projectId)
    .maybeSingle()

  if (error) {
    return { ok: false, status: 500, error: error.message || 'Unable to verify project access.' }
  }
  if (!project) {
    return { ok: false, status: 403, error: 'You do not have access to this project vault.' }
  }

  return {
    ok: true,
    ctx: {
      user,
      db,
      project: {
        id: String(project.id),
        name: String(project.name),
        code: String(project.code),
        status: String(project.status),
      },
    },
  }
}

const SENSITIVE_AUDIT_KEYS = new Set([
  'password',
  'secret',
  'client_secret',
  'api_key',
  'api_secret',
  'value',
  'plain_value',
  'encrypted_value',
  'encrypted_payload',
  'token',
  'token_hash',
  'access_token',
  'refresh_token',
  'key',
  'encryption_key',
])

export function sanitizeVaultAuditMetadata(metadata?: Record<string, unknown>): Record<string, unknown> | null {
  if (!metadata) return null
  const clean: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(metadata)) {
    if (SENSITIVE_AUDIT_KEYS.has(k.toLowerCase())) continue
    if (v !== undefined) clean[k] = v
  }
  return Object.keys(clean).length > 0 ? clean : null
}

export async function recordVaultActivity(
  db: SupabaseClient,
  params: {
    projectId: string
    actorId: string
    resourceType: 'CREDENTIAL' | 'ENV_VAR' | 'DOCUMENT' | 'LINK'
    resourceId?: string | null
    action: string
    metadata?: Record<string, unknown>
  },
): Promise<void> {
  await db.from('project_resource_activity').insert({
    project_id: params.projectId,
    actor_id: params.actorId,
    resource_type: params.resourceType,
    resource_id: params.resourceId ?? null,
    action: params.action,
    metadata: sanitizeVaultAuditMetadata(params.metadata),
  })
}

const EXT_TO_MIME: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  zip: 'application/zip',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  svg: 'image/svg+xml',
}

export function normalizeVaultDocumentMime(rawMime: string, fileName: string): string {
  const cleaned = rawMime.trim().toLowerCase().split(';')[0]
  if (cleaned === 'image/jpg') return 'image/jpeg'
  if (cleaned === 'application/x-zip-compressed') return 'application/zip'
  if (cleaned && cleaned !== 'application/octet-stream' && (VAULT_DOCUMENT_MIME_TYPES as readonly string[]).includes(cleaned)) {
    return cleaned
  }
  const ext = fileName.split('.').pop()?.toLowerCase() || ''
  return EXT_TO_MIME[ext] || cleaned || 'application/octet-stream'
}

export function validateVaultDocumentBytes(mime: string, bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false
  if (mime === 'application/pdf') {
    return bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46
  }
  if (mime === 'image/png') {
    return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  }
  if (mime === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  }
  if (
    mime === 'application/zip' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ) {
    return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
  }
  if (mime === 'application/msword' || mime === 'application/vnd.ms-excel') {
    // Classic OLE compound document header D0 CF 11 E0
    return bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0
  }
  if (mime === 'image/svg+xml') {
    const sample = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, 8192))
    if (!/<svg[\s>]/i.test(sample)) return false
    // Block embedded scripts / event handlers in SVG uploads
    if (/<script\b|javascript:|on\w+\s*=/i.test(sample)) return false
    return true
  }
  if (mime === 'text/plain' || mime === 'text/markdown' || mime === 'text/csv' || mime === 'application/json') {
    for (let i = 0; i < Math.min(bytes.length, 512); i += 1) {
      if (bytes[i] === 0) return false
    }
    return true
  }
  return false
}

export function validateVaultDocumentUpload(
  file: { name: string; type: string; size: number },
  bytes: Uint8Array,
): { ok: true; mime: string; safeName: string } | { ok: false; error: string } {
  if (file.size <= 0 || bytes.length === 0) {
    return { ok: false, error: 'Uploaded file is empty.' }
  }
  if (file.size > VAULT_DOCUMENT_MAX_BYTES || bytes.length > VAULT_DOCUMENT_MAX_BYTES) {
    return { ok: false, error: 'File exceeds the 25 MiB size limit.' }
  }
  const mime = normalizeVaultDocumentMime(file.type, file.name)
  if (!(VAULT_DOCUMENT_MIME_TYPES as readonly string[]).includes(mime)) {
    return {
      ok: false,
      error: 'Unsupported file format. Allowed: PDF, DOC, DOCX, XLS, XLSX, CSV, TXT, MD, JSON, ZIP, PNG, JPG, SVG.',
    }
  }
  if (!validateVaultDocumentBytes(mime, bytes)) {
    return { ok: false, error: 'File contents do not match the declared file type or contain unsafe content.' }
  }
  return { ok: true, mime, safeName: sanitizeStorageFileName(file.name) }
}

export function buildVaultDocumentPath(projectId: string, safeName: string): string {
  return `${projectId}/${randomUUID()}-${safeName}`
}

export async function createVaultDocumentSignedUrl(
  db: SupabaseClient,
  storagePath: string,
  expiresInSeconds = 120,
): Promise<string | null> {
  const { data, error } = await db.storage
    .from(VAULT_DOCUMENT_BUCKET)
    .createSignedUrl(storagePath, expiresInSeconds)
  if (error || !data?.signedUrl) return null
  return data.signedUrl
}

export type VaultBundleSection = 'credentials' | 'env-vars' | 'documents' | 'links' | 'activity'

export interface VaultBundleData {
  credentials?: VaultCredentialSummary[]
  variables?: VaultEnvVarItem[]
  documents?: VaultDocumentItem[]
  links?: VaultLinkItem[]
  activity?: VaultActivityItem[]
  error?: { code?: string; message?: string }
}

const ALL_VAULT_SECTIONS: VaultBundleSection[] = ['credentials', 'env-vars', 'documents', 'links', 'activity']

/**
 * Loads masked Project Vault metadata & activity in a single parallel batch using the
 * caller's RLS-enforced Supabase client. NEVER selects encrypted_payload or encrypted_value.
 */
export async function loadProjectVaultBundle(
  db: SupabaseClient,
  projectId: string,
  sections: VaultBundleSection[] = ALL_VAULT_SECTIONS,
  activityLimit = 100,
): Promise<VaultBundleData> {
  const wanted = new Set(sections)
  const [credRes, envRes, docRes, linkRes, actRes] = await Promise.all([
    wanted.has('credentials')
      ? db
          .from('project_credentials')
          .select(
            'id,project_id,name,category,account_url,notes,tags,secret_field_names,created_by,updated_by,created_at,updated_at,creator:profiles!project_credentials_created_by_fkey(full_name),updater:profiles!project_credentials_updated_by_fkey(full_name)',
          )
          .eq('project_id', projectId)
          .order('updated_at', { ascending: false })
          .limit(500)
      : Promise.resolve({ data: null, error: null }),
    wanted.has('env-vars')
      ? db
          .from('project_environment_variables')
          .select(
            'id,project_id,environment,env_key,plain_value,is_secret,description,created_by,updated_by,created_at,updated_at,creator:profiles!project_environment_variables_created_by_fkey(full_name),updater:profiles!project_environment_variables_updated_by_fkey(full_name)',
          )
          .eq('project_id', projectId)
          .order('environment', { ascending: true })
          .order('env_key', { ascending: true })
          .limit(1000)
      : Promise.resolve({ data: null, error: null }),
    wanted.has('documents')
      ? db
          .from('project_documents')
          .select(
            'id,project_id,name,category,description,tags,file_name,size_bytes,content_type,uploaded_by,created_at,updated_at,uploader:profiles!project_documents_uploaded_by_fkey(full_name)',
          )
          .eq('project_id', projectId)
          .order('updated_at', { ascending: false })
          .limit(500)
      : Promise.resolve({ data: null, error: null }),
    wanted.has('links')
      ? db
          .from('project_links')
          .select(
            'id,project_id,name,url,category,description,tags,created_by,updated_by,created_at,updated_at,creator:profiles!project_links_created_by_fkey(full_name),updater:profiles!project_links_updated_by_fkey(full_name)',
          )
          .eq('project_id', projectId)
          .order('updated_at', { ascending: false })
          .limit(500)
      : Promise.resolve({ data: null, error: null }),
    wanted.has('activity')
      ? db
          .from('project_resource_activity')
          .select(
            'id,project_id,actor_id,resource_type,resource_id,action,metadata,created_at,actor:profiles!project_resource_activity_actor_id_fkey(full_name)',
          )
          .eq('project_id', projectId)
          .order('created_at', { ascending: false })
          .limit(activityLimit)
      : Promise.resolve({ data: null, error: null }),
  ])

  const firstError = credRes.error || envRes.error || docRes.error || linkRes.error || actRes.error
  if (firstError) {
    return { error: firstError }
  }

  const result: VaultBundleData = {}

  if (wanted.has('credentials')) {
    result.credentials = (credRes.data || []).map(row => {
      const rec = row as Record<string, unknown>
      const creator = rec.creator as { full_name?: string } | null
      const updater = rec.updater as { full_name?: string } | null
      return {
        id: String(rec.id),
        project_id: String(rec.project_id),
        name: String(rec.name),
        category: String(rec.category),
        account_url: (rec.account_url as string | null) ?? null,
        notes: (rec.notes as string | null) ?? null,
        tags: Array.isArray(rec.tags) ? rec.tags.map(String) : [],
        secret_field_names: Array.isArray(rec.secret_field_names) ? rec.secret_field_names.map(String) : [],
        created_by: (rec.created_by as string | null) ?? null,
        updated_by: (rec.updated_by as string | null) ?? null,
        created_by_name: creator?.full_name || undefined,
        updated_by_name: updater?.full_name || undefined,
        created_at: String(rec.created_at),
        updated_at: String(rec.updated_at),
      }
    })
  }

  if (wanted.has('env-vars')) {
    result.variables = (envRes.data || []).map(row => {
      const rec = row as Record<string, unknown>
      const isSecret = Boolean(rec.is_secret)
      const creator = rec.creator as { full_name?: string } | null
      const updater = rec.updater as { full_name?: string } | null
      return {
        id: String(rec.id),
        project_id: String(rec.project_id),
        environment: String(rec.environment),
        env_key: String(rec.env_key),
        value: isSecret ? MASKED_SECRET_VALUE : String(rec.plain_value ?? ''),
        is_secret: isSecret,
        description: (rec.description as string | null) ?? null,
        can_reveal: true,
        created_by: (rec.created_by as string | null) ?? null,
        updated_by: (rec.updated_by as string | null) ?? null,
        created_by_name: creator?.full_name || undefined,
        updated_by_name: updater?.full_name || undefined,
        created_at: String(rec.created_at),
        updated_at: String(rec.updated_at),
      }
    })
  }

  if (wanted.has('documents')) {
    result.documents = (docRes.data || []).map(row => {
      const rec = row as Record<string, unknown>
      const uploader = rec.uploader as { full_name?: string } | null
      const contentType = String(rec.content_type)
      return {
        id: String(rec.id),
        project_id: String(rec.project_id),
        name: String(rec.name),
        category: String(rec.category),
        description: (rec.description as string | null) ?? null,
        tags: Array.isArray(rec.tags) ? rec.tags.map(String) : [],
        file_name: String(rec.file_name),
        size_bytes: Number(rec.size_bytes),
        content_type: contentType,
        uploaded_by: (rec.uploaded_by as string | null) ?? null,
        uploaded_by_name: uploader?.full_name || undefined,
        created_at: String(rec.created_at),
        updated_at: String(rec.updated_at),
        can_preview: canPreviewMimeType(contentType),
      }
    })
  }

  if (wanted.has('links')) {
    result.links = (linkRes.data || []).map(row => {
      const rec = row as Record<string, unknown>
      const creator = rec.creator as { full_name?: string } | null
      const updater = rec.updater as { full_name?: string } | null
      return {
        id: String(rec.id),
        project_id: String(rec.project_id),
        name: String(rec.name),
        url: String(rec.url),
        category: String(rec.category),
        description: (rec.description as string | null) ?? null,
        tags: Array.isArray(rec.tags) ? rec.tags.map(String) : [],
        created_by: (rec.created_by as string | null) ?? null,
        updated_by: (rec.updated_by as string | null) ?? null,
        created_by_name: creator?.full_name || undefined,
        updated_by_name: updater?.full_name || undefined,
        created_at: String(rec.created_at),
        updated_at: String(rec.updated_at),
      }
    })
  }

  if (wanted.has('activity')) {
    result.activity = (actRes.data || []).map(row => {
      const rec = row as Record<string, unknown>
      const actor = rec.actor as { full_name?: string } | null
      return {
        id: String(rec.id),
        project_id: String(rec.project_id),
        actor_id: (rec.actor_id as string | null) ?? null,
        actor_name: actor?.full_name || 'System',
        resource_type: String(rec.resource_type) as VaultActivityItem['resource_type'],
        resource_id: (rec.resource_id as string | null) ?? null,
        action: String(rec.action),
        metadata: (rec.metadata as Record<string, unknown> | null) ?? null,
        created_at: String(rec.created_at),
      }
    })
  }

  return result
}
