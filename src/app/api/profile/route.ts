import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'
import { createPrivateSignedUrl, WORKSPACE_ASSETS_BUCKET } from '@/lib/supabase/storage'

const updateSchema = z.object({
  full_name: z.string().trim().min(2).max(120),
  phone: z.string().trim().max(40).nullish().transform(v => v || null),
  job_title: z.string().trim().max(120).nullish().transform(v => v || null),
  skills: z.array(z.string().trim().min(1).max(40)).max(25).optional(),
})

export async function GET() {
  const user = await currentUser()
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 })

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const { data, error } = await db
    .from('profiles')
    .select('id,email,full_name,role,phone,job_title,skills,avatar_path,joined_on,status,created_at')
    .eq('id', user.id)
    .single()

  if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })
  const avatarUrl = await createPrivateSignedUrl(db, WORKSPACE_ASSETS_BUCKET, data.avatar_path, 300)
  return NextResponse.json({ profile: data, avatarUrl }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function PATCH(request: NextRequest) {
  const user = await currentUser()
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const parsed = updateSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid profile fields' }, { status: 400 })
  }

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const payload: Record<string, unknown> = {
    full_name: parsed.data.full_name,
    phone: parsed.data.phone,
    job_title: parsed.data.job_title,
  }
  if (parsed.data.skills !== undefined) {
    payload.skills = parsed.data.skills
  }

  const { data, error } = await db
    .from('profiles')
    .update(payload)
    .eq('id', user.id)
    .select('id,email,full_name,role,phone,job_title,skills,avatar_path,joined_on,status')
    .single()

  if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
  return NextResponse.json({ ok: true, profile: data })
}
