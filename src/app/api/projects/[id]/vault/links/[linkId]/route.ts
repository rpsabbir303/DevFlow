import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { LINK_CATEGORIES, validateVaultUrl } from '@/lib/vault/constants'
import { authorizeProjectVault, recordVaultActivity } from '@/lib/vault/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

const patchSchema = z.object({
  name: z.string().trim().min(2).max(140).optional(),
  url: z.string().trim().min(1).max(1000).optional(),
  category: z.enum(LINK_CATEGORIES).optional(),
  description: z.string().trim().max(1000).optional().nullable(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
})

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; linkId: string }> },
) {
  const { id: projectId, linkId } = await params
  if (!z.uuid().safeParse(linkId).success) {
    return NextResponse.json({ error: 'Invalid link ID.' }, { status: 400 })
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
    return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid link update' }, { status: 400 })
  }

  const updateData: Record<string, unknown> = {
    updated_by: auth.ctx.user.id,
    updated_at: new Date().toISOString(),
  }
  if (parsed.data.name !== undefined) updateData.name = parsed.data.name
  if (parsed.data.category !== undefined) updateData.category = parsed.data.category
  if (parsed.data.description !== undefined) updateData.description = parsed.data.description || null
  if (parsed.data.tags !== undefined) updateData.tags = parsed.data.tags
  if (parsed.data.url !== undefined) {
    const urlCheck = validateVaultUrl(parsed.data.url)
    if (!urlCheck.ok) return NextResponse.json({ error: urlCheck.error }, { status: 400 })
    updateData.url = urlCheck.url
  }

  const { db, user } = auth.ctx
  const { data: updated, error } = await db
    .from('project_links')
    .update(updateData)
    .eq('id', linkId)
    .eq('project_id', projectId)
    .select('id,project_id,name,url,category,description,tags,created_by,updated_by,created_at,updated_at')
    .maybeSingle()

  if (error) {
    return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })
  }
  if (!updated) {
    return NextResponse.json({ error: 'Link not found.' }, { status: 404 })
  }

  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'LINK',
    resourceId: linkId,
    action: 'Link updated',
    metadata: { name: updated.name, category: updated.category },
  })

  return NextResponse.json({ ok: true, link: updated })
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; linkId: string }> },
) {
  const { id: projectId, linkId } = await params
  if (!z.uuid().safeParse(linkId).success) {
    return NextResponse.json({ error: 'Invalid link ID.' }, { status: 400 })
  }

  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const { db, user } = auth.ctx
  const { data: existing, error: fetchError } = await db
    .from('project_links')
    .select('id, name, category, created_by')
    .eq('id', linkId)
    .eq('project_id', projectId)
    .maybeSingle()

  if (fetchError) {
    return NextResponse.json({ error: formatDatabaseError(fetchError) }, { status: databaseErrorStatus(fetchError, 500) })
  }
  if (!existing) {
    return NextResponse.json({ error: 'Link not found.' }, { status: 404 })
  }
  if (user.role !== 'ADMIN' && existing.created_by !== user.id) {
    return NextResponse.json({ error: 'Only an Admin or the creator can delete this link.' }, { status: 403 })
  }

  const { error: deleteError } = await db
    .from('project_links')
    .delete()
    .eq('id', linkId)
    .eq('project_id', projectId)

  if (deleteError) {
    return NextResponse.json({ error: formatDatabaseError(deleteError) }, { status: databaseErrorStatus(deleteError, 500) })
  }

  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'LINK',
    resourceId: linkId,
    action: 'Link deleted',
    metadata: { name: existing.name, category: existing.category },
  })

  return NextResponse.json({ ok: true })
}
