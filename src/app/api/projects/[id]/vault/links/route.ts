import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { LINK_CATEGORIES, validateVaultUrl } from '@/lib/vault/constants'
import { authorizeProjectVault, recordVaultActivity } from '@/lib/vault/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

const createSchema = z.object({
  name: z.string().trim().min(2, 'Link name is required').max(140),
  url: z.string().trim().min(1, 'URL is required').max(1000),
  category: z.enum(LINK_CATEGORIES),
  description: z.string().trim().max(1000).optional().nullable(),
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
    .from('project_links')
    .select(
      'id,project_id,name,url,category,description,tags,created_by,updated_by,created_at,updated_at,creator:profiles!project_links_created_by_fkey(full_name),updater:profiles!project_links_updated_by_fkey(full_name)',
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
    const creator = rec.creator as { full_name?: string } | null
    const updater = rec.updater as { full_name?: string } | null
    return {
      id: String(rec.id),
      project_id: String(rec.project_id),
      name: String(rec.name),
      url: String(rec.url),
      category: String(rec.category),
      description: (rec.description as string | null) ?? null,
      tags: Array.isArray(rec.tags) ? rec.tags.map(String) : [],
      created_by: (rec.created_by as string | null) ?? null,
      updated_by: (rec.updated_by as string | null) ?? null,
      created_by_name: creator?.full_name || undefined,
      updated_by_name: updater?.full_name || undefined,
      created_at: String(rec.created_at),
      updated_at: String(rec.updated_at),
    }
  })

  if (search) {
    rows = rows.filter(
      r =>
        r.name.toLowerCase().includes(search) ||
        r.url.toLowerCase().includes(search) ||
        r.category.toLowerCase().includes(search) ||
        (r.description || '').toLowerCase().includes(search) ||
        r.tags.some(t => t.toLowerCase().includes(search)),
    )
  }

  return NextResponse.json({ links: rows }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = await params
  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const parsed = createSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message || 'Invalid link data' }, { status: 400 })
  }

  const urlCheck = validateVaultUrl(parsed.data.url)
  if (!urlCheck.ok) {
    return NextResponse.json({ error: urlCheck.error }, { status: 400 })
  }

  const { db, user } = auth.ctx
  const now = new Date().toISOString()

  const { data, error } = await db
    .from('project_links')
    .insert({
      project_id: projectId,
      name: parsed.data.name,
      url: urlCheck.url,
      category: parsed.data.category,
      description: parsed.data.description || null,
      tags: parsed.data.tags || [],
      created_by: user.id,
      updated_by: user.id,
      created_at: now,
      updated_at: now,
    })
    .select('id,project_id,name,url,category,description,tags,created_by,updated_by,created_at,updated_at')
    .single()

  if (error) {
    return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })
  }

  await recordVaultActivity(db, {
    projectId,
    actorId: user.id,
    resourceType: 'LINK',
    resourceId: String(data.id),
    action: 'Link created',
    metadata: { name: parsed.data.name, category: parsed.data.category },
  })

  return NextResponse.json({ ok: true, link: data }, { status: 201 })
}
