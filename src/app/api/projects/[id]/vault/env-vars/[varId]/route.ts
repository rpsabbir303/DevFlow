import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import {
  isProductionEnvironment,
  MASKED_SECRET_VALUE,
  normalizeEnvironmentName,
} from '@/lib/vault/constants'
import {
  decryptString,
  encryptString,
  VAULT_ENCRYPTION_VERSION,
  VaultDecryptionError,
  VaultEncryptionConfigError,
} from '@/lib/vault/crypto'
import { ENV_KEY_PATTERN, isUnsafePublicServiceKey } from '@/lib/vault/env-file'
import { authorizeProjectVault, recordVaultActivity } from '@/lib/vault/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

const patchSchema = z.object({
  env_key: z.string().trim().min(1).max(120).regex(ENV_KEY_PATTERN).optional(),
  value: z.string().max(10000).optional(),
  environment: z.string().trim().min(1).max(40).optional(),
  description: z.string().trim().max(500).optional().nullable(),
  is_secret: z.boolean().optional(),
})

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; varId: string }> },
) {
  const { id: projectId, varId } = await params
  if (!z.uuid().safeParse(varId).success) {
    return NextResponse.json({ error: 'Invalid variable ID.' }, { status: 400 })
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
    .from('project_environment_variables')
    .select('id, environment, env_key, plain_value, encrypted_value, is_secret')
    .eq('id', varId)
    .eq('project_id', projectId)
    .maybeSingle()

  if (fetchError) {
    return NextResponse.json({ error: formatDatabaseError(fetchError) }, { status: databaseErrorStatus(fetchError, 500) })
  }
  if (!existing) {
    return NextResponse.json({ error: 'Environment variable not found.' }, { status: 404 })
  }

  const nextEnv = parsed.data.environment ? normalizeEnvironmentName(parsed.data.environment) : String(existing.environment)
  const nextKey = parsed.data.env_key ?? String(existing.env_key)
  const nextIsSecret = parsed.data.is_secret ?? Boolean(existing.is_secret)

  if (isUnsafePublicServiceKey(nextKey)) {
    return NextResponse.json(
      { error: `"${nextKey}" cannot be exposed as a NEXT_PUBLIC_ variable.` },
      { status: 400 },
    )
  }

  const touchesProdSecret =
    (existing.is_secret && isProductionEnvironment(String(existing.environment))) ||
    (nextIsSecret && isProductionEnvironment(nextEnv))

  if (touchesProdSecret && user.role !== 'ADMIN') {
    return NextResponse.json(
      { error: 'Only Administrators can modify Production secret variables.' },
      { status: 403 },
    )
  }

  const updateData: Record<string, unknown> = {
    environment: nextEnv,
    env_key: nextKey,
    is_secret: nextIsSecret,
    updated_by: user.id,
    updated_at: new Date().toISOString(),
  }
  if (parsed.data.description !== undefined) updateData.description = parsed.data.description || null

  const needValueChange = parsed.data.value !== undefined || nextIsSecret !== Boolean(existing.is_secret)
  if (needValueChange) {
    try {
      let resolvedPlain: string
      if (parsed.data.value !== undefined) {
        resolvedPlain = parsed.data.value
      } else if (existing.is_secret) {
        resolvedPlain = decryptString(existing.encrypted_value, projectId)
      } else {
        resolvedPlain = String(existing.plain_value ?? '')
      }

      if (nextIsSecret) {
        const enc = encryptString(resolvedPlain, projectId)
        updateData.plain_value = null
        updateData.encrypted_value = enc
        updateData.encryption_version = VAULT_ENCRYPTION_VERSION
        updateData.encryption_key_id = enc.kid
      } else {
        updateData.plain_value = resolvedPlain
        updateData.encrypted_value = null
        updateData.encryption_version = null
        updateData.encryption_key_id = null
      }
    } catch (err) {
      if (err instanceof VaultEncryptionConfigError) {
        return NextResponse.json({ error: err.message }, { status: 503 })
      }
      if (err instanceof VaultDecryptionError) {
        return NextResponse.json({ error: err.message }, { status: 500 })
      }
      return NextResponse.json({ error: 'Unable to update secret variable.' }, { status: 500 })
    }
  }

  const { data: updated, error: updateError } = await db
    .from('project_environment_variables')
    .update(updateData)
    .eq('id', varId)
    .eq('project_id', projectId)
    .select('id,project_id,environment,env_key,plain_value,is_secret,description,created_by,updated_by,created_at,updated_at')
    .single()

  if (updateError) {
    const isDuplicate = updateError.code === '23505'
    return NextResponse.json(
      { error: isDuplicate ? `Variable "${nextKey}" already exists in ${nextEnv}.` : formatDatabaseError(updateError) },
      { status: isDuplicate ? 409 : databaseErrorStatus(updateError, 500) },
    )
  }

  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'ENV_VAR',
    resourceId: varId,
    action: 'Environment variable updated',
    metadata: { env_key: updated.env_key, environment: updated.environment, is_secret: updated.is_secret },
  })

  return NextResponse.json(
    {
      ok: true,
      variable: {
        ...updated,
        value: updated.is_secret ? MASKED_SECRET_VALUE : String(updated.plain_value ?? ''),
        can_reveal: !updated.is_secret || user.role === 'ADMIN' || !isProductionEnvironment(String(updated.environment)),
      },
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; varId: string }> },
) {
  const { id: projectId, varId } = await params
  if (!z.uuid().safeParse(varId).success) {
    return NextResponse.json({ error: 'Invalid variable ID.' }, { status: 400 })
  }

  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const { db, user } = auth.ctx
  const { data: existing, error: fetchError } = await db
    .from('project_environment_variables')
    .select('id, environment, env_key, is_secret, created_by')
    .eq('id', varId)
    .eq('project_id', projectId)
    .maybeSingle()

  if (fetchError) {
    return NextResponse.json({ error: formatDatabaseError(fetchError) }, { status: databaseErrorStatus(fetchError, 500) })
  }
  if (!existing) {
    return NextResponse.json({ error: 'Environment variable not found.' }, { status: 404 })
  }
  if (existing.is_secret && isProductionEnvironment(String(existing.environment)) && user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Only Administrators can delete Production secret variables.' }, { status: 403 })
  }
  if (user.role !== 'ADMIN' && existing.created_by !== user.id) {
    return NextResponse.json({ error: 'Only an Admin or the creator can delete this variable.' }, { status: 403 })
  }

  const { error: deleteError } = await db
    .from('project_environment_variables')
    .delete()
    .eq('id', varId)
    .eq('project_id', projectId)

  if (deleteError) {
    return NextResponse.json({ error: formatDatabaseError(deleteError) }, { status: databaseErrorStatus(deleteError, 500) })
  }

  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'ENV_VAR',
    resourceId: varId,
    action: 'Environment variable deleted',
    metadata: { env_key: existing.env_key, environment: existing.environment },
  })

  return NextResponse.json({ ok: true })
}
