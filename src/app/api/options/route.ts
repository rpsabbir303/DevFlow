import { NextResponse } from 'next/server'
import { currentUser } from '@/lib/auth'
import { list } from '@/lib/repository'

export async function GET() {
  const user = await currentUser()
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 })
  const [clients, projects, tasks, developers] = await Promise.all([
    list('clients', { limit: 500 }),
    list('projects', { limit: 500 }),
    list('tasks', { limit: 500 }),
    user.role === 'ADMIN'
      ? list('profiles', { limit: 500, eq: { role: 'DEVELOPER' } })
      : Promise.resolve({ rows: [], total: 0, error: undefined }),
  ])

  const errors = Array.from(
    new Set(
      [
        clients.error && `Clients: ${clients.error}`,
        projects.error && `Projects: ${projects.error}`,
        tasks.error && `Tasks: ${tasks.error}`,
        developers.error && `Developers: ${developers.error}`,
      ].filter((item): item is string => Boolean(item)),
    ),
  )
  if (errors.length > 0) {
    return NextResponse.json({ error: errors.join(' · ') }, { status: 500 })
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
      status: String(r.status || 'BACKLOG'),
    })),
    assigned_developer_ids: developers.rows
      .filter(r => r.role === 'DEVELOPER' && r.status === 'ACTIVE')
      .map(r => ({ id: r.id, label: String(r.full_name || r.email) })),
  })
}
