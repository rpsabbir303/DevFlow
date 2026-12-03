import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import {
  CREDENTIAL_CATEGORIES,
  validateVaultUrl,
  type CredentialSecretPayload,
} from '@/lib/vault/constants'
import {
  encryptJson,
  VAULT_ENCRYPTION_VERSION,
  VaultEncryptionConfigError,
} from '@/lib/vault/crypto'
import { authorizeProjectVault, recordVaultActivity } from '@/lib/vault/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

const customFieldSchema = z.object({
  label: z.string().trim().min(1).max(80),
  value: z.string().max(4000),
  is_secret: z.boolean().optional(),
})

const createSchema = z.object({
  name: z.string().trim().min(2, 'Credential name is required').max(140),
  category: z.enum(CREDENTIAL_CATEGORIES),
  account_url: z.string().trim().max(500).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  username: z.string().max(500).optional(),
  password: z.string().max(4000).optional(),
  client_id: z.string().max(1000).optional(),
  client_secret: z.string().max(4000).optional(),
  api_key: z.string().max(4000).optional(),
  api_secret: z.string().max(4000).optional(),
  custom_fields: z.array(customFieldSchema).max(20).optional(),
})

function collectPopulatedFieldNames(payload: CredentialSecretPayload): string[] {
  const names: string[] = []
  if (payload.username) names.push('username')
  if (payload.password) names.push('password')
  if (payload.client_id) names.push('client_id')
  if (payload.client_secret) names.push('client_secret')
  if (payload.api_key) names.push('api_key')
  if (payload.api_secret) names.push('api_secret')
  if (payload.custom_fields?.length) {
    for (const f of payload.custom_fields) {
      if (f.label.trim()) names.push(`custom:${f.label.trim()}`)
    }
  }
  return names
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = await params
  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const { db } = auth.ctx
  const category = request.nextUrl.searchParams.get('category')?.trim()
  const search = request.nextUrl.searchParams.get('search')?.trim().toLowerCase()

  // Explicitly select metadata columns only — NEVER select encrypted_payload in list responses.
  let query = db
    .from('project_credentials')
    .select(
      'id,project_id,name,category,account_url,notes,tags,secret_field_names,created_by,updated_by,created_at,updated_at,creator:profiles!project_credentials_created_by_fkey(full_name),updater:profiles!project_credentials_updated_by_fkey(full_name)',
    )
    .eq('project_id', projectId)
    .order('updated_at', { ascending: false })
    .limit(500)

  if (category) query = query.eq('category', category)

  const { data, error } = await query
  if (error) {
    return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })
  }

  let rows = (data || []).map(row => {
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

  if (search) {
    rows = rows.filter(
      r =>
        r.name.toLowerCase().includes(search) ||
        r.category.toLowerCase().includes(search) ||
        (r.notes || '').toLowerCase().includes(search) ||
        r.tags.some(t => t.toLowerCase().includes(search)),
    )
  }

  return NextResponse.json({ credentials: rows }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = await params
  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const parsed = createSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid credential data' }, { status: 400 })
  }

  let safeUrl: string | null = null
  if (parsed.data.account_url) {
    const urlCheck = validateVaultUrl(parsed.data.account_url)
    if (!urlCheck.ok) return NextResponse.json({ error: urlCheck.error }, { status: 400 })
    safeUrl = urlCheck.url
  }

  const secretPayload: CredentialSecretPayload = {
    username: parsed.data.username?.trim() || undefined,
    password: parsed.data.password || undefined,
    client_id: parsed.data.client_id?.trim() || undefined,
    client_secret: parsed.data.client_secret || undefined,
    api_key: parsed.data.api_key || undefined,
    api_secret: parsed.data.api_secret || undefined,
    custom_fields: parsed.data.custom_fields?.filter(f => f.label.trim()) || undefined,
  }

  let encrypted
  try {
    encrypted = encryptJson(secretPayload, projectId)
  } catch (err) {
    if (err instanceof VaultEncryptionConfigError) {
      return NextResponse.json({ error: err.message }, { status: 503 })
    }
    return NextResponse.json({ error: 'Failed to encrypt credential secrets.' }, { status: 500 })
  }

  const { db, user } = auth.ctx
  const now = new Date().toISOString()
  const secretFieldNames = collectPopulatedFieldNames(secretPayload)

  const { data, error } = await db
    .from('project_credentials')
    .insert({
      project_id: projectId,
      name: parsed.data.name,
      category: parsed.data.category,
      account_url: safeUrl,
      notes: parsed.data.notes || null,
      tags: parsed.data.tags || [],
      encrypted_payload: encrypted,
      secret_field_names: secretFieldNames,
      encryption_version: VAULT_ENCRYPTION_VERSION,
      encryption_key_id: encrypted.kid,
      created_by: user.id,
      updated_by: user.id,
      created_at: now,
      updated_at: now,
    })
    .select('id,project_id,name,category,account_url,notes,tags,secret_field_names,created_by,updated_by,created_at,updated_at')
    .single()

  if (error) {
    return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })
  }

  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'CREDENTIAL',
    resourceId: String(data.id),
    action: 'Credential created',
    metadata: { name: parsed.data.name, category: parsed.data.category },
  })

  return NextResponse.json({ ok: true, credential: data }, { status: 201, headers: { 'Cache-Control': 'private, no-store' } })
}
