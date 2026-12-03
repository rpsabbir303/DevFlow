import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { DOCUMENT_CATEGORIES, VAULT_DOCUMENT_BUCKET } from '@/lib/vault/constants'
import {
  authorizeProjectVault,
  createVaultDocumentSignedUrl,
  recordVaultActivity,
} from '@/lib/vault/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

const patchSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  category: z.enum(DOCUMENT_CATEGORIES).optional(),
  description: z.string().trim().max(1000).optional().nullable(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
})

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; documentId: string }> },
) {
  const { id: projectId, documentId } = await params
  if (!z.uuid().safeParse(documentId).success) {
    return NextResponse.json({ error: 'Invalid document ID.' }, { status: 400 })
  }

  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const { db, user } = auth.ctx
  const { data: doc, error } = await db
    .from('project_documents')
    .select('id, project_id, name, category, storage_path, file_name, content_type')
    .eq('id', documentId)
    .eq('project_id', projectId)
    .maybeSingle()

  if (error) {
    return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })
  }
  if (!doc) {
    return NextResponse.json({ error: 'Document not found.' }, { status: 404 })
  }

  // Strict cross-project path guard
  if (!String(doc.storage_path).startsWith(`${projectId}/`)) {
    return NextResponse.json({ error: 'Invalid document storage boundary.' }, { status: 403 })
  }

  const signedUrl = await createVaultDocumentSignedUrl(db, String(doc.storage_path), 120)
  if (!signedUrl) {
    return NextResponse.json({ error: 'Unable to generate secure download link.' }, { status: 500 })
  }

  const mode = request.nextUrl.searchParams.get('mode') === 'preview' ? 'preview' : 'download'
  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'DOCUMENT',
    resourceId: documentId,
    action: mode === 'preview' ? 'Document previewed' : 'Document downloaded',
    metadata: { name: doc.name, file_name: doc.file_name },
  })

  return NextResponse.json(
    {
      ok: true,
      signedUrl,
      fileName: doc.file_name,
      contentType: doc.content_type,
      expiresInSeconds: 120,
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; documentId: string }> },
) {
  const { id: projectId, documentId } = await params
  if (!z.uuid().safeParse(documentId).success) {
    return NextResponse.json({ error: 'Invalid document ID.' }, { status: 400 })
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
  const updateData: Record<string, unknown> = {
    updated_by: user.id,
    updated_at: new Date().toISOString(),
  }
  if (parsed.data.name !== undefined) updateData.name = parsed.data.name
  if (parsed.data.category !== undefined) updateData.category = parsed.data.category
  if (parsed.data.description !== undefined) updateData.description = parsed.data.description || null
  if (parsed.data.tags !== undefined) updateData.tags = parsed.data.tags

  const { data: updated, error } = await db
    .from('project_documents')
    .update(updateData)
    .eq('id', documentId)
    .eq('project_id', projectId)
    .select('id,project_id,name,category,description,tags,file_name,size_bytes,content_type,uploaded_by,created_at,updated_at')
    .maybeSingle()

  if (error) {
    return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })
  }
  if (!updated) {
    return NextResponse.json({ error: 'Document not found.' }, { status: 404 })
  }

  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'DOCUMENT',
    resourceId: documentId,
    action: 'Document updated',
    metadata: { name: updated.name, category: updated.category },
  })

  return NextResponse.json({ ok: true, document: updated })
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; documentId: string }> },
) {
  const { id: projectId, documentId } = await params
  if (!z.uuid().safeParse(documentId).success) {
    return NextResponse.json({ error: 'Invalid document ID.' }, { status: 400 })
  }

  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const { db, user } = auth.ctx
  const { data: doc, error: fetchError } = await db
    .from('project_documents')
    .select('id, name, category, storage_path, file_name, uploaded_by')
    .eq('id', documentId)
    .eq('project_id', projectId)
    .maybeSingle()

  if (fetchError) {
    return NextResponse.json({ error: formatDatabaseError(fetchError) }, { status: databaseErrorStatus(fetchError, 500) })
  }
  if (!doc) {
    return NextResponse.json({ error: 'Document not found.' }, { status: 404 })
  }
  if (user.role !== 'ADMIN' && doc.uploaded_by !== user.id) {
    return NextResponse.json({ error: 'Only an Admin or the uploader can delete this document.' }, { status: 403 })
  }

  if (!String(doc.storage_path).startsWith(`${projectId}/`)) {
    return NextResponse.json({ error: 'Invalid document storage boundary.' }, { status: 403 })
  }

  // Delete the private Storage object FIRST while the project_documents row still exists
  // so Storage RLS can verify project_documents(project_id, storage_path, uploaded_by).
  const { error: storageError } = await db.storage
    .from(VAULT_DOCUMENT_BUCKET)
    .remove([String(doc.storage_path)])

  if (storageError) {
    return NextResponse.json({ error: `Unable to delete stored file: ${storageError.message}` }, { status: 500 })
  }

  const { error: deleteError } = await db
    .from('project_documents')
    .delete()
    .eq('id', documentId)
    .eq('project_id', projectId)

  if (deleteError) {
    return NextResponse.json({ error: formatDatabaseError(deleteError) }, { status: databaseErrorStatus(deleteError, 500) })
  }

  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'DOCUMENT',
    resourceId: documentId,
    action: 'Document deleted',
    metadata: { name: doc.name, file_name: doc.file_name },
  })

  return NextResponse.json({ ok: true })
}
