import type { Collection } from '@/types/models'

/** Security-invoker read views; underlying tables still enforce caller RLS. */
export const DEVFLOW_READ_VIEWS = ['task_list_rows'] as const

export type SqlPrivilege = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE'

export interface TablePermissionSpec {
  table: string
  /** Table privileges for the PostgreSQL `authenticated` role (enforced before RLS). */
  authenticated: readonly SqlPrivilege[]
  /** When defined, `UPDATE` is granted only on these exact columns (blocks e.g. `profiles.role`). */
  authenticatedUpdateColumns?: readonly string[]
  /** Table privileges for the `anon` role. DevFlow requires `[]` across all application tables. */
  anon: readonly SqlPrivilege[]
  /** Minimum privileges needed by server-only `service_role` scripts (CLI bootstrap / read diagnostics). */
  serviceRole: readonly SqlPrivilege[]
  /** Fields that `authenticated` sessions must never be able to write via PostgREST. */
  protectedColumns?: readonly string[]
  /** Human-readable RLS summary for Admin vs Developer vs Inactive/Anon. */
  rls: {
    admin: string
    developer: string
    inactiveAndAnon: string
  }
  /** Multi-FK embeds that require explicit foreign-key hints in PostgREST selects. */
  requiredFkHints?: readonly string[]
}

export interface RpcPermissionSpec {
  name: string
  signature: string
  securityDefiner: true
  fixedSearchPath: 'public'
  allowedCaller: 'ADMIN' | 'ACTIVE_DEVELOPER' | 'ADMIN_OR_ACTIVE_DEVELOPER'
  anonCanExecute: false
  authenticatedCanExecute: true
}

export interface StorageBucketSpec {
  id: string
  public: false
  maxBytes: number
  allowedMimeTypes: readonly string[]
  policySummary: string
}

