import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'
import {
  buildWorkAttachmentPath,
  createPrivateSignedUrl,
  validateUploadFile,
  WORK_ATTACHMENTS_BUCKET,
} from '@/lib/supabase/storage'

const parentSchema = z.object({
  parentKind: z.enum(['submissions', 'completed_work']),
  parentId: z.uuid(),
})

export async function GET(request: NextRequest) {
  const user = await currentUser()
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 })

  const parsed = parentSchema.safeParse({
    parentKind: request.nextUrl.searchParams.get('parentKind'),
    parentId: request.nextUrl.searchParams.get('parentId'),
  })
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid attachment lookup parameters' }, { status: 400 })
  }

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const col = parsed.data.parentKind === 'submissions' ? 'submission_id' : 'completed_work_id'
  const { data, error } = await db
    .from('attachments')
    .select('id,submission_id,completed_work_id,storage_path,file_name,size_bytes,content_type,uploaded_by,created_at')
    .eq(col, parsed.data.parentId)
    .order('created_at', { ascending: true })

  if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })

  const rows = await Promise.all(
    (data || []).map(async item => ({
      ...item,
      downloadUrl: `/api/attachments/${item.id}`,
      signedUrl: await createPrivateSignedUrl(db, WORK_ATTACHMENTS_BUCKET, item.storage_path, 300),
    })),
  )

  return NextResponse.json({ attachments: rows }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(request: NextRequest) {
  const user = await currentUser()
  if (!user || user.role !== 'DEVELOPER') {
    return NextResponse.json({ error: 'Only active developers can upload work evidence' }, { status: 403 })
  }

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return NextResponse.json({ error: 'Expected multipart/form-data request' }, { status: 400 })
  }

  const parsed = parentSchema.safeParse({
    parentKind: formData.get('parentKind'),
    parentId: formData.get('parentId'),
  })
  if (!parsed.success) {
    return NextResponse.json({ error: 'Valid parentKind and parentId are required' }, { status: 400 })
  }

  const rawFile = formData.get('file')
  if (!(rawFile instanceof File)) {
    return NextResponse.json({ error: 'A file is required' }, { status: 400 })
  }

  const { parentKind, parentId } = parsed.data
  const { data: parentRow, error: parentError } = await db
    .from(parentKind)
    .select('id,developer_id,status')
    .eq('id', parentId)
    .maybeSingle()

  if (parentError) {
    return NextResponse.json({ error: formatDatabaseError(parentError) }, { status: databaseErrorStatus(parentError, 500) })
  }
  if (!parentRow || parentRow.developer_id !== user.id) {
    return NextResponse.json({ error: 'Work record not found' }, { status: 404 })
  }
  if (parentRow.status !== 'PENDING_VERIFICATION') {
    return NextResponse.json({ error: 'Attachments can only be added while work is pending verification' }, { status: 409 })
  }

  const fkCol = parentKind === 'submissions' ? 'submission_id' : 'completed_work_id'
  const { count, error: countError } = await db
    .from('attachments')
    .select('id', { count: 'exact', head: true })
    .eq(fkCol, parentId)
  if (countError) {
    return NextResponse.json({ error: formatDatabaseError(countError) }, { status: databaseErrorStatus(countError, 500) })
  }
  if ((count ?? 0) >= 10) {
    return NextResponse.json({ error: 'Maximum of 10 attachments per submission reached' }, { status: 400 })
  }

  const bytes = new Uint8Array(await rawFile.arrayBuffer())
  const validation = validateUploadFile(rawFile, bytes, WORK_ATTACHMENTS_BUCKET)
  if (!validation.ok) {
    return NextResponse.json({ error: validation.error }, { status: 400 })
  }

  const storagePath = buildWorkAttachmentPath(user.id, parentKind, parentId, validation.safeName)
  const { error: uploadError } = await db.storage
    .from(WORK_ATTACHMENTS_BUCKET)
    .upload(storagePath, bytes, { contentType: validation.mime, upsert: false })
  if (uploadError) {
    return NextResponse.json({ error: `Storage upload failed: ${uploadError.message}` }, { status: 500 })
  }

  const { data: inserted, error: insertError } = await db
    .from('attachments')
    .insert({
      submission_id: parentKind === 'submissions' ? parentId : null,
      completed_work_id: parentKind === 'completed_work' ? parentId : null,
      storage_path: storagePath,
      file_name: validation.safeName,
      size_bytes: bytes.length,
      content_type: validation.mime,
      uploaded_by: user.id,
    })
    .select('id,submission_id,completed_work_id,storage_path,file_name,size_bytes,content_type,uploaded_by,created_at')
    .single()

  if (insertError) {
    await db.storage.from(WORK_ATTACHMENTS_BUCKET).remove([storagePath])
    return NextResponse.json({ error: formatDatabaseError(insertError) }, { status: databaseErrorStatus(insertError) })
  }

  return NextResponse.json({ attachment: inserted }, { status: 201 })
}
