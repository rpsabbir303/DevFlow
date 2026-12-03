import { isDemoMode } from './config'
import { demoRows } from './demo'
import { formatDatabaseError } from './supabase/errors'
import { supabaseServer } from './supabase/server'
import type { Collection, Entity, Page, Query } from '@/types/models'

export const selections: Readonly<Record<Collection, string>> = {
  clients: '*',
  projects: '*,clients(name)',
  profiles: '*',
  tasks: '*,projects(name,clients(name)),task_assignments(developer_id,profiles(full_name))',
  submissions: '*,profiles!submissions_developer_id_fkey(full_name),tasks(title)',
  completed_work: '*,profiles!completed_work_developer_id_fkey(full_name),projects(name),clients(name)',
  time_entries: '*,tasks(title,projects(name))',
  reports: '*,clients(name)',
  notifications: '*',
  activity_logs: '*,profiles(full_name)',
}

const searchField: Record<Collection, string> = {
  clients: 'name',
  projects: 'name',
  profiles: 'full_name',
  tasks: 'title',
  submissions: 'title',
  completed_work: 'title',
  time_entries: 'notes',
  reports: 'period',
  notifications: 'title',
  activity_logs: 'action',
}

function nestedName(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined
  const row = value as Record<string, unknown>
  return String(row.name || row.full_name || row.title || '') || undefined
}

export function flatten(collection: Collection, raw: Record<string, unknown>): Entity {
  const copy: Record<string, unknown> = { ...raw, id: String(raw.id) }
  if (collection === 'projects') {
    copy.client_name = nestedName(raw.clients)
    delete copy.clients
  }
  if (collection === 'tasks') {
    const project = raw.projects as Record<string, unknown> | null
    copy.project_name = nestedName(project)
    copy.client_name = nestedName(project?.clients)
    const assignments = raw.task_assignments as { developer_id?: unknown; profiles?: Record<string, unknown> }[] | null
    copy.assignee_name = assignments?.map(assignment => nestedName(assignment.profiles)).filter(Boolean).join(', ') || undefined
    copy.assignees = (assignments || [])
      .filter(assignment => assignment.developer_id)
      .map(assignment => ({
        id: String(assignment.developer_id),
        name: nestedName(assignment.profiles) || 'Developer',
      }))
    copy.assigned_developer_ids = assignments
      ?.map(assignment => (assignment.developer_id ? String(assignment.developer_id) : ''))
      .filter(Boolean) || []
    delete copy.projects
    delete copy.task_assignments
  }
  if (collection === 'submissions') {
    copy.developer_name = nestedName(raw.profiles)
    copy.task_title = nestedName(raw.tasks)
    delete copy.profiles
    delete copy.tasks
  }
  if (collection === 'completed_work') {
    copy.developer_name = nestedName(raw.profiles)
    copy.project_name = nestedName(raw.projects)
    copy.client_name = nestedName(raw.clients)
    delete copy.profiles
    delete copy.projects
    delete copy.clients
  }
  if (collection === 'time_entries') {
    const task = raw.tasks as Record<string, unknown> | null
    copy.task_title = nestedName(task)
    copy.project_name = nestedName(task?.projects)
    delete copy.tasks
  }
  if (collection === 'reports') {
    copy.client_name = nestedName(raw.clients)
    if (!copy.title) copy.title = `${String(raw.period || '')} · ${String(copy.client_name || 'Client')}`.trim()
    if (!copy.status) copy.status = 'GENERATED'
    delete copy.clients
  }
  if (collection === 'activity_logs') {
    copy.actor_name = nestedName(raw.profiles)
    delete copy.profiles
  }
  return copy as Entity
}

export async function list(collection: Collection, query: Query = {}): Promise<Page<Entity>> {
  const page = Math.max(1, query.page || 1)
  const limit = Math.min(1000, Math.max(1, query.limit || 20))
  if (isDemoMode()) {
    let rows = demoRows[collection]
    if (query.eq) {
      for (const [key, val] of Object.entries(query.eq)) {
        rows = rows.filter(row => String(row[key] ?? '') === val)
      }
    }
    if (query.search) {
      const needle = query.search.toLowerCase()
      rows = rows.filter(row => Object.values(row).some(value => String(value ?? '').toLowerCase().includes(needle)))
    }
    if (query.status) rows = rows.filter(row => row.status === query.status)
    return { rows: rows.slice((page - 1) * limit, page * limit), total: rows.length }
  }
  const db = await supabaseServer()
  if (!db) {
    return { rows: [], total: 0, error: 'Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.' }
  }
  let request = db
    .from(collection)
    .select(selections[collection], { count: 'exact' })
    .range((page - 1) * limit, page * limit - 1)
    .order(query.order || 'created_at', { ascending: false })
  if (query.eq) {
    for (const [key, val] of Object.entries(query.eq)) {
      request = request.eq(key, val)
    }
  }
  if (query.status) request = request.eq('status', query.status)
  if (query.search) request = request.ilike(searchField[collection], `%${query.search}%`)
  const { data, count, error } = await request
  return {
    rows: (data || []).map(raw => flatten(collection, raw as unknown as Record<string, unknown>)),
    total: count || 0,
    error: formatDatabaseError(error),
  }
}

export async function findResult(collection: Collection, id: string): Promise<{ record: Entity | null; error?: string }> {
  if (isDemoMode()) return { record: demoRows[collection].find(row => row.id === id) || null }
  const db = await supabaseServer()
  if (!db) return { record: null, error: 'Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY.' }
  const { data, error } = await db.from(collection).select(selections[collection]).eq('id', id).single()
  if (error) {
    if (error.code === 'PGRST116') return { record: null }
    return { record: null, error: formatDatabaseError(error) }
  }
  return { record: data ? flatten(collection, data as unknown as Record<string, unknown>) : null }
}

export async function find(collection: Collection, id: string): Promise<Entity | null> {
  const { record } = await findResult(collection, id)
  return record
}
