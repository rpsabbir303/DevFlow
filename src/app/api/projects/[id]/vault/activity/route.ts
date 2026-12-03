import { NextRequest, NextResponse } from 'next/server'
import { authorizeProjectVault } from '@/lib/vault/server'
import { databaseErrorStatus, formatDatabaseError } from '@/lib/supabase/errors'

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: projectId } = await params
  const auth = await authorizeProjectVault(projectId)
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })

  const { db } = auth.ctx
  const resourceType = request.nextUrl.searchParams.get('resourceType')?.trim()
  const limit = Math.min(200, Math.max(1, Number(request.nextUrl.searchParams.get('limit')) || 100))

  let query = db
    .from('project_resource_activity')
    .select('id,project_id,actor_id,resource_type,resource_id,action,metadata,created_at,actor:profiles!project_resource_activity_actor_id_fkey(full_name)')
    .eq('project_id', projectId)
    .order('created_at', { ascending: false })
    .limit(limit)

  if (resourceType && ['CREDENTIAL', 'ENV_VAR', 'DOCUMENT', 'LINK'].includes(resourceType)) {
    query = query.eq('resource_type', resourceType)
  }

  const { data, error } = await query
  if (error) {
    return NextResponse.json({ error: formatDatabaseError(error) }, { status: databaseErrorStatus(error, 500) })
  }

  const activity = (data || []).map(row => {
    const rec = row as Record<string, unknown>
    const actor = rec.actor as { full_name?: string } | null
    return {
      id: String(rec.id),
      project_id: String(rec.project_id),
      actor_id: (rec.actor_id as string | null) ?? null,
      actor_name: actor?.full_name || 'System',
      resource_type: String(rec.resource_type),
      resource_id: (rec.resource_id as string | null) ?? null,
      action: String(rec.action),
      metadata: (rec.metadata as Record<string, unknown> | null) ?? null,
      created_at: String(rec.created_at),
    }
  })

  return NextResponse.json({ activity }, { headers: { 'Cache-Control': 'private, no-store' } })
}
