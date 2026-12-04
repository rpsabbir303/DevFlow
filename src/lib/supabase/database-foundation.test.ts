import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'
import {
  COLLECTION_SELECT_DEPENDENCIES,
  DEVFLOW_RPCS,
  DEVFLOW_READ_VIEWS,
  DEVFLOW_STORAGE_BUCKETS,
  DEVFLOW_TABLES,
  type SqlPrivilege,
} from './permissions-matrix'

const mocks = vi.hoisted(() => ({
  supabaseServer: vi.fn(),
  isDemoMode: vi.fn(() => false),
  currentUser: vi.fn(),
}))

vi.mock('./server', () => ({ supabaseServer: mocks.supabaseServer }))
vi.mock('../config', () => ({ isDemoMode: mocks.isDemoMode, isSupabaseConfigured: () => true }))
vi.mock('@/lib/config', () => ({ isDemoMode: mocks.isDemoMode, isSupabaseConfigured: () => true }))
vi.mock('@/lib/supabase/server', () => ({ supabaseServer: mocks.supabaseServer }))
vi.mock('@/lib/auth', async importOriginal => {
  const actual = await importOriginal<typeof import('../auth')>()
  return { ...actual, currentUser: mocks.currentUser }
})

import { findResult, list, selections } from '../repository'
import { currentAuthState } from '../auth'
import { GET as getOptions } from '@/app/api/options/route'
import { PATCH as patchRecord } from '@/app/api/records/route'
import { GET as getReportPdf } from '@/app/api/reports/[id]/pdf/route'

const ROOT = process.cwd()
const MIGRATIONS_DIR = join(ROOT, 'supabase', 'migrations')
const FOUNDATION_MIGRATION_FILE = '20261203051500_database_foundation_standardization.sql'
const INTEGRATION_MIGRATION_FILE = '20261203060000_complete_backend_integration.sql'

function stripSqlComments(sql: string): string {
  return sql
    .split(/\r?\n/)
    .map(line => line.replace(/--.*$/, ''))
    .join('\n')
    .toLowerCase()
}

const MIGRATION_FILES = readdirSync(MIGRATIONS_DIR).filter(name => name.endsWith('.sql')).sort()
const FOUNDATION_SQL_NO_COMMENTS = stripSqlComments(readFileSync(join(MIGRATIONS_DIR, FOUNDATION_MIGRATION_FILE), 'utf8'))
const INTEGRATION_SQL_NO_COMMENTS = stripSqlComments(readFileSync(join(MIGRATIONS_DIR, INTEGRATION_MIGRATION_FILE), 'utf8'))
const ALL_MIGRATIONS_NO_COMMENTS = MIGRATION_FILES.map(file =>
  stripSqlComments(readFileSync(join(MIGRATIONS_DIR, file), 'utf8')),
).join('\n')
const ALL_MIGRATIONS_COMPACT = ALL_MIGRATIONS_NO_COMMENTS.replace(/,\s+/g, ',').replace(/\s+/g, ' ')

function walkSourceFiles(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...walkSourceFiles(full))
    else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) files.push(full)
  }
  return files
}

function tableSpec(name: string) {
  const spec = DEVFLOW_TABLES.find(item => item.table === name)
  if (!spec) throw new Error(`Missing table spec for ${name}`)
  return spec
}

type SimulatedActor = 'anon' | 'inactive' | 'developer' | 'admin'