export const DEVFLOW_TABLES: readonly TablePermissionSpec[] = [
  {
    table: 'profiles',
    authenticated: ['SELECT', 'UPDATE'],
    authenticatedUpdateColumns: ['full_name', 'phone', 'job_title', 'skills', 'avatar_path', 'joined_on', 'status'],
    anon: [],
    serviceRole: ['SELECT', 'UPDATE'],
    protectedColumns: ['id', 'email', 'role', 'created_at'],
    rls: {
      admin: 'Read all profiles; update DEVELOPER profiles or own active profile (cannot change role or deactivate ADMIN)',
      developer: 'Read own profile and teammates/actors on assigned projects via can_view_project_profile(); active developers can update own full_name/phone/job_title/skills/avatar_path only (trigger blocks role/status/joined_on)',
      inactiveAndAnon: 'Inactive users can only read own profile; anon has zero access',
    },
  },
  {
    table: 'clients',
    authenticated: ['SELECT', 'INSERT', 'UPDATE'],
    anon: [],
    serviceRole: ['SELECT'],
    rls: {
      admin: 'Full SELECT, INSERT, UPDATE (archiving uses status = ARCHIVED; no DELETE)',
      developer: 'SELECT only for clients linked to an assigned project via can_access_project() (requires is_active())',
      inactiveAndAnon: 'Blocked by is_active() and zero anon grants',
    },
  },
  {
    table: 'projects',
    authenticated: ['SELECT', 'INSERT', 'UPDATE'],
    anon: [],
    serviceRole: ['SELECT'],
    rls: {
      admin: 'Full SELECT, INSERT, UPDATE (no DELETE)',
      developer: 'SELECT and non-admin field UPDATE on assigned projects via can_access_project() (trigger blocks client_id/code/CANCELLED changes; INSERT/archive/DELETE remain Admin-only)',
      inactiveAndAnon: 'Blocked by is_active() and zero anon grants',
    },
  },
  {
    table: 'tasks',
    authenticated: ['SELECT', 'UPDATE'],
    anon: [],
    serviceRole: ['SELECT'],
    rls: {
      admin: 'SELECT and UPDATE (INSERT is revoked; creation must go through create_task RPC)',
      developer: 'SELECT and working-field/status UPDATE on assigned projects via can_access_project() (trigger blocks project_id/APPROVED/CANCELLED changes; creation uses create_task RPC)',
      inactiveAndAnon: 'Blocked by is_active() and zero anon grants',
    },
  },
  {
    table: 'task_assignments',
    authenticated: ['SELECT'],
    anon: [],
    serviceRole: ['SELECT'],
    rls: {
      admin: 'SELECT all assignments (writes occur inside create_task and update_task_assignments RPCs)',
      developer: 'SELECT all task assignments within assigned projects via can_access_task() (writes are ADMIN-only via update_task_assignments/create_task and require an existing project_members row, enforced by trigger)',
      inactiveAndAnon: 'Blocked by is_active() and zero anon grants',
    },
  },
  {
    table: 'submissions',
    authenticated: ['SELECT', 'INSERT', 'UPDATE'],
    anon: [],
    serviceRole: ['SELECT'],
    requiredFkHints: ['profiles!submissions_developer_id_fkey'],
    rls: {
      admin: 'SELECT and UPDATE review decision/feedback/reviewer fields',
      developer: 'SELECT own rows and submissions on assigned projects via can_access_task(); INSERT own PENDING_VERIFICATION rows for tasks in assigned projects with null review fields',
      inactiveAndAnon: 'Blocked by is_active() and zero anon grants',
    },
  },
  {
    table: 'completed_work',
    authenticated: ['SELECT', 'INSERT', 'UPDATE'],
    anon: [],
    serviceRole: ['SELECT'],
    requiredFkHints: ['profiles!completed_work_developer_id_fkey'],
    rls: {
      admin: 'SELECT and UPDATE review decision/feedback/reviewer fields',
      developer: 'SELECT own rows and work on assigned projects via can_access_project(); INSERT own PENDING_VERIFICATION rows for assigned projects with null review fields',
      inactiveAndAnon: 'Blocked by is_active() and zero anon grants',
    },
  },
  {
    table: 'time_entries',
    authenticated: ['SELECT', 'INSERT'],
    anon: [],
    serviceRole: ['SELECT'],
    rls: {
      admin: 'SELECT all time entries (immutable: no UPDATE/DELETE)',
      developer: 'SELECT own entries and entries on assigned projects via can_access_task(); INSERT manual entries for tasks in assigned projects (timer entries use timer_action RPC)',
      inactiveAndAnon: 'Blocked by is_active() and zero anon grants',
    },
  },
  {
    table: 'active_timers',
    authenticated: ['SELECT'],
    anon: [],
    serviceRole: ['SELECT'],
    rls: {
      admin: 'No developer timer access; state transitions occur inside timer_action RPC',
      developer: 'SELECT own active timer (requires is_active()); mutate via timer_action RPC only',
      inactiveAndAnon: 'Blocked by is_active() and zero anon grants',
    },
  },
  {
    table: 'notifications',
    authenticated: ['SELECT', 'UPDATE'],
    authenticatedUpdateColumns: ['read_at'],
    anon: [],
    serviceRole: ['SELECT', 'INSERT'],
    protectedColumns: ['id', 'user_id', 'title', 'message', 'type', 'created_at'],
    rls: {
      admin: 'SELECT own notifications; UPDATE read_at only on own rows',
      developer: 'SELECT own notifications; UPDATE read_at only on own rows (requires is_active())',
      inactiveAndAnon: 'Blocked by is_active() and zero anon grants',
    },
  },
  {
    table: 'activity_logs',
    authenticated: ['SELECT'],
    anon: [],
    serviceRole: ['SELECT', 'INSERT'],
    rls: {
      admin: 'SELECT only (written exclusively by SECURITY DEFINER triggers/RPCs and server-side service_role invitation lifecycle)',
      developer: 'Denied (logs_admin only)',
      inactiveAndAnon: 'Denied',
    },
  },
  {
    table: 'developer_invitations',
    authenticated: ['SELECT'],
    anon: [],
    serviceRole: ['SELECT', 'INSERT', 'UPDATE'],
    rls: {
      admin: 'SELECT all invitation records; writes occur exclusively via server-side service_role invitation routes',
      developer: 'Denied (developer_invitations_admin_select only)',
      inactiveAndAnon: 'Denied',
    },
  },
  {
    table: 'reports',
    authenticated: ['SELECT'],
    anon: [],
    serviceRole: ['SELECT'],
    rls: {
      admin: 'SELECT only (INSERT revoked; created exclusively by generate_monthly_report RPC)',
      developer: 'Denied (reports_admin_read only)',
      inactiveAndAnon: 'Denied',
    },
  },
  {
    table: 'report_items',
    authenticated: ['SELECT'],
    anon: [],
    serviceRole: ['SELECT'],
    rls: {
      admin: 'SELECT only (INSERT revoked; written inside generate_monthly_report RPC)',
      developer: 'Denied (report_items_admin_read only)',
      inactiveAndAnon: 'Denied',
    },
  },
  {
    table: 'attachments',
    authenticated: ['SELECT', 'INSERT', 'DELETE'],
    anon: [],
    serviceRole: ['SELECT'],
    rls: {
      admin: 'SELECT and DELETE all attachment metadata',
      developer: 'SELECT own attachments and evidence on assigned projects; INSERT/DELETE own PENDING_VERIFICATION evidence under <uid>/ prefix',
      inactiveAndAnon: 'Blocked by is_active() and zero anon grants',
    },
  },
  {
    table: 'company_settings',
    authenticated: ['SELECT', 'INSERT', 'UPDATE'],
    anon: [],
    serviceRole: ['SELECT'],
    rls: {
      admin: 'SELECT, INSERT, UPDATE company configuration and branding (singleton row id = true)',
      developer: 'SELECT read-only configuration when active',
      inactiveAndAnon: 'Blocked by is_active() and zero anon grants',
    },
  },
  {
    table: 'project_members',
    authenticated: ['SELECT', 'INSERT', 'DELETE'],
    anon: [],
    serviceRole: ['SELECT'],
    rls: {
      admin: 'Full SELECT, INSERT, DELETE for project team membership across all projects (managed through set_project_members / set_developer_projects RPCs)',
      developer: 'SELECT all team members on assigned projects via can_access_project(project_id) (INSERT/DELETE remain Admin-only)',
      inactiveAndAnon: 'Blocked by is_active() and zero anon grants',
    },
  },
  {
    table: 'project_credentials',
    authenticated: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
    anon: [],
    serviceRole: ['SELECT'],
    rls: {
      admin: 'Full SELECT, INSERT, UPDATE, DELETE across all projects (secrets AES-256-GCM encrypted at rest)',
      developer: 'Full SELECT, INSERT, UPDATE, DELETE on assigned projects via can_access_project(project_id)',
      inactiveAndAnon: 'Blocked by can_access_project() and zero anon grants',
    },
  },
  {
    table: 'project_environment_variables',
    authenticated: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
    anon: [],
    serviceRole: ['SELECT'],
    rls: {
      admin: 'Full SELECT, INSERT, UPDATE, DELETE across all projects (secret values AES-256-GCM encrypted)',
      developer: 'Full SELECT, INSERT, UPDATE, DELETE on assigned projects across all environments via can_access_project(project_id)',
      inactiveAndAnon: 'Blocked by can_access_project() and zero anon grants',
    },
  },
  {
    table: 'project_documents',
    authenticated: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
    anon: [],
    serviceRole: ['SELECT'],
    rls: {
      admin: 'Full SELECT, INSERT, UPDATE, DELETE across all projects',
      developer: 'Full SELECT, INSERT, UPDATE, DELETE on assigned projects via can_access_project(project_id)',
      inactiveAndAnon: 'Blocked by can_access_project() and zero anon grants',
    },
  },
  {
    table: 'project_links',
    authenticated: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
    anon: [],
    serviceRole: ['SELECT'],
    rls: {
      admin: 'Full SELECT, INSERT, UPDATE, DELETE across all projects',
      developer: 'Full SELECT, INSERT, UPDATE, DELETE on assigned projects via can_access_project(project_id)',
      inactiveAndAnon: 'Blocked by can_access_project() and zero anon grants',
    },
  },
  {
    table: 'project_resource_activity',
    authenticated: ['SELECT', 'INSERT'],
    anon: [],
    serviceRole: ['SELECT', 'INSERT'],
    rls: {
      admin: 'Append-only SELECT and INSERT across all projects',
      developer: 'Append-only SELECT and INSERT on assigned projects via can_access_project(project_id)',
      inactiveAndAnon: 'Blocked by can_access_project() and zero anon grants',
    },
  },
] as const

