import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'
import {
  buildAssetPath,
  createPrivateSignedUrl,
  validateUploadFile,
  WORKSPACE_ASSETS_BUCKET,
} from '@/lib/supabase/storage'

const kindSchema = z.enum(['avatar', 'logo'])

export async function POST(request: NextRequest) {
  const user = await currentUser()
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 })

  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return NextResponse.json({ error: 'Expected multipart/form-data request' }, { status: 400 })
  }

  const parsedKind = kindSchema.safeParse(formData.get('kind'))
  if (!parsedKind.success) {
    return NextResponse.json({ error: 'Invalid asset kind (must be avatar or logo)' }, { status: 400 })
  }
  const kind = parsedKind.data
  if (kind === 'logo' && user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Only Administrators can upload the company logo' }, { status: 403 })
  }

  const rawFile = formData.get('file')
  if (!(rawFile instanceof File)) {
    return NextResponse.json({ error: 'An image file is required' }, { status: 400 })
  }

  const bytes = new Uint8Array(await rawFile.arrayBuffer())
  const validation = validateUploadFile(rawFile, bytes, WORKSPACE_ASSETS_BUCKET)
  if (!validation.ok) {
    return NextResponse.json({ error: validation.error }, { status: 400 })
  }

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  let previousPath: string | null = null
  if (kind === 'avatar') {
    const { data: currentProfile } = await db.from('profiles').select('avatar_path').eq('id', user.id).maybeSingle()
    previousPath = (currentProfile?.avatar_path as string | null) ?? null
  } else {
    const { data: currentCompany } = await db.from('company_settings').select('logo_path').eq('id', true).maybeSingle()
    previousPath = (currentCompany?.logo_path as string | null) ?? null
  }

  const storagePath = buildAssetPath(kind, user.id, validation.ext)
  const { error: uploadError } = await db.storage
    .from(WORKSPACE_ASSETS_BUCKET)
    .upload(storagePath, bytes, { contentType: validation.mime, upsert: false })
  if (uploadError) {
    return NextResponse.json({ error: `Asset upload failed: ${uploadError.message}` }, { status: 500 })
  }

  if (kind === 'avatar') {
    const { error: dbError } = await db.from('profiles').update({ avatar_path: storagePath }).eq('id', user.id)
    if (dbError) {
      await db.storage.from(WORKSPACE_ASSETS_BUCKET).remove([storagePath])
      return NextResponse.json({ error: formatDatabaseError(dbError) }, { status: databaseErrorStatus(dbError) })
    }
  } else {
    const { data: existingCompany } = await db.from('company_settings').select('name').eq('id', true).maybeSingle()
    const { error: dbError } = await db
      .from('company_settings')
      .upsert({ id: true, name: existingCompany?.name || 'DevFlow', logo_path: storagePath }, { onConflict: 'id' })
    if (dbError) {
      await db.storage.from(WORKSPACE_ASSETS_BUCKET).remove([storagePath])
      return NextResponse.json({ error: formatDatabaseError(dbError) }, { status: databaseErrorStatus(dbError) })
    }
  }

  if (previousPath && previousPath !== storagePath) {
    await db.storage.from(WORKSPACE_ASSETS_BUCKET).remove([previousPath])
  }

  const signedUrl = await createPrivateSignedUrl(db, WORKSPACE_ASSETS_BUCKET, storagePath, 300)
  return NextResponse.json({ path: storagePath, signedUrl }, { status: 201 })
}
