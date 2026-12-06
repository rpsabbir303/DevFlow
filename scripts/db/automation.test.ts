import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEVFLOW_RPCS, DEVFLOW_STORAGE_BUCKETS, DEVFLOW_TABLES } from '../../src/lib/supabase/permissions-matrix'
import { parseConcurrentIndexStatements, runConcurrentIndexFile } from './lib/concurrent-indexes'
import { evaluateCatalogSnapshot, type CatalogInspectionPayload } from './lib/catalog-evaluator'
import { extractProjectRefFromUrl, redactSecrets } from './lib/env'
import { assertReadOnlySql, parseCliJsonRows } from './lib/management-api'
import { validateMigrationsDirectory, validateMigrationSql } from './lib/sql-validator'

function buildPassingCatalogSnapshot(): CatalogInspectionPayload {
  const tables = DEVFLOW_TABLES.map(t => ({
    table_name: t.table,
    exists: true,
    rls_enabled: true,
    rls_forced: [
      'developer_invitations',
      'project_members',
      'project_credentials',
      'project_environment_variables',
      'project_documents',
      'project_links',
      'project_resource_activity',
    ].includes(t.table),
  }))

  const table_grants: CatalogInspectionPayload['table_grants'] = []
  const column_grants_authenticated: CatalogInspectionPayload['column_grants_authenticated'] = []
  for (const t of DEVFLOW_TABLES) {
    for (const priv of t.authenticated) {
      if (priv === 'UPDATE' && t.authenticatedUpdateColumns) {
        for (const col of t.authenticatedUpdateColumns) {
          column_grants_authenticated.push({ table_name: t.table, column_name: col, privilege_type: 'UPDATE' })
        }
      } else {
        table_grants.push({ table_name: t.table, grantee: 'authenticated', privilege_type: priv })
      }
    }
  }

  const functions: CatalogInspectionPayload['functions'] = [
    ...DEVFLOW_RPCS.map(r => ({
      name: r.name,
      identity_args: '',
      security_definer: true,
      config: ['search_path=public'],
      uses_default_acl: false,
      anon_can_execute: false,
      authenticated_can_execute: true,
      service_role_can_execute: true,
      definition: `CREATE FUNCTION public.${r.name}() ...`,
    })),
    {
      name: 'create_profile',
      identity_args: '',
      security_definer: true,
      config: ['search_path=public'],
      uses_default_acl: false,
      anon_can_execute: false,
      authenticated_can_execute: false,
      service_role_can_execute: false,
      definition: "CREATE FUNCTION public.create_profile() ... initial_status := 'PENDING'; ...",
    },
    {
      name: 'protect_profile_sensitive_fields',
      identity_args: '',
      security_definer: false,
      config: ['search_path=public'],
      uses_default_acl: false,
      anon_can_execute: false,
      authenticated_can_execute: false,
      service_role_can_execute: false,
      definition: 'CREATE FUNCTION public.protect_profile_sensitive_fields() ... new.joined_on ...',
    },
    {
      name: 'can_access_project',
      identity_args: 'p_project_id uuid',
      security_definer: true,
      config: ['search_path=public'],
      uses_default_acl: false,
      anon_can_execute: false,
      authenticated_can_execute: true,
      service_role_can_execute: false,
      definition: 'SELECT public.is_active() AND ( public.is_admin() OR EXISTS (SELECT 1 FROM public.project_members ...))',
    },
    {
      name: 'protect_vault_resource_immutable_fields',
      identity_args: '',
      security_definer: false,
      config: ['search_path=public'],
      uses_default_acl: false,
      anon_can_execute: false,
      authenticated_can_execute: false,
      service_role_can_execute: false,
      definition: "CREATE FUNCTION ... v_payload->>'alg' <> 'aes-256-gcm' ...",
    },
    {
      name: 'sync_task_assignment_to_project_member',
      identity_args: '',
      security_definer: true,
      config: ['search_path=public'],
      uses_default_acl: false,
      anon_can_execute: false,
      authenticated_can_execute: false,
      service_role_can_execute: false,
      definition: 'INSERT INTO public.project_members ...',
    },
    {
      name: 'enforce_task_assignment_membership',
      identity_args: '',
      security_definer: true,
      config: ['search_path=public'],
      uses_default_acl: false,
      anon_can_execute: false,
      authenticated_can_execute: false,
      service_role_can_execute: false,
      definition: 'SELECT 1 FROM public.project_members pm ... RAISE EXCEPTION',
    },
    {
      name: 'apply_project_member_changes',
      identity_args: '',
      security_definer: true,
      config: ['search_path=public'],
      uses_default_acl: false,
      anon_can_execute: false,
      authenticated_can_execute: false,
      service_role_can_execute: false,
      definition: 'INSERT INTO public.project_members ... DELETE FROM public.project_members ...',
    },
    {
      name: 'set_updated_at',
      identity_args: '',
      security_definer: false,
      config: ['search_path=public'],
      uses_default_acl: false,
      anon_can_execute: false,
      authenticated_can_execute: false,
      service_role_can_execute: false,
      definition: 'new.updated_at := now();',
    },
  ]

  return {
    extensions: [
      { name: 'pgcrypto', schema: 'extensions', version: '1.3' },
      { name: 'btree_gist', schema: 'extensions', version: '1.7' },
    ],
    tables,
    columns: [
      { table_name: 'time_entries', column_name: 'paused_seconds', data_type: 'integer', is_nullable: 'NO', column_default: '0' },
      { table_name: 'tasks', column_name: 'start_date', data_type: 'date', is_nullable: 'YES', column_default: null },
    ],
    constraints: [
      { table_name: 'profiles', constraint_name: 'profiles_status_check', constraint_type: 'c', definition: "CHECK ((status = ANY (ARRAY['PENDING'::text, 'ACTIVE'::text, 'INACTIVE'::text, 'CANCELLED'::text])))" },
      { table_name: 'developer_invitations', constraint_name: 'developer_invitations_status_check', constraint_type: 'c', definition: "CHECK ((status = ANY (ARRAY['PENDING'::text, 'ACCEPTED'::text, 'EXPIRED'::text, 'CANCELLED'::text, 'SUPERSEDED'::text])))" },
      { table_name: 'project_environment_variables', constraint_name: 'project_env_vars_secret_storage_check', constraint_type: 'c', definition: 'CHECK (...)' },
    ],
    indexes: [
      { table_name: 'developer_invitations', index_name: 'idx_developer_invitations_one_pending_per_email', definition: 'CREATE UNIQUE INDEX ...' },
    ],
    public_policies: [
      { table_name: 'developer_invitations', policy_name: 'developer_invitations_admin_select', command: 'SELECT', roles: ['authenticated'], using_expression: 'is_admin()', check_expression: null },
      { table_name: 'profiles', policy_name: 'profiles_self_update', command: 'UPDATE', roles: ['authenticated'], using_expression: 'is_active()', check_expression: 'is_active()' },
      { table_name: 'projects', policy_name: 'projects_dev_read', command: 'SELECT', roles: ['authenticated'], using_expression: 'can_access_project(id)', check_expression: null },
      { table_name: 'clients', policy_name: 'clients_dev_read', command: 'SELECT', roles: ['authenticated'], using_expression: '(is_active() AND (EXISTS (SELECT 1 FROM projects p WHERE ((p.client_id = clients.id) AND can_access_project(p.id)))))', check_expression: null },
      { table_name: 'project_members', policy_name: 'project_members_admin', command: 'ALL', roles: ['authenticated'], using_expression: 'is_admin()', check_expression: 'is_admin()' },
      { table_name: 'project_members', policy_name: 'project_members_dev_read', command: 'SELECT', roles: ['authenticated'], using_expression: '(is_active() AND (developer_id = auth.uid()))', check_expression: null },
      ...['project_credentials', 'project_documents', 'project_links'].flatMap(tbl => [
        { table_name: tbl, policy_name: `${tbl}_select`, command: 'SELECT', roles: ['authenticated'], using_expression: 'can_access_project(project_id)', check_expression: null },
        { table_name: tbl, policy_name: `${tbl}_insert`, command: 'INSERT', roles: ['authenticated'], using_expression: null, check_expression: 'can_access_project(project_id)' },
        { table_name: tbl, policy_name: `${tbl}_update`, command: 'UPDATE', roles: ['authenticated'], using_expression: 'can_access_project(project_id)', check_expression: 'can_access_project(project_id)' },
        { table_name: tbl, policy_name: `${tbl}_delete`, command: 'DELETE', roles: ['authenticated'], using_expression: '(is_active() AND (is_admin() OR can_access_project(project_id)))', check_expression: null },
      ]),
      { table_name: 'project_environment_variables', policy_name: 'project_env_vars_select', command: 'SELECT', roles: ['authenticated'], using_expression: 'can_access_project(project_id)', check_expression: null },
      { table_name: 'project_environment_variables', policy_name: 'project_env_vars_insert', command: 'INSERT', roles: ['authenticated'], using_expression: null, check_expression: "(can_access_project(project_id) AND (is_admin() OR (NOT (is_secret AND (lower(btrim(environment)) = ANY (ARRAY['production'::text, 'prod'::text]))))))" },
      { table_name: 'project_environment_variables', policy_name: 'project_env_vars_update', command: 'UPDATE', roles: ['authenticated'], using_expression: "(can_access_project(project_id) AND (is_admin() OR (NOT (is_secret AND (lower(btrim(environment)) = ANY (ARRAY['production'::text, 'prod'::text]))))))", check_expression: "(can_access_project(project_id) AND (is_admin() OR (NOT (is_secret AND (lower(btrim(environment)) = ANY (ARRAY['production'::text, 'prod'::text]))))))" },
      { table_name: 'project_environment_variables', policy_name: 'project_env_vars_delete', command: 'DELETE', roles: ['authenticated'], using_expression: "(is_active() AND (is_admin() OR (can_access_project(project_id) AND (NOT (is_secret AND (lower(btrim(environment)) = ANY (ARRAY['production'::text, 'prod'::text])))))))", check_expression: null },
      { table_name: 'project_resource_activity', policy_name: 'project_resource_activity_select', command: 'SELECT', roles: ['authenticated'], using_expression: 'can_access_project(project_id)', check_expression: null },
      { table_name: 'project_resource_activity', policy_name: 'project_resource_activity_insert', command: 'INSERT', roles: ['authenticated'], using_expression: null, check_expression: 'can_access_project(project_id)' },
    ],
    storage_rls: [
      { table_name: 'buckets', rls_enabled: true, rls_forced: false },
      { table_name: 'objects', rls_enabled: true, rls_forced: false },
    ],
    storage_buckets: DEVFLOW_STORAGE_BUCKETS.map(b => ({
      id: b.id,
      name: b.id,
      public: b.public,
      file_size_limit: b.maxBytes,
      allowed_mime_types: [...b.allowedMimeTypes],
    })),
    storage_policies: [
      { table_name: 'objects', policy_name: 'project_vault_files_select', command: 'SELECT', roles: ['authenticated'], using_expression: 'can_access_project(...)', check_expression: null },
      { table_name: 'objects', policy_name: 'project_vault_files_insert', command: 'INSERT', roles: ['authenticated'], using_expression: null, check_expression: 'can_access_project(...)' },
      { table_name: 'objects', policy_name: 'project_vault_files_delete', command: 'DELETE', roles: ['authenticated'], using_expression: '(is_active() AND (is_admin() OR (can_access_project(...) AND (EXISTS (SELECT 1 FROM project_documents d WHERE (d.storage_path = objects.name))))))', check_expression: null },
    ],
    functions,
    triggers: [
      { schema_name: 'auth', table_name: 'users', trigger_name: 'on_auth_user_created', enabled: 'O', definition: 'AFTER INSERT' },
      { schema_name: 'public', table_name: 'profiles', trigger_name: 'profiles_audit_log', enabled: 'O', definition: 'AFTER UPDATE' },
      { schema_name: 'public', table_name: 'task_assignments', trigger_name: 'trg_task_assignments_sync_project_member', enabled: 'O', definition: 'AFTER INSERT' },
      { schema_name: 'public', table_name: 'task_assignments', trigger_name: 'trg_a_task_assignments_require_membership', enabled: 'O', definition: 'BEFORE INSERT' },
      { schema_name: 'public', table_name: 'project_credentials', trigger_name: 'trg_a_project_credentials_protect', enabled: 'O', definition: 'BEFORE INSERT OR UPDATE' },
      { schema_name: 'public', table_name: 'project_credentials', trigger_name: 'trg_z_project_credentials_set_updated_at', enabled: 'O', definition: 'BEFORE UPDATE' },
      { schema_name: 'public', table_name: 'project_environment_variables', trigger_name: 'trg_a_project_env_vars_protect', enabled: 'O', definition: 'BEFORE INSERT OR UPDATE' },
      { schema_name: 'public', table_name: 'project_environment_variables', trigger_name: 'trg_z_project_env_vars_set_updated_at', enabled: 'O', definition: 'BEFORE UPDATE' },
      { schema_name: 'public', table_name: 'project_documents', trigger_name: 'trg_a_project_documents_protect', enabled: 'O', definition: 'BEFORE INSERT OR UPDATE' },
      { schema_name: 'public', table_name: 'project_documents', trigger_name: 'trg_z_project_documents_set_updated_at', enabled: 'O', definition: 'BEFORE UPDATE' },
      { schema_name: 'public', table_name: 'project_links', trigger_name: 'trg_a_project_links_protect', enabled: 'O', definition: 'BEFORE INSERT OR UPDATE' },
      { schema_name: 'public', table_name: 'project_links', trigger_name: 'trg_z_project_links_set_updated_at', enabled: 'O', definition: 'BEFORE UPDATE' },
    ],
    table_grants,
    column_grants_authenticated,
  }
}