export const DEVFLOW_RPCS: readonly RpcPermissionSpec[] = [
  {
    name: 'delete_devflow_records',
    signature: 'public.delete_devflow_records(text,uuid[])',
    securityDefiner: true,
    fixedSearchPath: 'public',
    allowedCaller: 'ADMIN_OR_ACTIVE_DEVELOPER',
    anonCanExecute: false,
    authenticatedCanExecute: true,
  },
  {
    name: 'create_task',
    signature: 'public.create_task(jsonb)',
    securityDefiner: true,
    fixedSearchPath: 'public',
    allowedCaller: 'ADMIN',
    anonCanExecute: false,
    authenticatedCanExecute: true,
  },
  {
    name: 'update_task_assignments',
    signature: 'public.update_task_assignments(uuid,uuid[])',
    securityDefiner: true,
    fixedSearchPath: 'public',
    allowedCaller: 'ADMIN',
    anonCanExecute: false,
    authenticatedCanExecute: true,
  },
  {
    name: 'set_project_members',
    signature: 'public.set_project_members(uuid,uuid[],boolean)',
    securityDefiner: true,
    fixedSearchPath: 'public',
    allowedCaller: 'ADMIN',
    anonCanExecute: false,
    authenticatedCanExecute: true,
  },
  {
    name: 'set_developer_projects',
    signature: 'public.set_developer_projects(uuid,uuid[],boolean)',
    securityDefiner: true,
    fixedSearchPath: 'public',
    allowedCaller: 'ADMIN',
    anonCanExecute: false,
    authenticatedCanExecute: true,
  },
  {
    name: 'developer_update_task_status',
    signature: 'public.developer_update_task_status(uuid,text)',
    securityDefiner: true,
    fixedSearchPath: 'public',
    allowedCaller: 'ACTIVE_DEVELOPER',
    anonCanExecute: false,
    authenticatedCanExecute: true,
  },
  {
    name: 'generate_monthly_report',
    signature: 'public.generate_monthly_report(uuid,text,text)',
    securityDefiner: true,
    fixedSearchPath: 'public',
    allowedCaller: 'ADMIN',
    anonCanExecute: false,
    authenticatedCanExecute: true,
  },
  {
    name: 'timer_action',
    signature: 'public.timer_action(text,uuid,text)',
    securityDefiner: true,
    fixedSearchPath: 'public',
    allowedCaller: 'ACTIVE_DEVELOPER',
    anonCanExecute: false,
    authenticatedCanExecute: true,
  },
] as const

