import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import type { CredentialSecretPayload } from '@/lib/vault/constants'
import { decryptJson, VaultDecryptionError, VaultEncryptionConfigError } from '@/lib/vault/crypto'
import { authorizeProjectVault, recordVaultActivity } from '@/lib/vault/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

const revealSchema = z
  .object({
    action: z.enum(['reveal', 'copy']).optional(),
    field: z.string().trim().max(80).optional(),
  })
  .optional()

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; credentialId: string }> },
) {
  const { id: projectId, credentialId } = await params
  if (!z.uuid().safeParse(credentialId).success) {
    return NextResponse.json({ error: 'Invalid credential ID.' }, { status: 400 })
  }

  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const rawBody = await request.json().catch(() => ({}))
  const parsed = revealSchema.safeParse(rawBody)
  const actionType = parsed.success && parsed.data?.action === 'copy' ? 'copy' : 'reveal'
  const fieldName = parsed.success ? parsed.data?.field : undefined

  const { db, user } = auth.ctx
  const { data: row, error } = await db
    .from('project_credentials')
    .select('id, name, category, encrypted_payload')
    .eq('id', credentialId)
    .eq('project_id', projectId)
    .maybeSingle()

  if (error) {
    return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })
  }
  if (!row) {
    return NextResponse.json({ error: 'Credential not found.' }, { status: 404 })
  }

  let secrets: CredentialSecretPayload
  try {
    secrets = decryptJson<CredentialSecretPayload>(row.encrypted_payload, projectId)
  } catch (err) {
    if (err instanceof VaultEncryptionConfigError) {
      return NextResponse.json({ error: err.message }, { status: 503 })
    }
    if (err instanceof VaultDecryptionError) {
      return NextResponse.json({ error: err.message }, { status: 500 })
    }
    return NextResponse.json({ error: 'Unable to decrypt credential.' }, { status: 500 })
  }

  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'CREDENTIAL',
    resourceId: credentialId,
    action: actionType === 'copy' ? 'Credential copied' : 'Credential revealed',
    metadata: { name: row.name, category: row.category, field: fieldName || 'all' },
  })

  return NextResponse.json(
    { ok: true, secrets },
    { headers: { 'Cache-Control': 'private, no-store, no-cache, must-revalidate' } },
  )
}
