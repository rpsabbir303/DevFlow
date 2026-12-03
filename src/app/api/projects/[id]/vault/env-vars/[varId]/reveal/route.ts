import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { isProductionEnvironment } from '@/lib/vault/constants'
import { decryptString, VaultDecryptionError, VaultEncryptionConfigError } from '@/lib/vault/crypto'
import { authorizeProjectVault, recordVaultActivity } from '@/lib/vault/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

const revealSchema = z
  .object({
    action: z.enum(['reveal', 'copy']).optional(),
  })
  .optional()

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; varId: string }> },
) {
  const { id: projectId, varId } = await params
  if (!z.uuid().safeParse(varId).success) {
    return NextResponse.json({ error: 'Invalid variable ID.' }, { status: 400 })
  }

  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const rawBody = await request.json().catch(() => ({}))
  const parsed = revealSchema.safeParse(rawBody)
  const actionType = parsed.success && parsed.data?.action === 'copy' ? 'copy' : 'reveal'

  const { db, user } = auth.ctx
  const { data: row, error } = await db
    .from('project_environment_variables')
    .select('id, environment, env_key, plain_value, encrypted_value, is_secret')
    .eq('id', varId)
    .eq('project_id', projectId)
    .maybeSingle()

  if (error) {
    return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })
  }
  if (!row) {
    return NextResponse.json({ error: 'Environment variable not found.' }, { status: 404 })
  }

  if (row.is_secret && isProductionEnvironment(String(row.environment)) && user.role !== 'ADMIN') {
    return NextResponse.json(
      { error: 'Production secret variables require Administrator access.' },
      { status: 403 },
    )
  }

  let value: string
  if (row.is_secret) {
    try {
      value = decryptString(row.encrypted_value, projectId)
    } catch (err) {
      if (err instanceof VaultEncryptionConfigError) {
        return NextResponse.json({ error: err.message }, { status: 503 })
      }
      if (err instanceof VaultDecryptionError) {
        return NextResponse.json({ error: err.message }, { status: 500 })
      }
      return NextResponse.json({ error: 'Unable to decrypt environment variable.' }, { status: 500 })
    }
  } else {
    value = String(row.plain_value ?? '')
  }

  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'ENV_VAR',
    resourceId: varId,
    action: actionType === 'copy' ? 'Environment variable copied' : 'Environment variable revealed',
    metadata: { env_key: row.env_key, environment: row.environment },
  })

  return NextResponse.json(
    { ok: true, value },
    { headers: { 'Cache-Control': 'private, no-store, no-cache, must-revalidate' } },
  )
}