export const DEVFLOW_STORAGE_BUCKETS: readonly StorageBucketSpec[] = [
  {
    id: 'work-attachments',
    public: false,
    maxBytes: 10_485_760,
    allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'text/plain', 'application/zip'],
    policySummary: 'Private evidence bucket. Admins can read/delete all; active developers can read/upload/delete only under <auth.uid()>/...',
  },
  {
    id: 'workspace-assets',
    public: false,
    maxBytes: 2_097_152,
    allowedMimeTypes: ['image/png', 'image/jpeg', 'image/webp'],
    policySummary: 'Private branding/avatars bucket. Active users can read branding/ & avatars/; Admins manage branding/*; active users manage avatars/<auth.uid()>/*',
  },
  {
    id: 'project-vault-files',
    public: false,
    maxBytes: 26_214_400,
    allowedMimeTypes: [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'text/csv',
      'text/plain',
      'text/markdown',
      'application/json',
      'application/zip',
      'image/png',
      'image/jpeg',
      'image/svg+xml',
    ],
    policySummary: 'Private project vault document bucket. Access strictly scoped to <project_id>/* via can_access_project(project_id).',
  },
] as const

/** Map every app Collection to the tables touched by its embedded PostgREST `select()` expression. */
export const COLLECTION_SELECT_DEPENDENCIES: Record<Collection, readonly string[]> = {
  clients: ['clients'],
  projects: ['projects', 'clients'],
  profiles: ['profiles'],
  tasks: ['tasks', 'projects', 'clients', 'task_assignments', 'profiles'],
  submissions: ['submissions', 'profiles', 'tasks'],
  completed_work: ['completed_work', 'profiles', 'projects', 'clients'],
  time_entries: ['time_entries', 'tasks', 'projects'],
  reports: ['reports', 'clients'],
  notifications: ['notifications'],
  activity_logs: ['activity_logs', 'profiles'],
}
