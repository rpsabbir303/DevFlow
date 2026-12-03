import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { currentUser } from '@/lib/auth'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'
import { supabaseServer } from '@/lib/supabase/server'

const schema = z.object({
  full_name: z.string().trim().min(2).max(120),
  job_title: z.string().trim().max(120).nullish().transform(v => v || null),
  phone: z.string().trim().max(40).nullish().transform(v => v || null),
  skills: z.array(z.string().trim().min(1).max(40)).max(25).default([]),
  joined_on: z.union([z.iso.date(), z.literal('')]).nullish().transform(v => (v ? v : null)),
})

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await currentUser()
  if (!user || user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 })
  }
  const { id } = await params
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Invalid developer ID' }, { status: 400 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid profile fields' }, { status: 400 })
  }

  const db = await supabaseServer()
  if (!db) return NextResponse.json({ error: 'Supabase unavailable' }, { status: 503 })

  const { data, error } = await db
    .from('profiles')
    .update({
      full_name: parsed.data.full_name,
      job_title: parsed.data.job_title,
      phone: parsed.data.phone,
      skills: parsed.data.skills,
      joined_on: parsed.data.joined_on,
    })
    .eq('id', id)
    .eq('role', 'DEVELOPER')
    .select('id,full_name,job_title,phone,skills,joined_on')
    .maybeSingle()

  if (error) return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error) })
  if (!data) return NextResponse.json({ error: 'Developer not found' }, { status: 404 })
  return NextResponse.json({ ok: true, profile: data })
}
