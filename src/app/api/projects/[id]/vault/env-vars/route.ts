import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import {
  isProductionEnvironment,
  MASKED_SECRET_VALUE,
  normalizeEnvironmentName,
} from '@/lib/vault/constants'
import {
  encryptString,
  VAULT_ENCRYPTION_VERSION,
  VaultEncryptionConfigError,
} from '@/lib/vault/crypto'
import { ENV_KEY_PATTERN, isUnsafePublicServiceKey } from '@/lib/vault/env-file'
import { authorizeProjectVault, recordVaultActivity } from '@/lib/vault/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

const createSchema = z.object({
  env_key: z
    .string()
    .trim()
    .min(1, 'Variable key is required')
    .max(120)
    .regex(ENV_KEY_PATTERN, 'Key must start with a letter or underscore and contain only letters, numbers, and underscores.'),
  value: z.string().max(10000),
  environment: z.string().trim().min(1, 'Environment is required').max(40),
  description: z.string().trim().max(500).optional().nullable(),
  is_secret: z.boolean().default(true),
})

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = await params
  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const { db, user } = auth.ctx
  const envFilter = request.nextUrl.searchParams.get('environment')?.trim()
  const search = request.nextUrl.searchParams.get('search')?.trim().toLowerCase()

  // NEVER select encrypted_value in list queries; secret values are always masked here.
  let query = db
    .from('project_environment_variables')
    .select(
      'id,project_id,environment,env_key,plain_value,is_secret,description,created_by,updated_by,created_at,updated_at,creator:profiles!project_environment_variables_created_by_fkey(full_name),updater:profiles!project_environment_variables_updated_by_fkey(full_name)',
    )
    .eq('project_id', projectId)
    .order('environment', { ascending: true })
    .order('env_key', { ascending: true })
    .limit(1000)

  if (envFilter) query = query.eq('environment', normalizeEnvironmentName(envFilter))

  const { data, error } = await query
  if (error) {
    return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })
  }

  let rows = (data || []).map(row => {
    const rec = row as Record<string, unknown>
    const isSecret = Boolean(rec.is_secret)
    const environment = String(rec.environment)
    const creator = rec.creator as { full_name?: string } | null
    const updater = rec.updater as { full_name?: string } | null
    return {
      id: String(rec.id),
      project_id: String(rec.project_id),
      environment,
      env_key: String(rec.env_key),
      value: isSecret ? MASKED_SECRET_VALUE : String(rec.plain_value ?? ''),
      is_secret: isSecret,
      description: (rec.description as string | null) ?? null,
      can_reveal: !isSecret || user.role === 'ADMIN' || !isProductionEnvironment(environment),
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
        r.env_key.toLowerCase().includes(search) ||
        r.environment.toLowerCase().includes(search) ||
        (r.description || '').toLowerCase().includes(search),
    )
  }

  return NextResponse.json({ variables: rows }, { headers: { 'Cache-Control': 'private, no-store' } })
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
    return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid variable data' }, { status: 400 })
  }

  if (isUnsafePublicServiceKey(parsed.data.env_key)) {
    return NextResponse.json(
      { error: `"${parsed.data.env_key}" cannot be stored as a NEXT_PUBLIC_ variable.` },
      { status: 400 },
    )
  }

  const environment = normalizeEnvironmentName(parsed.data.environment)
  const { db, user } = auth.ctx

  if (parsed.data.is_secret && isProductionEnvironment(environment) && user.role !== 'ADMIN') {
    return NextResponse.json(
      { error: 'Only Administrators can create Production secret variables.' },
      { status: 403 },
    )
  }

  let encryptedValue = null
  let encryptionVersion: number | null = null
  let encryptionKeyId: string | null = null

  if (parsed.data.is_secret) {
    try {
      encryptedValue = encryptString(parsed.data.value, projectId)
      encryptionVersion = VAULT_ENCRYPTION_VERSION
      encryptionKeyId = encryptedValue.kid
    } catch (err) {
      if (err instanceof VaultEncryptionConfigError) {
        return NextResponse.json({ error: err.message }, { status: 503 })
      }
      return NextResponse.json({ error: 'Unable to encrypt secret variable.' }, { status: 500 })
    }
  }

  const now = new Date().toISOString()
  const { data, error } = await db
    .from('project_environment_variables')
    .insert({
      project_id: projectId,
      environment,
      env_key: parsed.data.env_key,
      plain_value: parsed.data.is_secret ? null : parsed.data.value,
      encrypted_value: encryptedValue,
      is_secret: parsed.data.is_secret,
      description: parsed.data.description || null,
      encryption_version: encryptionVersion,
      encryption_key_id: encryptionKeyId,
      created_by: user.id,
      updated_by: user.id,
      created_at: now,
      updated_at: now,
    })
    .select('id,project_id,environment,env_key,plain_value,is_secret,description,created_by,updated_by,created_at,updated_at')
    .single()

  if (error) {
    const isDuplicate = error.code === '23505'
    return NextResponse.json(
      { error: isDuplicate ? `Variable "${parsed.data.env_key}" already exists in ${environment}.` : formatDatabaseError(error) },
      { status: isDuplicate ? 409 : databaseErrorStatus(error, 500) },
    )
  }

  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'ENV_VAR',
    resourceId: String(data.id),
    action: 'Environment variable created',
    metadata: { env_key: parsed.data.env_key, environment, is_secret: parsed.data.is_secret },
  })

  return NextResponse.json(
    {
      ok: true,
      variable: {
        ...data,
        value: data.is_secret ? MASKED_SECRET_VALUE : String(data.plain_value ?? ''),
        can_reveal: !data.is_secret || user.role === 'ADMIN' || !isProductionEnvironment(environment),
      },
    },
    { status: 201, headers: { 'Cache-Control': 'private, no-store' } },
  )
}
