import { NextRequest, NextResponse } from 'next/server'
import {
  authorizeProjectVault,
  loadProjectVaultBundle,
  type VaultBundleSection,
} from '@/lib/vault/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

const VALID_SECTIONS = new Set<VaultBundleSection>(['credentials', 'env-vars', 'documents', 'links', 'activity'])

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = await params
  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const includeParam = request.nextUrl.searchParams.get('include')?.trim()
  const requestedSections = includeParam
    ? includeParam
        .split(',')
        .map(s => s.trim())
        .filter((s): s is VaultBundleSection => VALID_SECTIONS.has(s as VaultBundleSection))
    : undefined

  const limit = Math.min(200, Math.max(1, Number(request.nextUrl.searchParams.get('activityLimit')) || 100))

  const bundle = await loadProjectVaultBundle(
    auth.ctx.db,
    projectId,
    requestedSections && requestedSections.length > 0 ? requestedSections : undefined,
    limit,
  )

  if (bundle.error) {
    return NextResponse.json(
      { error: formatDatabaseError(bundle.error) },
      { status: databaseErrorStatus(bundle.error, 500) },
    )
  }

  return NextResponse.json(bundle, { headers: { 'Cache-Control': 'private, no-store' } })
}
