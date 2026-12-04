import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

export const WORK_ATTACHMENTS_BUCKET = 'work-attachments'
export const WORKSPACE_ASSETS_BUCKET = 'workspace-assets'

export const WORK_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024
export const WORKSPACE_ASSET_MAX_BYTES = 2 * 1024 * 1024

export const WORK_ATTACHMENT_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
  'text/plain',
  'application/zip',
] as const

export const WORKSPACE_ASSET_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'application/zip': 'zip',
}

export function sanitizeStorageFileName(fileName: string): string {
  const base = (fileName.split(/[/\\]/).pop() || '').trim()
  const cleaned = base
    .replace(/\.{2,}/g, '.')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
  return cleaned.slice(0, 80) || 'file'
}

export function normalizeMimeType(rawMime: string, fileName: string): string {
  const cleaned = rawMime.trim().toLowerCase().split(';')[0]
  if (cleaned === 'image/jpg') return 'image/jpeg'
  if (cleaned === 'application/x-zip-compressed') return 'application/zip'
  if (cleaned && cleaned !== 'application/octet-stream') return cleaned
  const ext = fileName.split('.').pop()?.toLowerCase()
  if (ext === 'png') return 'image/png'
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'webp') return 'image/webp'
  if (ext === 'pdf') return 'application/pdf'
  if (ext === 'txt') return 'text/plain'
  if (ext === 'zip') return 'application/zip'
  return cleaned || 'application/octet-stream'
}

export function matchesMagicBytes(mime: string, bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false
  if (mime === 'image/png') {
    return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  }
  if (mime === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  }
  if (mime === 'image/webp') {
    return (
      bytes.length >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    )
  }
  if (mime === 'application/pdf') {
    return bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46
  }
  if (mime === 'application/zip') {
    return (
      bytes.length >= 4 &&
      bytes[0] === 0x50 &&
      bytes[1] === 0x4b &&
      (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
    )
  }
  if (mime === 'text/plain') {
    // Reject obvious binary control bytes (allow tab/newline/CR)
    for (let i = 0; i < Math.min(bytes.length, 512); i += 1) {
      const b = bytes[i]
      if (b === 0) return false
    }
    return true
  }
  return false
}

export function validateUploadFile(
  file: { name: string; type: string; size: number },
  bytes: Uint8Array,
  bucket: typeof WORK_ATTACHMENTS_BUCKET | typeof WORKSPACE_ASSETS_BUCKET,
): { ok: true; mime: string; safeName: string; ext: string } | { ok: false; error: string } {
  const maxBytes = bucket === WORK_ATTACHMENTS_BUCKET ? WORK_ATTACHMENT_MAX_BYTES : WORKSPACE_ASSET_MAX_BYTES
  const allowed: readonly string[] = bucket === WORK_ATTACHMENTS_BUCKET ? WORK_ATTACHMENT_MIME_TYPES : WORKSPACE_ASSET_MIME_TYPES

  if (file.size <= 0 || bytes.length === 0) {
    return { ok: false, error: 'Uploaded file is empty.' }
  }
  if (file.size > maxBytes || bytes.length > maxBytes) {
    return { ok: false, error: `File exceeds the ${Math.round(maxBytes / (1024 * 1024))} MiB size limit.` }
  }
  const mime = normalizeMimeType(file.type, file.name)
  if (!allowed.includes(mime)) {
    return {
      ok: false,
      error:
        bucket === WORKSPACE_ASSETS_BUCKET
          ? 'Only PNG, JPEG, or WebP images are allowed.'
          : 'Unsupported file type. Allowed: PNG, JPEG, WebP, PDF, TXT, ZIP.',
    }
  }
  if (!matchesMagicBytes(mime, bytes)) {
    return { ok: false, error: 'File contents do not match the declared file type.' }
  }
  const safeName = sanitizeStorageFileName(file.name)
  const ext = MIME_TO_EXT[mime] || 'bin'
  return { ok: true, mime, safeName, ext }
}

export function buildWorkAttachmentPath(
  userId: string,
  parentKind: 'submissions' | 'completed_work',
  parentId: string,
  safeName: string,
): string {
  return `${userId}/${parentKind}/${parentId}/${randomUUID()}-${safeName}`
}

export function buildAssetPath(kind: 'avatar' | 'logo', userId: string, ext: string): string {
  return kind === 'logo' ? `branding/${randomUUID()}.${ext}` : `avatars/${userId}/${randomUUID()}.${ext}`
}

const workspaceAssetUrlCache = new Map<string, { url: string; expiresAt: number }>()

export async function createPrivateSignedUrl(
  db: SupabaseClient,
  bucket: typeof WORK_ATTACHMENTS_BUCKET | typeof WORKSPACE_ASSETS_BUCKET,
  path: string | null | undefined,
  expiresInSeconds = 300,
): Promise<string | null> {
  if (!path) return null
  const { data, error } = await db.storage.from(bucket).createSignedUrl(path, expiresInSeconds)
  if (error || !data?.signedUrl) return null
  return data.signedUrl
}

/**
 * Caches private signed URLs for active-user workspace assets (avatars/logo) whose
 * storage paths contain random UUIDs, preventing repeated Storage API calls across navigations
 * and preserving browser image caching across page transitions.
 */
export async function getCachedWorkspaceAssetUrl(
  db: SupabaseClient,
  path: string | null | undefined,
  expiresInSeconds = 300,
): Promise<string | null> {
  if (!path) return null
  const now = Date.now()
  const cached = workspaceAssetUrlCache.get(path)
  if (cached && cached.expiresAt > now) {
    return cached.url
  }
  const signedUrl = await createPrivateSignedUrl(db, WORKSPACE_ASSETS_BUCKET, path, expiresInSeconds)
  if (!signedUrl) return null
  if (workspaceAssetUrlCache.size >= 500) {
    workspaceAssetUrlCache.clear()
  }
  const ttlMs = Math.min(180_000, Math.max(15_000, Math.floor((expiresInSeconds * 1000) / 2)))
  workspaceAssetUrlCache.set(path, { url: signedUrl, expiresAt: now + ttlMs })
  return signedUrl
}
