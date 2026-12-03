import { NextRequest, NextResponse } from 'next/server'
import { isProductionEnvironment, normalizeEnvironmentName } from '@/lib/vault/constants'
import { decryptString, VaultDecryptionError, VaultEncryptionConfigError } from '@/lib/vault/crypto'
import { serializeEnvFile } from '@/lib/vault/env-file'
import { authorizeProjectVault, recordVaultActivity } from '@/lib/vault/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = await params
  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const envParam = request.nextUrl.searchParams.get('environment')?.trim()
  if (!envParam) {
    return NextResponse.json({ error: 'Specify an environment to export.' }, { status: 400 })
  }

  const environment = normalizeEnvironmentName(envParam)
  const includeSecrets = request.nextUrl.searchParams.get('includeSecrets') !== 'false'
  const { db, user, project } = auth.ctx

  if (includeSecrets && isProductionEnvironment(environment) && user.role !== 'ADMIN') {
    return NextResponse.json(
      { error: 'Only Administrators can export Production secret variables.' },
      { status: 403 },
    )
  }

  const { data, error } = await db
    .from('project_environment_variables')
    .select('env_key, plain_value, encrypted_value, is_secret, description')
    .eq('project_id', projectId)
    .eq('environment', environment)
    .order('env_key', { ascending: true })

  if (error) {
    return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })
  }

  const entries: Array<{ key: string; value: string; description?: string | null }> = []
  try {
    for (const row of data || []) {
      if (row.is_secret) {
        if (!includeSecrets) {
          entries.push({ key: String(row.env_key), value: '', description: row.description as string | null })
        } else {
          const plain = decryptString(row.encrypted_value, projectId)
          entries.push({ key: String(row.env_key), value: plain, description: row.description as string | null })
        }
      } else {
        entries.push({
          key: String(row.env_key),
          value: String(row.plain_value ?? ''),
          description: row.description as string | null,
        })
      }
    }
  } catch (err) {
    if (err instanceof VaultEncryptionConfigError) {
      return NextResponse.json({ error: err.message }, { status: 503 })
    }
    if (err instanceof VaultDecryptionError) {
      return NextResponse.json({ error: err.message }, { status: 500 })
    }
    return NextResponse.json({ error: 'Unable to decrypt secrets for export.' }, { status: 500 })
  }

  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'ENV_VAR',
    action: 'Environment exported',
    metadata: { environment, count: entries.length, include_secrets: includeSecrets },
  })

  const content = serializeEnvFile(
    entries,
    `${project.name} (${project.code}) — ${environment} environment`,
  )
  const fileName = `${project.code.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')}-${environment.toLowerCase()}.env`

  return new NextResponse(content, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'Cache-Control': 'private, no-store, no-cache, must-revalidate',
    },
  })
}
