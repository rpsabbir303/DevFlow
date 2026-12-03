import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import {
  canPreviewMimeType,
  DOCUMENT_CATEGORIES,
  VAULT_DOCUMENT_BUCKET,
} from '@/lib/vault/constants'
import {
  authorizeProjectVault,
  buildVaultDocumentPath,
  recordVaultActivity,
  validateVaultDocumentUpload,
} from '@/lib/vault/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseAdmin } from '@/lib/supabase/admin'

const metaSchema = z.object({
  name: z.string().trim().min(1, 'Document name is required').max(160),
  category: z.enum(DOCUMENT_CATEGORIES),
  description: z.string().trim().max(1000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
})

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = await params
  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const { db } = auth.ctx
  const category = request.nextUrl.searchParams.get('category')?.trim()
  const search = request.nextUrl.searchParams.get('search')?.trim().toLowerCase()

  let query = db
    .from('project_documents')
    .select(
      'id,project_id,name,category,description,tags,file_name,size_bytes,content_type,uploaded_by,created_at,updated_at,uploader:profiles!project_documents_uploaded_by_fkey(full_name)',
    )
    .eq('project_id', projectId)
    .order('updated_at', { ascending: false })
    .limit(500)

  if (category) query = query.eq('category', category)

  const { data, error } = await query
  if (error) {
    return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })
  }

  let rows = (data || []).map(row => {
    const rec = row as Record<string, unknown>
    const uploader = rec.uploader as { full_name?: string } | null
    const contentType = String(rec.content_type)
    return {
      id: String(rec.id),
      project_id: String(rec.project_id),
      name: String(rec.name),
      category: String(rec.category),
      description: (rec.description as string | null) ?? null,
      tags: Array.isArray(rec.tags) ? rec.tags.map(String) : [],
      file_name: String(rec.file_name),
      size_bytes: Number(rec.size_bytes),
      content_type: contentType,
      uploaded_by: (rec.uploaded_by as string | null) ?? null,
      uploaded_by_name: uploader?.full_name || undefined,
      created_at: String(rec.created_at),
      updated_at: String(rec.updated_at),
      can_preview: canPreviewMimeType(contentType),
    }
  })

  if (search) {
    rows = rows.filter(
      r =>
        r.name.toLowerCase().includes(search) ||
        r.file_name.toLowerCase().includes(search) ||
        r.category.toLowerCase().includes(search) ||
        (r.description || '').toLowerCase().includes(search) ||
        r.tags.some(t => t.toLowerCase().includes(search)),
    )
  }

  return NextResponse.json({ documents: rows }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = await params
  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return NextResponse.json({ error: 'Expected multipart/form-data request.' }, { status: 400 })
  }

  const rawFile = formData.get('file')
  if (!(rawFile instanceof File)) {
    return NextResponse.json({ error: 'A file is required.' }, { status: 400 })
  }

  const rawTags = String(formData.get('tags') || '')
    .split(',')
    .map(t => t.trim())
    .filter(Boolean)

  const parsed = metaSchema.safeParse({
    name: String(formData.get('name') || rawFile.name).trim(),
    category: String(formData.get('category') || 'Other'),
    description: String(formData.get('description') || '').trim() || undefined,
    tags: rawTags.length ? rawTags : undefined,
  })
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid document metadata.' }, { status: 400 })
  }

  const bytes = new Uint8Array(await rawFile.arrayBuffer())
  const validation = validateVaultDocumentUpload(rawFile, bytes)
  if (!validation.ok) {
    return NextResponse.json({ error: validation.error }, { status: 400 })
  }

  const { db, user } = auth.ctx
  const storagePath = buildVaultDocumentPath(projectId, validation.safeName)

  const { error: uploadError } = await db.storage
    .from(VAULT_DOCUMENT_BUCKET)
    .upload(storagePath, bytes, {
      contentType: validation.mime,
      upsert: false,
    })

  if (uploadError) {
    return NextResponse.json({ error: `Storage upload failed: ${uploadError.message}` }, { status: 500 })
  }

  const now = new Date().toISOString()
  const { data, error: dbError } = await db
    .from('project_documents')
    .insert({
      project_id: projectId,
      name: parsed.data.name,
      category: parsed.data.category,
      description: parsed.data.description || null,
      tags: parsed.data.tags || [],
      storage_path: storagePath,
      file_name: validation.safeName,
      size_bytes: bytes.byteLength,
      content_type: validation.mime,
      uploaded_by: user.id,
      updated_by: user.id,
      created_at: now,
      updated_at: now,
    })
    .select('id,project_id,name,category,description,tags,file_name,size_bytes,content_type,uploaded_by,created_at,updated_at')
    .single()

  if (dbError) {
    // Clean up orphaned storage object on DB insert failure using service role when available
    const cleanupClient = supabaseAdmin() ?? db
    await cleanupClient.storage.from(VAULT_DOCUMENT_BUCKET).remove([storagePath]).catch(() => undefined)
    return NextResponse.json({ error: formatDatabaseError(dbError) }, { status: databaseErrorStatus(dbError, 500) })
  }

  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'DOCUMENT',
    resourceId: String(data.id),
    action: 'Document uploaded',
    metadata: { name: parsed.data.name, category: parsed.data.category, file_name: validation.safeName, size_bytes: bytes.byteLength },
  })

  return NextResponse.json(
    { ok: true, document: { ...data, can_preview: canPreviewMimeType(validation.mime) } },
    { status: 201 },
  )
}