/** Evaluates whether a simulated actor can perform an operation under DevFlow's privilege + RLS rules. */
function evaluateSimulatedAccess(
  actor: SimulatedActor,
  table: string,
  op: SqlPrivilege,
  options: { updateColumns?: string[]; ownRow?: boolean; targetRowRole?: 'ADMIN' | 'DEVELOPER'; assignedTask?: boolean; pendingWork?: boolean } = {},
): { allowed: boolean; code?: string; reason?: string } {
  const spec = tableSpec(table)

  // 1. PostgreSQL role table-level privileges (checked before RLS)
  if (actor === 'anon') {
    if (!spec.anon.includes(op)) return { allowed: false, code: '42501', reason: `permission denied for table ${table}` }
  } else {
    if (!spec.authenticated.includes(op)) return { allowed: false, code: '42501', reason: `permission denied for table ${table}` }
    if (op === 'UPDATE' && spec.authenticatedUpdateColumns && options.updateColumns) {
      const forbidden = options.updateColumns.filter(col => !spec.authenticatedUpdateColumns!.includes(col))
      if (forbidden.length > 0) {
        return { allowed: false, code: '42501', reason: `permission denied for column(s) ${forbidden.join(', ')} of table ${table}` }
      }
    }
  }

  // 2. RLS policies & trigger protections
  if (actor === 'inactive') {
    if (table === 'profiles' && op === 'SELECT' && options.ownRow) return { allowed: true }
    return { allowed: false, code: '42501', reason: 'RLS blocked inactive user' }
  }

  if (actor === 'developer') {
    if (['activity_logs', 'reports', 'report_items', 'developer_invitations'].includes(table)) return { allowed: false, code: '42501', reason: 'Admin-only table' }
    if (table === 'profiles') {
      if (op === 'SELECT' && options.ownRow) return { allowed: true }
      if (op === 'UPDATE' && options.ownRow) {
        const forbidden = (options.updateColumns || []).filter(col => !['full_name', 'phone', 'job_title', 'skills', 'avatar_path'].includes(col))
        if (forbidden.length === 0) return { allowed: true }
        return { allowed: false, code: '42501', reason: `Protected column(s): ${forbidden.join(', ')}` }
      }
      return { allowed: false, code: '42501', reason: 'Developers can only read/update own allowed profile fields' }
    }
    if (['clients', 'projects', 'tasks'].includes(table)) {
      if (op !== 'SELECT') return { allowed: false, code: '42501', reason: 'Developers have read-only access' }
      return options.assignedTask ? { allowed: true } : { allowed: false, code: '42501', reason: 'Unassigned project/client/task' }
    }
    if (table === 'task_assignments' || table === 'active_timers' || table === 'company_settings') {
      return op === 'SELECT' && (table === 'company_settings' || options.ownRow) ? { allowed: true } : { allowed: false, code: '42501' }
    }
    if (table === 'submissions') {
      if (op === 'SELECT') return options.ownRow ? { allowed: true } : { allowed: false, code: '42501' }
      if (op === 'INSERT') return options.ownRow && options.assignedTask ? { allowed: true } : { allowed: false, code: '42501' }
      return { allowed: false, code: '42501', reason: 'Developers cannot review/update submissions' }
    }
    if (table === 'completed_work') {
      if (op === 'SELECT' || op === 'INSERT') return options.ownRow ? { allowed: true } : { allowed: false, code: '42501' }
      return { allowed: false, code: '42501', reason: 'Developers cannot review/update completed work' }
    }
    if (table === 'time_entries') {
      return (op === 'SELECT' || op === 'INSERT') && options.ownRow && (op === 'SELECT' || options.assignedTask) ? { allowed: true } : { allowed: false, code: '42501' }
    }
    if (table === 'notifications') {
      return options.ownRow ? { allowed: true } : { allowed: false, code: '42501' }
    }
    if (table === 'attachments') {
      if (op === 'SELECT') return options.ownRow ? { allowed: true } : { allowed: false, code: '42501' }
      if (op === 'INSERT' || op === 'DELETE') return options.ownRow && options.pendingWork ? { allowed: true } : { allowed: false, code: '42501' }
      return { allowed: false, code: '42501' }
    }
  }

  if (actor === 'admin') {
    if (table === 'profiles' && op === 'UPDATE') {
      if (options.targetRowRole === 'ADMIN' && options.updateColumns?.includes('status')) {
        return { allowed: false, code: '42501', reason: 'Admin account status cannot be modified via client API' }
      }
      if (options.targetRowRole === 'ADMIN' && !options.ownRow) {
        return { allowed: false, code: '42501', reason: 'Cannot update another Admin profile' }
      }
    }
    return { allowed: true }
  }

  return { allowed: false, code: '42501' }
}

