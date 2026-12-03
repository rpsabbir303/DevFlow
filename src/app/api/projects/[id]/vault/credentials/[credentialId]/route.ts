import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import {
  CREDENTIAL_CATEGORIES,
  validateVaultUrl,
  type CredentialSecretPayload,
} from '@/lib/vault/constants'
import {
  decryptJson,
  encryptJson,
  VAULT_ENCRYPTION_VERSION,
  VaultDecryptionError,
  VaultEncryptionConfigError,
} from '@/lib/vault/crypto'
import { authorizeProjectVault, recordVaultActivity } from '@/lib/vault/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

const customFieldSchema = z.object({
  label: z.string().trim().min(1).max(80),
  value: z.string().max(4000),
  is_secret: z.boolean().optional(),
})

const patchSchema = z.object({
  name: z.string().trim().min(2).max(140).optional(),
  category: z.enum(CREDENTIAL_CATEGORIES).optional(),
  account_url: z.string().trim().max(500).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  username: z.string().max(500).optional().nullable(),
  password: z.string().max(4000).optional().nullable(),
  client_id: z.string().max(1000).optional().nullable(),
  client_secret: z.string().max(4000).optional().nullable(),
  api_key: z.string().max(4000).optional().nullable(),
  api_secret: z.string().max(4000).optional().nullable(),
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

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; credentialId: string }> },
) {
  const { id: projectId, credentialId } = await params
  if (!z.uuid().safeParse(credentialId).success) {
    return NextResponse.json({ error: 'Invalid credential ID.' }, { status: 400 })
  }

  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const parsed = patchSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid update data' }, { status: 400 })
  }

  const { db, user } = auth.ctx
  const { data: existing, error: fetchError } = await db
    .from('project_credentials')
    .select('id, name, category, encrypted_payload')
    .eq('id', credentialId)
    .eq('project_id', projectId)
    .maybeSingle()

  if (fetchError) {
    return NextResponse.json({ error: formatDatabaseError(fetchError) }, { status: databaseErrorStatus(fetchError, 500) })
  }
  if (!existing) {
    return NextResponse.json({ error: 'Credential not found.' }, { status: 404 })
  }

  const updateData: Record<string, unknown> = {
    updated_by: user.id,
    updated_at: new Date().toISOString(),
  }

  if (parsed.data.name !== undefined) updateData.name = parsed.data.name
  if (parsed.data.category !== undefined) updateData.category = parsed.data.category
  if (parsed.data.notes !== undefined) updateData.notes = parsed.data.notes || null
  if (parsed.data.tags !== undefined) updateData.tags = parsed.data.tags

  if (parsed.data.account_url !== undefined) {
    if (!parsed.data.account_url) {
      updateData.account_url = null
    } else {
      const urlCheck = validateVaultUrl(parsed.data.account_url)
      if (!urlCheck.ok) return NextResponse.json({ error: urlCheck.error }, { status: 400 })
      updateData.account_url = urlCheck.url
    }
  }

  const hasSecretUpdates =
    parsed.data.username !== undefined ||
    parsed.data.password !== undefined ||
    parsed.data.client_id !== undefined ||
    parsed.data.client_secret !== undefined ||
    parsed.data.api_key !== undefined ||
    parsed.data.api_secret !== undefined ||
    parsed.data.custom_fields !== undefined

  if (hasSecretUpdates) {
    try {
      const currentSecrets = decryptJson<CredentialSecretPayload>(existing.encrypted_payload, projectId)
      const merged: CredentialSecretPayload = {
        username: parsed.data.username !== undefined ? parsed.data.username || undefined : currentSecrets.username,
        password: parsed.data.password !== undefined ? parsed.data.password || undefined : currentSecrets.password,
        client_id: parsed.data.client_id !== undefined ? parsed.data.client_id || undefined : currentSecrets.client_id,
        client_secret:
          parsed.data.client_secret !== undefined ? parsed.data.client_secret || undefined : currentSecrets.client_secret,
        api_key: parsed.data.api_key !== undefined ? parsed.data.api_key || undefined : currentSecrets.api_key,
        api_secret: parsed.data.api_secret !== undefined ? parsed.data.api_secret || undefined : currentSecrets.api_secret,
        custom_fields:
          parsed.data.custom_fields !== undefined
            ? parsed.data.custom_fields.filter(f => f.label.trim())
            : currentSecrets.custom_fields,
      }
      const reencrypted = encryptJson(merged, projectId)
      updateData.encrypted_payload = reencrypted
      updateData.secret_field_names = collectPopulatedFieldNames(merged)
      updateData.encryption_version = VAULT_ENCRYPTION_VERSION
      updateData.encryption_key_id = reencrypted.kid
    } catch (err) {
      if (err instanceof VaultEncryptionConfigError) {
        return NextResponse.json({ error: err.message }, { status: 503 })
      }
      if (err instanceof VaultDecryptionError) {
        return NextResponse.json({ error: err.message }, { status: 500 })
      }
      return NextResponse.json({ error: 'Unable to update encrypted credential.' }, { status: 500 })
    }
  }

  const { data: updated, error: updateError } = await db
    .from('project_credentials')
    .update(updateData)
    .eq('id', credentialId)
    .eq('project_id', projectId)
    .select('id,project_id,name,category,account_url,notes,tags,secret_field_names,created_by,updated_by,created_at,updated_at')
    .single()

  if (updateError) {
    return NextResponse.json({ error: formatDatabaseError(updateError) }, { status: databaseErrorStatus(updateError, 500) })
  }

  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'CREDENTIAL',
    resourceId: credentialId,
    action: 'Credential updated',
    metadata: { name: updated.name, category: updated.category },
  })

  return NextResponse.json({ ok: true, credential: updated }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; credentialId: string }> },
) {
  const { id: projectId, credentialId } = await params
  if (!z.uuid().safeParse(credentialId).success) {
    return NextResponse.json({ error: 'Invalid credential ID.' }, { status: 400 })
  }

  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const { db, user } = auth.ctx
  const { data: existing, error: fetchError } = await db
    .from('project_credentials')
    .select('id, name, category, created_by')
    .eq('id', credentialId)
    .eq('project_id', projectId)
    .maybeSingle()

  if (fetchError) {
    return NextResponse.json({ error: formatDatabaseError(fetchError) }, { status: databaseErrorStatus(fetchError, 500) })
  }
  if (!existing) {
    return NextResponse.json({ error: 'Credential not found.' }, { status: 404 })
  }
  if (user.role !== 'ADMIN' && existing.created_by !== user.id) {
    return NextResponse.json({ error: 'Only an Admin or the creator can delete this credential.' }, { status: 403 })
  }

  const { error: deleteError } = await db
    .from('project_credentials')
    .delete()
    .eq('id', credentialId)
    .eq('project_id', projectId)

  if (deleteError) {
    return NextResponse.json({ error: formatDatabaseError(deleteError) }, { status: databaseErrorStatus(deleteError, 500) })
  }

  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'CREDENTIAL',
    resourceId: credentialId,
    action: 'Credential deleted',
    metadata: { name: existing.name, category: existing.category },
  })

  return NextResponse.json({ ok: true })
}
