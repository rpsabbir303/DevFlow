import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { isProductionEnvironment, normalizeEnvironmentName } from '@/lib/vault/constants'
import { encryptString, VAULT_ENCRYPTION_VERSION, VaultEncryptionConfigError } from '@/lib/vault/crypto'
import { parseEnvFile } from '@/lib/vault/env-file'
import { authorizeProjectVault, recordVaultActivity } from '@/lib/vault/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

const importSchema = z.object({
  environment: z.string().trim().min(1).max(40),
  content: z.string().min(1, 'Provide .env file content to import'),
  overwrite: z.boolean().optional().default(false),
})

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

  const parsed = importSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid import request' }, { status: 400 })
  }

  const environment = normalizeEnvironmentName(parsed.data.environment)
  const { db, user } = auth.ctx

  const envParsed = parseEnvFile(parsed.data.content)
  if (!envParsed.ok) {
    return NextResponse.json(
      { error: envParsed.errors[0] || 'Unable to parse .env content', details: envParsed.errors },
      { status: 400 },
    )
  }

  const hasSecrets = envParsed.entries.some(e => e.is_secret)
  if (hasSecrets && isProductionEnvironment(environment) && user.role !== 'ADMIN') {
    return NextResponse.json(
      { error: 'Only Administrators can import Production secret variables.' },
      { status: 403 },
    )
  }

  const now = new Date().toISOString()
  let rows: Record<string, unknown>[]
  try {
    rows = envParsed.entries.map(entry => {
      if (entry.is_secret) {
        const enc = encryptString(entry.value, projectId)
        return {
          project_id: projectId,
          environment,
          env_key: entry.key,
          plain_value: null,
          encrypted_value: enc,
          is_secret: true,
          encryption_version: VAULT_ENCRYPTION_VERSION,
          encryption_key_id: enc.kid,
          created_by: user.id,
          updated_by: user.id,
          updated_at: now,
        }
      }
      return {
        project_id: projectId,
        environment,
        env_key: entry.key,
        plain_value: entry.value,
        encrypted_value: null,
        is_secret: false,
        encryption_version: null,
        encryption_key_id: null,
        created_by: user.id,
        updated_by: user.id,
        updated_at: now,
      }
    })
  } catch (err) {
    if (err instanceof VaultEncryptionConfigError) {
      return NextResponse.json({ error: err.message }, { status: 503 })
    }
    return NextResponse.json({ error: 'Unable to encrypt imported variables.' }, { status: 500 })
  }

  if (parsed.data.overwrite) {
    const { data: existingRows, error: existingErr } = await db
      .from('project_environment_variables')
      .select('id, env_key')
      .eq('project_id', projectId)
      .eq('environment', environment)
      .in(
        'env_key',
        envParsed.entries.map(e => e.key),
      )

    if (existingErr) {
      return NextResponse.json(
        { error: formatDatabaseError(existingErr) },
        { status: databaseErrorStatus(existingErr, 500) },
      )
    }

    const existingByKey = new Map<string, string>()
    for (const r of existingRows || []) {
      existingByKey.set(String(r.env_key), String(r.id))
    }

    const toInsert = rows.filter(r => !existingByKey.has(String(r.env_key)))
    const toUpdate = rows.filter(r => existingByKey.has(String(r.env_key)))

    if (toInsert.length > 0) {
      const { error: insertErr } = await db.from('project_environment_variables').insert(toInsert)
      if (insertErr) {
        return NextResponse.json(
          { error: formatDatabaseError(insertErr) },
          { status: databaseErrorStatus(insertErr, 500) },
        )
      }
    }

    // Update existing keys WITHOUT touching immutable created_by
    for (const row of toUpdate) {
      const existingId = existingByKey.get(String(row.env_key))!
      const updatePayload = { ...row }
      delete updatePayload.created_by
      delete updatePayload.project_id
      const { error: updateErr } = await db
        .from('project_environment_variables')
        .update(updatePayload)
        .eq('id', existingId)
        .eq('project_id', projectId)
      if (updateErr) {
        return NextResponse.json(
          { error: formatDatabaseError(updateErr) },
          { status: databaseErrorStatus(updateErr, 500) },
        )
      }
    }
  } else {
    const { error } = await db.from('project_environment_variables').insert(rows)
    if (error) {
      const isDuplicate = error.code === '23505'
      return NextResponse.json(
        {
          error: isDuplicate
            ? 'One or more keys already exist in this environment. Enable "Overwrite existing keys" to replace them.'
            : formatDatabaseError(error),
        },
        { status: isDuplicate ? 409 : databaseErrorStatus(error, 500) },
      )
    }
  }

  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'ENV_VAR',
    action: 'Environment imported',
    metadata: { environment, count: envParsed.entries.length, overwrite: parsed.data.overwrite },
  })

  return NextResponse.json({ ok: true, imported: envParsed.entries.length, environment })
}
