import type { SupabaseClient } from '@supabase/supabase-js'
import { isDemoMode } from './config'
import type { FormKind } from './forms'
import { supabaseServer } from './supabase/server'
import { taskDisplayId } from './task-id'

export type FormChoice = {
  id: string
  label: string
  client_id?: string
  project_id?: string
  project_ids?: string[]
  status?: string
  email?: string
  job_title?: string | null
}

type MemberProfile = {
  id?: string
  full_name?: string
  email?: string
  role?: string
  status?: string
  job_title?: string | null
}

export async function loadFormChoices(
  kind: FormKind,
  role: 'ADMIN' | 'DEVELOPER',
  existingDb?: SupabaseClient | null,
): Promise<Record<string, FormChoice[]>> {
  if (isDemoMode()) return {}
  const db = existingDb ?? (await supabaseServer())
  if (!db) return {}

  const taskForm = kind === 'tasks'
  const needsClients = kind === 'projects' || kind === 'completed_work' || kind === 'reports'
  const needsProjects = taskForm || kind === 'completed_work'
  const needsTasks = kind === 'submissions' || kind === 'time_entries'
  const needsMembers = role === 'ADMIN' && taskForm

  const [clientsRes, projectsRes, tasksRes, membersRes] = await Promise.all([
    needsClients
      ? db.from('clients').select('id,name,status').order('name', { ascending: true }).limit(500)
      : Promise.resolve({ data: [], error: null }),
    needsProjects
      ? db.from('projects').select('id,name,client_id,status').order('name', { ascending: true }).limit(500)
      : Promise.resolve({ data: [], error: null }),
    needsTasks
      ? db.from('tasks').select('id,title,project_id,status').order('title', { ascending: true }).limit(500)
      : Promise.resolve({ data: [], error: null }),
    needsMembers
      ? db
          .from('project_members')
          .select('project_id,developer_id,profiles!project_members_developer_id_fkey(id,full_name,email,job_title,role,status)')
          .limit(2000)
      : Promise.resolve({ data: [], error: null }),
  ])

  const out: Record<string, FormChoice[]> = {}

  if (needsClients && !clientsRes.error) {
    out.client_id = (clientsRes.data || []).map(r => ({
      id: String(r.id),
      label: r.status === 'ARCHIVED' ? `${String(r.name)} (Archived)` : String(r.name),
      status: String(r.status || 'ACTIVE'),
    }))
  }

  if (needsProjects && !projectsRes.error) {
    out.project_id = (projectsRes.data || []).map(r => ({
      id: String(r.id),
      label: r.status === 'CANCELLED' ? `${String(r.name)} (Cancelled)` : String(r.name),
      client_id: r.client_id ? String(r.client_id) : undefined,
      status: String(r.status || 'PLANNING'),
    }))
  }

  if (needsTasks && !tasksRes.error) {
    out.task_id = (tasksRes.data || []).map(r => ({
      id: String(r.id),
      label: `${taskDisplayId(String(r.id))} · ${String(r.title)}`,
      project_id: r.project_id ? String(r.project_id) : undefined,
      status: String(r.status || 'BACKLOG'),
    }))
  }

  if (needsMembers && !membersRes.error) {
    const byDev = new Map<
      string,
      { id: string; label: string; email: string; job_title: string | null; status: string; projectIds: Set<string> }
    >()
    for (const raw of (membersRes.data || []) as unknown as Array<Record<string, unknown>>) {
      const devId = String(raw.developer_id || '')
      const projectId = String(raw.project_id || '')
      const profile = raw.profiles as MemberProfile | null
      if (!devId || !projectId || !profile || profile.role !== 'DEVELOPER') continue
      const existing = byDev.get(devId)
      if (existing) {
        existing.projectIds.add(projectId)
      } else {
        byDev.set(devId, {
          id: devId,
          label: String(profile.full_name || profile.email || 'Developer'),
          email: String(profile.email || ''),
          job_title: profile.job_title ?? null,
          status: String(profile.status || 'ACTIVE'),
          projectIds: new Set([projectId]),
        })
      }
    }
    out.assigned_developer_ids = Array.from(byDev.values()).map(item => ({
      id: item.id,
      label: item.label,
      email: item.email,
      job_title: item.job_title,
      status: item.status,
      project_ids: Array.from(item.projectIds),
    }))
  }

  return out
}

export async function loadReportFormInitData(existingDb?: SupabaseClient | null): Promise<{
  clients: Array<{ id: string; label: string }>
  defaultNotes: string
}> {
  if (isDemoMode()) return { clients: [], defaultNotes: '' }
  const db = existingDb ?? (await supabaseServer())
  if (!db) return { clients: [], defaultNotes: '' }

  const [clientsRes, settingsRes] = await Promise.all([
    db.from('clients').select('id,name,status').order('name', { ascending: true }).limit(500),
    db.from('company_settings').select('default_report_notes').limit(1).maybeSingle(),
  ])

  const clients = (clientsRes.data || []).map(r => ({
    id: String(r.id),
    label: r.status === 'ARCHIVED' ? `${String(r.name)} (Archived)` : String(r.name),
  }))

  return {
    clients,
    defaultNotes: String(settingsRes.data?.default_report_notes || ''),
  }
}

export async function loadTimerInitData(
  userId: string,
  existingDb?: SupabaseClient | null,
): Promise<{
  timer: {
    task_id: string
    state: 'RUNNING' | 'PAUSED' | 'STOPPED'
    started_at: string
    segment_started_at: string | null
    accumulated_seconds: number
  } | null
  serverTime: string
  tasks: Array<{ id: string; label: string }>
}> {
  const serverTime = new Date().toISOString()
  if (isDemoMode()) return { timer: null, serverTime, tasks: [] }
  const db = existingDb ?? (await supabaseServer())
  if (!db) return { timer: null, serverTime, tasks: [] }

  const [timerRes, tasksRes] = await Promise.all([
    db
      .from('active_timers')
      .select('task_id,state,started_at,segment_started_at,accumulated_seconds')
      .eq('developer_id', userId)
      .maybeSingle(),
    db.from('tasks').select('id,title').order('title', { ascending: true }).limit(500),
  ])

  const timer = timerRes.data
    ? {
        task_id: String(timerRes.data.task_id),
        state: timerRes.data.state as 'RUNNING' | 'PAUSED' | 'STOPPED',
        started_at: String(timerRes.data.started_at),
        segment_started_at: timerRes.data.segment_started_at ? String(timerRes.data.segment_started_at) : null,
        accumulated_seconds: Number(timerRes.data.accumulated_seconds || 0),
      }
    : null

  const tasks = (tasksRes.data || []).map(t => ({
    id: String(t.id),
    label: `${taskDisplayId(String(t.id))} · ${String(t.title)}`,
  }))

  return { timer, serverTime: new Date().toISOString(), tasks }
}
