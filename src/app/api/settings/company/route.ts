import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'
import { createPrivateSignedUrl, WORKSPACE_ASSETS_BUCKET } from '@/lib/supabase/storage'

const optUrl = z.union([z.url(), z.literal('')]).nullish().transform(v => (v ? v : null))
const optStr = (max = 500) => z.string().trim().max(max).nullish().transform(v => (v ? v : null))

const schema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.union([z.email(), z.literal('')]).nullish().transform(v => (v ? v : null)),
  phone: optStr(40),
  address: optStr(300),
  website: optUrl,
  report_title: optStr(160),
  report_footer: optStr(400),
  signature: optStr(160),
  default_report_notes: optStr(2000),
  timezone: z.string().trim().min(2).max(60).default('Asia/Dhaka'),
  date_format: z.string().trim().min(2).max(40).default('MMM d, yyyy'),
})

export async function GET() {
  const user = await currentUser()
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 })

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const { data, error } = await db
    .from('company_settings')
    .select('id,name,email,phone,address,website,logo_path,report_title,report_footer,signature,default_report_notes,timezone,date_format')
    .limit(1)
    .maybeSingle()

  if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })
  const logoUrl = await createPrivateSignedUrl(db, WORKSPACE_ASSETS_BUCKET, data?.logo_path, 300)
  return NextResponse.json({ settings: data, logoUrl }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function PATCH(request: NextRequest) {
  const user = await currentUser()
  if (!user || user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid company settings' }, { status: 400 })
  }

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: parsed.data.timezone }).format(new Date())
  } catch {
    return NextResponse.json({ error: 'Invalid IANA timezone identifier (e.g. Asia/Dhaka).' }, { status: 400 })
  }

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const { data, error } = await db
    .from('company_settings')
    .upsert({ id: true, ...parsed.data }, { onConflict: 'id' })
    .select('id,name,email,phone,address,website,logo_path,report_title,report_footer,signature,default_report_notes,timezone,date_format')
    .single()

  if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
  return NextResponse.json({ ok: true, settings: data })
}
