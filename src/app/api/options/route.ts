import { NextResponse } from 'next/server'
import { currentUser } from '@/lib/auth'
import { list } from '@/lib/repository'
import { supabaseServer } from '@/lib/supabase/server'

export async function GET() {
  const user = await currentUser()
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 })

  const db = user.role === 'DEVELOPER' ? await supabaseServer() : null

  const [clients, projects, tasks, developers, memberRows] = await Promise.all([
    list('clients', { limit: 500 }),
    list('projects', { limit: 500 }),
    list('tasks', { limit: 500 }),
    user.role === 'ADMIN'
      ? list('profiles', { limit: 500, eq: { role: 'DEVELOPER' } })
      : Promise.resolve({ rows: [], total: 0, error: undefined }),
    user.role === 'DEVELOPER' && db
      ? db
          .from('project_members')
          .select('project_id,developer_id,profiles!project_members_developer_id_fkey(id,full_name,email,role,status)')
          .limit(1000)
      : Promise.resolve({ data: [], error: null }),
  ])

  const errors = Array.from(
    new Set(
      [
        clients.error && `Clients: ${clients.error}`,
        projects.error && `Projects: ${projects.error}`,
        tasks.error && `Tasks: ${tasks.error}`,
        developers.error && `Developers: ${developers.error}`,
        memberRows.error && `Project members: ${memberRows.error.message}`,
      ].filter((item): item is string => Boolean(item)),
    ),
  )
  if (errors.length > 0) {
    return NextResponse.json({ error: errors.join(' · ') }, { status: 500 })
  }

  let developerChoices: Array<{ id: string; label: string; project_ids?: string[] }> = []

  if (user.role === 'ADMIN') {
    developerChoices = developers.rows
      .filter(r => r.role === 'DEVELOPER' && r.status === 'ACTIVE')
      .map(r => ({ id: r.id, label: String(r.full_name || r.email) }))
  } else {
    const byDev = new Map<string, { id: string; label: string; projectIds: Set<string> }>()
    for (const raw of (memberRows.data || []) as Array<Record<string, unknown>>) {
      const devId = String(raw.developer_id || '')
      const projectId = String(raw.project_id || '')
      const profile = raw.profiles as { id?: string; full_name?: string; email?: string; role?: string; status?: string } | null
      if (!devId || !projectId) continue
      if (profile && (profile.role !== 'DEVELOPER' || profile.status !== 'ACTIVE')) continue
      const existing = byDev.get(devId)
      if (existing) {
        existing.projectIds.add(projectId)
      } else {
        byDev.set(devId, {
          id: devId,
          label: String(profile?.full_name || profile?.email || (devId === user.id ? user.name : 'Developer')),
          projectIds: new Set([projectId]),
        })
      }
    }
    developerChoices = Array.from(byDev.values()).map(item => ({
      id: item.id,
      label: item.label,
      project_ids: Array.from(item.projectIds),
    }))
  }

  return NextResponse.json({
    client_id: clients.rows.map(r => ({
      id: r.id,
      label: r.status === 'ARCHIVED' ? `${String(r.name)} (Archived)` : String(r.name),
      status: String(r.status || 'ACTIVE'),
    })),
    project_id: projects.rows.map(r => ({
      id: r.id,
      label: r.status === 'CANCELLED' ? `${String(r.name)} (Cancelled)` : String(r.name),
      client_id: r.client_id ? String(r.client_id) : undefined,
      status: String(r.status || 'PLANNING'),
    })),
    task_id: tasks.rows.map(r => ({
      id: r.id,
      label: String(r.title),
      project_id: r.project_id ? String(r.project_id) : undefined,
      status: String(r.status || 'BACKLOG'),
    })),
    assigned_developer_ids: developerChoices,
  })
}
