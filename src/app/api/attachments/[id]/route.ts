import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'
import { createPrivateSignedUrl, WORK_ATTACHMENTS_BUCKET } from '@/lib/supabase/storage'

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser()
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 })

  const { id } = await params
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid attachment ID' }, { status: 400 })
  }

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const { data: row, error } = await db
    .from('attachments')
    .select('id,storage_path,file_name,content_type')
    .eq('id', id)
    .maybeSingle()

  if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })
  if (!row) return NextResponse.json({ error: 'Attachment not found' }, { status: 404 })

  const signedUrl = await createPrivateSignedUrl(db, WORK_ATTACHMENTS_BUCKET, row.storage_path, 300)
  if (!signedUrl) {
    return NextResponse.json({ error: 'Unable to generate private download link' }, { status: 500 })
  }

  const response = NextResponse.redirect(signedUrl, 302)
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser()
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 })

  const { id } = await params
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid attachment ID' }, { status: 400 })
  }

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const { data: deleted, error } = await db
    .from('attachments')
    .delete()
    .eq('id', id)
    .select('id,storage_path')
    .maybeSingle()

  if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
  if (!deleted) {
    return NextResponse.json({ error: 'Attachment not found or cannot be deleted after review' }, { status: 404 })
  }

  const { error: storageError } = await db.storage.from(WORK_ATTACHMENTS_BUCKET).remove([deleted.storage_path])
  if (storageError) {
    console.error('Attachment storage cleanup failed', { attachmentId: deleted.id, code: storageError.statusCode })
    return NextResponse.json({ ok: true, warning: 'Attachment removed, but stored file cleanup needs attention.' })
  }
  return NextResponse.json({ ok: true })
}