describe('Database Automation SQL Safety & Reconciliation Guardrails', () => {
  it('keeps production releases manual, backup-gated, and separate from Vercel Git pushes', () => {
    const workflow = readFileSync(join(process.cwd(), '.github/workflows/production-deploy.yml'), 'utf8')
    const vercel = JSON.parse(readFileSync(join(process.cwd(), 'vercel.json'), 'utf8')) as { git?: { deploymentEnabled?: boolean } }
    expect(workflow).toContain("if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'")
    expect(workflow).toContain('environment: production')
    expect(workflow).toContain('default: true')
    expect(workflow).toContain('db:backup:check -- --env=production --require-backup')
    expect(workflow).toContain('FLAGS="--require-backup"')
    expect(workflow).toContain('Check Vercel deployment credentials before migration')
    expect(vercel.git?.deploymentEnabled).toBe(false)
    const backupCheck = readFileSync(join(process.cwd(), 'scripts/db/backup-check.ts'), 'utf8')
    const migrate = readFileSync(join(process.cwd(), 'scripts/db/migrate.ts'), 'utf8')
    expect(backupCheck).toContain("targetEnv === 'production' || args.includes('--require-backup')")
    expect(migrate).toContain("targetEnv === 'production' || args.includes('--require-backup')")
    expect(migrate).toContain('validateBackupReceipt')
    expect(workflow).toContain('db:backup:logical -- --env=production')
  })

  it('requires concurrent indexes and validates their definitions before the task view migration', () => {
    const migration = readFileSync(join(process.cwd(), 'supabase/migrations/20261204100000_project_task_read_indexes.sql'), 'utf8').toLowerCase()
    const manual = readFileSync(join(process.cwd(), 'supabase/manual/project_task_read_indexes_concurrent.sql'), 'utf8').toLowerCase()
    expect(migration).toContain('i.indisvalid and i.indisready')
    expect(migration).toContain('raise exception')
    expect(migration).not.toMatch(/create index\s+if not exists/)
    expect(manual.match(/create index concurrently if not exists/g)).toHaveLength(2)
  })
  it('validates all existing DevFlow migrations with zero errors or destructive findings', () => {
    const res = validateMigrationsDirectory()
    expect(res.files).toEqual([
      '20261203051500_database_foundation_standardization.sql',
      '20261203060000_complete_backend_integration.sql',
      '20261203070000_developer_invitations_lifecycle.sql',
      '20261203080000_project_vault_system.sql',
      '20261203080100_reconcile_pg17_maintain_and_vault_delete_policy.sql',
      '20261203161927_developer_full_project_access.sql',
      '20261203173500_admin_project_task_assignment_workflow.sql',
      '20261204100000_project_task_read_indexes.sql',
      '20261204110000_task_list_search_view.sql',
      '20261204120000_full_app_performance_indexes.sql',
      '20261206090000_guarded_record_deletion.sql',
    ])
    expect(res.findings).toEqual([])
    expect(res.hasErrors).toBe(false)
    expect(res.hasDestructiveChanges).toBe(false)
  })

  it('blocks destructive DDL/DML, RLS disabling, GRANT ALL, anon grants, and silent Storage handlers', () => {
    const badDrop = validateMigrationSql('20261204000000_bad.sql', 'drop table public.projects;')
    expect(badDrop.some(f => f.rule === 'no-drop-table' && f.destructive && f.severity === 'ERROR')).toBe(true)

    const badDropCol = validateMigrationSql('20261204000001_bad.sql', 'alter table public.profiles drop column phone;')
    expect(badDropCol.some(f => f.rule === 'no-drop-column' && f.destructive)).toBe(true)

    const badTruncate = validateMigrationSql('20261204000002_bad.sql', 'truncate table public.activity_logs;')
    expect(badTruncate.some(f => f.rule === 'no-truncate' && f.destructive)).toBe(true)

    const badDelete = validateMigrationSql('20261204000003_bad.sql', 'delete from public.projects;')
    expect(badDelete.some(f => f.rule === 'no-top-level-delete' && f.destructive)).toBe(true)

    const badDisableRls = validateMigrationSql('20261204000004_bad.sql', 'alter table public.projects disable row level security;')
    expect(badDisableRls.some(f => f.rule === 'no-disable-rls' && f.destructive)).toBe(true)

    const badUnpairedDropPol = validateMigrationSql('20261204000005_bad.sql', 'drop policy if exists projects_dev_read on public.projects;')
    expect(badUnpairedDropPol.some(f => f.rule === 'no-unpaired-drop-policy' && f.destructive)).toBe(true)

    const badGrant = validateMigrationSql('20261204000006_bad.sql', 'grant select on table public.projects to anon;')
    expect(badGrant.some(f => f.rule === 'no-anon-or-public-grants' && f.severity === 'ERROR')).toBe(true)

    const badStorage = validateMigrationSql(
      '20261204000007_bad.sql',
      'do $$ begin create policy p on storage.objects; exception when insufficient_privilege then raise notice \'skip\'; end $$;',
    )
    expect(badStorage.some(f => f.rule === 'no-silent-storage-policy-failure')).toBe(true)
  })

  it('requires FORCE RLS, search_path, and REVOKE EXECUTE on new tables and functions', () => {
    const missingSecurity = validateMigrationSql(
      '20261204000008_missing_sec.sql',
      `
        create table if not exists public.new_items (id uuid primary key);
        create or replace function public.new_fn() returns void language sql security definer as $$ select 1; $$;
      `,
    )
    const rules = new Set(missingSecurity.map(f => f.rule))
    expect(rules.has('table-requires-rls')).toBe(true)
    expect(rules.has('table-requires-force-rls')).toBe(true)
    expect(rules.has('table-requires-explicit-revoke')).toBe(true)
    expect(rules.has('function-requires-search-path')).toBe(true)
    expect(rules.has('function-requires-explicit-revoke')).toBe(true)
  })

  it('enforces strict read-only guard on diagnostic SQL and allows 004_full_migration_reconciliation.sql', () => {
    const reconSql = readFileSync(
      join(process.cwd(), 'supabase', 'diagnostics', '004_full_migration_reconciliation.sql'),
      'utf8',
    )
    expect(() => assertReadOnlySql(reconSql)).not.toThrow()
    expect(() => assertReadOnlySql('DELETE FROM public.profiles')).toThrow()
    expect(() => assertReadOnlySql('DROP TABLE public.projects')).toThrow()
    expect(() => assertReadOnlySql('WITH x AS (SELECT 1) UPDATE public.projects SET name = \'a\'')).toThrow()
  })

  it('keeps catalog diagnostic expected_functions in sync with every DEVFLOW_RPCS application RPC', () => {
    const reconSql = readFileSync(
      join(process.cwd(), 'supabase', 'diagnostics', '004_full_migration_reconciliation.sql'),
      'utf8',
    )
    const block = reconSql.match(/expected_functions\(function_name\)\s+AS\s+\(([\s\S]*?)\)\s*SELECT/i)?.[1] ?? ''
    const allowlisted = [...block.matchAll(/\('([a-z0-9_]+)'\)/gi)].map(m => m[1])
    expect(allowlisted.length).toBeGreaterThan(0)
    expect(reconSql).toContain('20261206090000_guarded_record_deletion.sql')
    expect(reconSql).toContain("audit_version', 'devflow_reconciliation_v2'")

    for (const rpc of DEVFLOW_RPCS) {
      expect(allowlisted, `missing expected_functions entry for ${rpc.name}`).toContain(rpc.name)
    }

    const deleteRpc = DEVFLOW_RPCS.find(r => r.name === 'delete_devflow_records')
    expect(deleteRpc).toBeDefined()
    expect(deleteRpc?.signature).toBe('public.delete_devflow_records(text,uuid[])')
    expect(deleteRpc?.securityDefiner).toBe(true)
    expect(deleteRpc?.fixedSearchPath).toBe('public')
    expect(deleteRpc?.anonCanExecute).toBe(false)
    expect(deleteRpc?.authenticatedCanExecute).toBe(true)
  })

  it('redacts tokens, keys, project refs, and Postgres URLs from CLI output', () => {
    const fakeEnv = {
      NEXT_PUBLIC_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
      SUPABASE_ACCESS_TOKEN: 'sbp_secret_token_123456',
      SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_abcdef123456',
    } as unknown as NodeJS.ProcessEnv
    const raw =
      'Connecting to https://abcdefghijklmnopqrst.supabase.co with sbp_secret_token_123456 and postgres://user:pass@host:5432/db'
    const scrubbed = redactSecrets(raw, fakeEnv)
    expect(scrubbed).not.toContain('abcdefghijklmnopqrst')
    expect(scrubbed).not.toContain('sbp_secret_token_123456')
    expect(scrubbed).not.toContain('postgres://')
    expect(extractProjectRefFromUrl('https://abcdefghijklmnopqrst.supabase.co')).toBe('abcdefghijklmnopqrst')
  })

  it('evaluates full PostgreSQL catalog snapshots and catches security/reconciliation drift', () => {
    const clean = evaluateCatalogSnapshot(buildPassingCatalogSnapshot(), [
      '20261203051500',
      '20261203060000',
      '20261203070000',
      '20261203080000',
    ])
    expect(clean.hasFailures).toBe(false)
    expect(clean.migrations.every(m => m.status === 'APPLIED' && m.trackedInHistory === true)).toBe(true)

    const driftedSnap = buildPassingCatalogSnapshot()
    // Simulate drifted can_access_project missing is_active() and an obsolete helper present
    driftedSnap.functions = driftedSnap.functions.map(f =>
      f.name === 'can_access_project' ? { ...f, definition: 'SELECT public.is_admin() OR EXISTS (...)' } : f,
    )
    driftedSnap.functions.push({
      name: 'is_valid_aes_gcm_envelope',
      identity_args: 'p_payload jsonb, p_version integer, p_key_id text',
      security_definer: false,
      config: ['search_path=public'],
      uses_default_acl: false,
      anon_can_execute: false,
      authenticated_can_execute: false,
      service_role_can_execute: false,
      definition: 'SELECT true;',
    })
    driftedSnap.table_grants.push({ table_name: 'project_credentials', grantee: 'anon', privilege_type: 'SELECT' })
    driftedSnap.storage_policies = driftedSnap.storage_policies.map(p =>
      p.policy_name === 'project_vault_files_delete'
        ? {
            ...p,
            using_expression:
              '(is_active() AND (is_admin() OR (can_access_project(...) AND (EXISTS (SELECT 1 FROM project_documents d WHERE ((d.storage_path = d.name) AND (d.uploaded_by = auth.uid())))))))',
          }
        : p,
    )

    const drifted = evaluateCatalogSnapshot(driftedSnap, ['20261203051500'])
    expect(drifted.hasFailures).toBe(true)
    const failedObjs = new Set(drifted.checks.filter(c => c.status === 'FAIL').map(c => c.object))
    expect(failedObjs.has('function:can_access_project(uuid)')).toBe(true)
    expect(failedObjs.has('obsolete:is_valid_aes_gcm_envelope_absent')).toBe(true)
    expect(failedObjs.has('grants:no_anon_or_public')).toBe(true)
    expect(failedObjs.has('storage_policy:project_vault_files_delete')).toBe(true)
    expect(drifted.migrations.find(m => m.version === '20261203080000')?.status).toBe('PARTIAL')
  })

  it('parses Supabase CLI JSON rows cleanly across raw arrays, wrapper objects, and Target preambles', () => {
    expect(parseCliJsonRows('[{"version":"20261203051500"}]')).toEqual([{ version: '20261203051500' }])
    expect(parseCliJsonRows('Target: project abcdefghijklmnopqrst\n{"rows":[{"exists":true}]}')).toEqual([{ exists: true }])
    expect(parseCliJsonRows('{"result":[{"ok":1}]}')).toEqual([{ ok: 1 }])
    expect(() => parseCliJsonRows('{"_tag":"Error","error":{"message":"Auth needed"}}')).toThrow('Auth needed')
  })

  it('validates concurrent index statements, enforces backup gate, and sequences production-deploy steps safely', async () => {
    const manual = readFileSync(join(process.cwd(), 'supabase/manual/project_task_read_indexes_concurrent.sql'), 'utf8')
    const parsed = parseConcurrentIndexStatements(manual)
    expect(parsed).toHaveLength(2)
    expect(parsed.every(s => /^create index concurrently if not exists/i.test(s))).toBe(true)

    expect(() => parseConcurrentIndexStatements('CREATE INDEX idx_bad ON public.tasks (id);')).toThrow()
    expect(() =>
      parseConcurrentIndexStatements('BEGIN; CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ok ON public.tasks (id);'),
    ).toThrow()

    await expect(
      runConcurrentIndexFile({
        targetEnv: 'production',
        env: { DEVFLOW_BACKUP_RECEIPT_PATH: join(process.cwd(), 'nonexistent-receipt.json'), SUPABASE_PROJECT_REF: 'abcdefghijklmnopqrst' },
      }),
    ).rejects.toThrow(/Verified logical backup required/i)

    const workflow = readFileSync(join(process.cwd(), '.github/workflows/production-deploy.yml'), 'utf8')
    const checkPos = workflow.indexOf('db:backup:check -- --env=production --require-backup')
    const concurrentPos = workflow.indexOf('db:concurrent-indexes -- --env=production')
    const migratePos = workflow.indexOf('npm run db:migrate:production -- $FLAGS')
    const deployPos = workflow.indexOf('vercel deploy --prebuilt --prod')
    expect(checkPos).toBeGreaterThan(-1)
    expect(concurrentPos).toBeGreaterThan(checkPos)
    expect(migratePos).toBeGreaterThan(concurrentPos)
    expect(deployPos).toBeGreaterThan(migratePos)
  })
})