describe('DevFlow database foundation & permission matrix', () => {
  it('covers all 22 expected tables and every collection query in src/', () => {
    expect(DEVFLOW_TABLES).toHaveLength(22)
    for (const [collection, tables] of Object.entries(COLLECTION_SELECT_DEPENDENCIES)) {
      expect(collection in selections).toBe(true)
      for (const table of tables) {
        const spec = tableSpec(table)
        expect(spec.authenticated).toContain('SELECT')
      }
    }
  })

  it('keeps every .from() and .rpc() call across src/ within the centralized permission matrix', () => {
    const srcFiles = walkSourceFiles(join(ROOT, 'src'))
    const fromMatches: string[] = []
    const rpcMatches: string[] = []

    for (const file of srcFiles) {
      const content = readFileSync(file, 'utf8')
      for (const match of content.matchAll(/\.from\(\s*['"]([a-z_]+)['"]\s*\)/g)) {
        fromMatches.push(match[1])
      }
      for (const match of content.matchAll(/\.rpc\(\s*['"]([a-z_]+)['"]/g)) {
        rpcMatches.push(match[1])
      }
    }

    expect(fromMatches.length).toBeGreaterThan(0)
    for (const table of new Set(fromMatches)) {
      expect(DEVFLOW_TABLES.some(spec => spec.table === table) || DEVFLOW_READ_VIEWS.includes(table as typeof DEVFLOW_READ_VIEWS[number])).toBe(true)
    }
    for (const rpc of new Set(rpcMatches)) {
      expect(DEVFLOW_RPCS.some(spec => spec.name === rpc)).toBe(true)
    }
  })

  it('requires explicit foreign key hints on multi-FK embedded queries', () => {
    expect(selections.submissions).toContain('profiles!submissions_developer_id_fkey(full_name)')
    expect(selections.submissions).not.toMatch(/(^|,)profiles\(/)
    expect(selections.completed_work).toContain('profiles!completed_work_developer_id_fkey(full_name)')
    expect(selections.completed_work).not.toMatch(/(^|,)profiles\(/)
  })

  it('enforces Supabase CLI timestamp ordering and safe non-destructive rules across all migrations', () => {
    expect(MIGRATION_FILES).toContain(FOUNDATION_MIGRATION_FILE)
    expect(MIGRATION_FILES).toContain(INTEGRATION_MIGRATION_FILE)
    for (let i = 0; i < MIGRATION_FILES.length; i += 1) {
      expect(MIGRATION_FILES[i]).toMatch(/^\d{14}_[a-z0-9_]+\.sql$/)
      if (i > 0) {
        expect(MIGRATION_FILES[i].slice(0, 14) > MIGRATION_FILES[i - 1].slice(0, 14)).toBe(true)
      }
    }

    expect(ALL_MIGRATIONS_NO_COMMENTS).not.toMatch(/\bgrant\s+all\b/)
    expect(ALL_MIGRATIONS_NO_COMMENTS).not.toMatch(/\bdrop\s+table\b/)
    expect(ALL_MIGRATIONS_NO_COMMENTS).not.toMatch(/\btruncate\s+(table\s+)?public\./)

    for (const spec of DEVFLOW_TABLES) {
      expect(ALL_MIGRATIONS_NO_COMMENTS).toContain(`alter table public.${spec.table} enable row level security`)
      expect(ALL_MIGRATIONS_NO_COMMENTS).toContain(`public.${spec.table}`)
    }
  })

  it('protects sensitive profile fields, notification columns, and restricted writes in SQL', () => {
    expect(FOUNDATION_SQL_NO_COMMENTS).toContain('grant update (full_name, phone, job_title, skills, avatar_path, joined_on, status) on table public.profiles to authenticated')
    expect(INTEGRATION_SQL_NO_COMMENTS).toContain('revoke insert, update, delete, truncate, references, trigger on table public.profiles from public, anon, authenticated')
    expect(INTEGRATION_SQL_NO_COMMENTS).toContain('grant select on table public.profiles to authenticated')
    expect(INTEGRATION_SQL_NO_COMMENTS).toContain('grant update (full_name, phone, job_title, skills, avatar_path, joined_on, status) on table public.profiles to authenticated')
    expect(ALL_MIGRATIONS_NO_COMMENTS).not.toMatch(/grant\s+update\s*\([^)]*\b(role|email|id|created_at)\b[^)]*\)\s*on\s+table\s+public\.profiles\s+to\s+authenticated/)
    expect(FOUNDATION_SQL_NO_COMMENTS).toContain('create trigger protect_profile_sensitive_fields')
    expect(INTEGRATION_SQL_NO_COMMENTS).toContain('create trigger protect_profile_sensitive_fields')
    expect(INTEGRATION_SQL_NO_COMMENTS).toContain('create policy profiles_self_update on public.profiles')
    expect(INTEGRATION_SQL_NO_COMMENTS).toContain('create policy profiles_admin_write on public.profiles')
    expect(FOUNDATION_SQL_NO_COMMENTS).toContain('grant update (read_at) on table public.notifications to authenticated')
    expect(FOUNDATION_SQL_NO_COMMENTS).toContain('grant select, update on table public.tasks to authenticated')
    expect(ALL_MIGRATIONS_NO_COMMENTS).not.toMatch(/grant\s+[^;]*\binsert\b[^;]*on\s+table\s+public\.tasks\s+to\s+authenticated/)
    expect(ALL_MIGRATIONS_NO_COMMENTS).not.toMatch(/grant\s+[^;]*\binsert\b[^;]*on\s+table\s+public\.reports\s+to\s+authenticated/)
    expect(ALL_MIGRATIONS_NO_COMMENTS).not.toMatch(/grant\s+[^;]*\binsert\b[^;]*on\s+table\s+public\.activity_logs\s+to\s+authenticated/)
    expect(INTEGRATION_SQL_NO_COMMENTS).toContain('grant insert, update on table public.company_settings to authenticated')
    expect(INTEGRATION_SQL_NO_COMMENTS).toContain('grant insert, delete on table public.attachments to authenticated')
    expect(INTEGRATION_SQL_NO_COMMENTS).toContain('add column if not exists paused_seconds integer not null default 0 check (paused_seconds >= 0)')
    expect(INTEGRATION_SQL_NO_COMMENTS).toContain('on conflict (developer_id) do nothing')
    expect(INTEGRATION_SQL_NO_COMMENTS).toContain("when v_timer.state = 'running' then v_now")
    expect(INTEGRATION_SQL_NO_COMMENTS).toContain('else v_timer.updated_at')
    expect(INTEGRATION_SQL_NO_COMMENTS).toContain('v_ended_at := greatest(v_timer.updated_at, v_timer.started_at + make_interval(secs => v_seconds))')
    expect(INTEGRATION_SQL_NO_COMMENTS).toContain('v_paused_seconds := greatest(0, floor(extract(epoch from (v_ended_at - v_timer.started_at)))::integer - v_seconds)')
  })

  it('hardens search_path, EXECUTE grants, active-user checks, and private Storage buckets', () => {
    expect(ALL_MIGRATIONS_COMPACT).toContain('create or replace function public.set_time_duration() returns trigger language plpgsql set search_path = public')
    for (const rpc of DEVFLOW_RPCS) {
      expect(ALL_MIGRATIONS_COMPACT).toContain(`revoke all on function ${rpc.signature} from public,anon`)
      expect(ALL_MIGRATIONS_COMPACT).toContain(`grant execute on function ${rpc.signature} to authenticated`)
    }
    for (const triggerFn of [
      'public.create_profile()',
      'public.protect_profile_sensitive_fields()',
      'public.check_completed_work_project()',
      'public.set_time_duration()',
      'public.on_work_submitted()',
      'public.on_work_reviewed()',
      'public.on_task_assigned()',
      'public.log_entity_activity()',
    ]) {
      expect(ALL_MIGRATIONS_COMPACT).toContain(`revoke all on function ${triggerFn} from public,anon,authenticated`)
    }
    for (const bucket of DEVFLOW_STORAGE_BUCKETS) {
      expect(bucket.public).toBe(false)
      expect(ALL_MIGRATIONS_NO_COMMENTS).toContain(`'${bucket.id}'`)
    }
    expect(FOUNDATION_SQL_NO_COMMENTS).toContain("and storage_path like (auth.uid()::text || '/%')")
    expect(FOUNDATION_SQL_NO_COMMENTS).toContain('create policy assignments_dev_read on public.task_assignments')
    expect(FOUNDATION_SQL_NO_COMMENTS).toContain('using (public.is_active() and developer_id = auth.uid())')
  })

  it('simulates RBAC/RLS enforcement and blocks unauthorized role, status, and table writes', () => {
    expect(evaluateSimulatedAccess('anon', 'clients', 'SELECT')).toMatchObject({ allowed: false, code: '42501' })
    expect(evaluateSimulatedAccess('inactive', 'tasks', 'SELECT', { assignedTask: true })).toMatchObject({ allowed: false })
    expect(evaluateSimulatedAccess('inactive', 'profiles', 'SELECT', { ownRow: true })).toMatchObject({ allowed: true })

    // Developer boundaries (self-profile allowed fields vs protected role/status/joined_on/email/id/created_at)
    expect(evaluateSimulatedAccess('developer', 'profiles', 'UPDATE', { ownRow: true, updateColumns: ['full_name', 'job_title', 'phone', 'skills', 'avatar_path'] })).toMatchObject({ allowed: true })
    expect(evaluateSimulatedAccess('developer', 'profiles', 'UPDATE', { ownRow: true, updateColumns: ['role'] })).toMatchObject({ allowed: false, code: '42501' })
    expect(evaluateSimulatedAccess('developer', 'profiles', 'UPDATE', { ownRow: true, updateColumns: ['status'] })).toMatchObject({ allowed: false, code: '42501' })
    expect(evaluateSimulatedAccess('developer', 'profiles', 'UPDATE', { ownRow: true, updateColumns: ['joined_on'] })).toMatchObject({ allowed: false, code: '42501' })
    expect(evaluateSimulatedAccess('developer', 'profiles', 'UPDATE', { ownRow: true, updateColumns: ['email'] })).toMatchObject({ allowed: false, code: '42501' })
    expect(evaluateSimulatedAccess('developer', 'profiles', 'UPDATE', { ownRow: true, updateColumns: ['id'] })).toMatchObject({ allowed: false, code: '42501' })
    expect(evaluateSimulatedAccess('developer', 'profiles', 'UPDATE', { ownRow: true, updateColumns: ['created_at'] })).toMatchObject({ allowed: false, code: '42501' })
    expect(evaluateSimulatedAccess('developer', 'profiles', 'UPDATE', { ownRow: false, updateColumns: ['full_name'] })).toMatchObject({ allowed: false, code: '42501' })
    expect(evaluateSimulatedAccess('developer', 'tasks', 'UPDATE', { ownRow: true })).toMatchObject({ allowed: false })
    expect(evaluateSimulatedAccess('developer', 'submissions', 'UPDATE', { ownRow: true })).toMatchObject({ allowed: false })
    expect(evaluateSimulatedAccess('developer', 'reports', 'SELECT')).toMatchObject({ allowed: false })
    expect(evaluateSimulatedAccess('developer', 'activity_logs', 'SELECT')).toMatchObject({ allowed: false })
    expect(evaluateSimulatedAccess('developer', 'company_settings', 'UPDATE')).toMatchObject({ allowed: false })
    expect(evaluateSimulatedAccess('developer', 'submissions', 'INSERT', { ownRow: true, assignedTask: true })).toMatchObject({ allowed: true })
    expect(evaluateSimulatedAccess('developer', 'attachments', 'INSERT', { ownRow: true, pendingWork: true })).toMatchObject({ allowed: true })
    expect(evaluateSimulatedAccess('developer', 'attachments', 'DELETE', { ownRow: true, pendingWork: false })).toMatchObject({ allowed: false })

    // Admin boundaries & protected profile columns
    expect(evaluateSimulatedAccess('admin', 'profiles', 'UPDATE', { targetRowRole: 'DEVELOPER', updateColumns: ['role'] })).toMatchObject({ allowed: false, code: '42501' })
    expect(evaluateSimulatedAccess('admin', 'profiles', 'UPDATE', { targetRowRole: 'DEVELOPER', updateColumns: ['email'] })).toMatchObject({ allowed: false, code: '42501' })
    expect(evaluateSimulatedAccess('admin', 'profiles', 'UPDATE', { targetRowRole: 'ADMIN', ownRow: true, updateColumns: ['status'] })).toMatchObject({ allowed: false, code: '42501' })
    expect(evaluateSimulatedAccess('admin', 'profiles', 'UPDATE', { targetRowRole: 'DEVELOPER', updateColumns: ['full_name', 'job_title', 'phone', 'skills', 'joined_on', 'status'] })).toMatchObject({ allowed: true })
    expect(evaluateSimulatedAccess('admin', 'company_settings', 'UPDATE')).toMatchObject({ allowed: true })
    expect(evaluateSimulatedAccess('admin', 'tasks', 'INSERT')).toMatchObject({ allowed: false, code: '42501' })
    expect(evaluateSimulatedAccess('admin', 'reports', 'INSERT')).toMatchObject({ allowed: false, code: '42501' })
    expect(evaluateSimulatedAccess('admin', 'projects', 'SELECT')).toMatchObject({ allowed: true })
    expect(evaluateSimulatedAccess('admin', 'reports', 'SELECT')).toMatchObject({ allowed: true })
    expect(evaluateSimulatedAccess('admin', 'activity_logs', 'SELECT')).toMatchObject({ allowed: true })
    expect(evaluateSimulatedAccess('admin', 'notifications', 'UPDATE', { ownRow: true, updateColumns: ['read_at'] })).toMatchObject({ allowed: true })
    expect(evaluateSimulatedAccess('admin', 'notifications', 'UPDATE', { ownRow: true, updateColumns: ['title'] })).toMatchObject({ allowed: false, code: '42501' })
  })
})

describe('standardized error propagation across repository, auth, and API routes (mocked)', () => {
  beforeEach(() => {
    mocks.supabaseServer.mockReset()
    mocks.currentUser.mockReset()
    mocks.isDemoMode.mockReturnValue(false)
  })

  it('surfaces missing table privileges (42501) and relationship ambiguity (PGRST201) in list() and findResult()', async () => {
    const permissionError = { code: '42501', message: 'permission denied for table reports' }
    const ambiguityError = { code: 'PGRST201', message: "Could not embed because more than one relationship was found for 'submissions' and 'profiles'" }

    const makeListDb = (error: { code: string; message: string }) => ({
      from: () => ({
        select: () => ({
          range: () => ({
            order: async () => ({ data: null, count: null, error }),
          }),
        }),
      }),
    })

    mocks.supabaseServer.mockResolvedValueOnce(makeListDb(permissionError))
    const reportsRes = await list('reports')
    expect(reportsRes.error).toBe('42501: permission denied for table reports')

    mocks.supabaseServer.mockResolvedValueOnce(makeListDb(ambiguityError))
    const submissionsRes = await list('submissions')
    expect(submissionsRes.error).toContain('PGRST201')

    mocks.supabaseServer.mockResolvedValueOnce({
      from: () => ({
        select: () => ({
          eq: () => ({
            single: async () => ({ data: null, error: permissionError }),
          }),
        }),
      }),
    })
    const detailRes = await findResult('reports', '11111111-1111-4111-8111-111111111111')
    expect(detailRes).toEqual({ record: null, error: '42501: permission denied for table reports' })
  })

  it('fails loudly on /api/options when any lookup hits a permission error', async () => {
    mocks.currentUser.mockResolvedValue({ id: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'ADMIN' })
    mocks.supabaseServer.mockResolvedValue({
      from: (table: string) => ({
        select: () => ({
          // project_members lookup used for project-scoped assignee choices
          limit: async () => ({ data: [], error: null }),
          range: () => ({
            order: () => {
              const run = async () =>
                table === 'projects'
                  ? { data: null, count: null, error: { code: '42501', message: 'permission denied for table projects' } }
                  : { data: [], count: 0, error: null }
              return {
                eq: run,
                then: (resolve: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => run().then(resolve, reject),
              }
            },
          }),
        }),
      }),
    })

    const response = await getOptions(new Request('http://localhost/api/options'))
    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toMatchObject({
      error: 'Projects: 42501: permission denied for table projects',
    })
  })

  it('does not mask a 42501 tasks error as 404 when updating a task via /api/records', async () => {
    mocks.currentUser.mockResolvedValue({ id: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'ADMIN' })
    mocks.supabaseServer.mockResolvedValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            single: async () => ({ data: null, error: { code: '42501', message: 'permission denied for table tasks' } }),
          }),
        }),
      }),
    })

    const req = new Request('http://localhost/api/records', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'tasks',
        id: '11111111-1111-4111-8111-111111111111',
        values: {
          title: 'Updated task',
          description: 'Updated description',
          project_id: '22222222-2222-4222-8222-222222222222',
          priority: 'HIGH',
          status: 'ASSIGNED',
          estimated_hours: 4,
        },
      }),
    }) as unknown as NextRequest

    const response = await patchRecord(req)
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({ error: '42501: permission denied for table tasks' })
  })

  it('does not mask a 42501 reports error as 404 in PDF export', async () => {
    mocks.currentUser.mockResolvedValue({ id: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'ADMIN' })
    mocks.supabaseServer.mockResolvedValue({
      from: (table: string) => {
        if (table === 'reports') {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({ data: null, error: { code: '42501', message: 'permission denied for table reports' } }),
              }),
            }),
          }
        }
        return {
          select: () => ({
            limit: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
          }),
        }
      },
    })

    const req = new Request('http://localhost/api/reports/11111111-1111-4111-8111-111111111111/pdf') as unknown as NextRequest
    const response = await getReportPdf(req, { params: Promise.resolve({ id: '11111111-1111-4111-8111-111111111111' }) })
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({ error: '42501: permission denied for table reports' })
  })

  it('reports profile permission errors clearly via currentAuthState()', async () => {
    mocks.supabaseServer.mockResolvedValue({
      auth: { getUser: async () => ({ data: { user: { id: 'admin-1', email: 'admin@example.com' } } }) },
      from: () => ({
        select: () => ({
          eq: () => ({
            single: async () => ({ data: null, error: { code: '42501', message: 'permission denied for table profiles' } }),
          }),
        }),
      }),
    })
    await expect(currentAuthState()).resolves.toMatchObject({
      status: 'profile_error',
      code: '42501',
      message: 'permission denied for table profiles',
    })
  })
})
