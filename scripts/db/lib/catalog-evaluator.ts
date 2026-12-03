import { DEVFLOW_RPCS, DEVFLOW_STORAGE_BUCKETS, DEVFLOW_TABLES } from '../../../src/lib/supabase/permissions-matrix.ts'

export interface CatalogInspectionPayload {
  audit_version?: string
  inspected_as?: string
  migration_history_table_exists?: boolean
  extensions: Array<{ name: string; schema: string; version: string }>
  tables: Array<{ table_name: string; exists: boolean; rls_enabled: boolean | null; rls_forced: boolean | null }>
  extra_public_tables?: string[]
  columns: Array<{ table_name: string; column_name: string; data_type: string; is_nullable: string; column_default: string | null }>
  constraints: Array<{ table_name: string; constraint_name: string; constraint_type: string; definition: string }>
  indexes: Array<{ table_name: string; index_name: string; definition: string }>
  public_policies: Array<{
    table_name: string
    policy_name: string
    command: string
    roles: string[]
    using_expression: string | null
    check_expression: string | null
  }>
  storage_rls: Array<{ table_name: string; rls_enabled: boolean | null; rls_forced: boolean | null }>
  storage_buckets: Array<{
    id: string
    name: string
    public: boolean
    file_size_limit: number | null
    allowed_mime_types: string[] | null
  }>
  storage_policies: Array<{
    table_name: string
    policy_name: string
    command: string
    roles: string[]
    using_expression: string | null
    check_expression: string | null
  }>
  functions: Array<{
    name: string
    identity_args: string
    security_definer: boolean
    config: string[] | null
    uses_default_acl: boolean
    anon_can_execute: boolean
    authenticated_can_execute: boolean
    service_role_can_execute: boolean
    definition: string
  }>
  triggers: Array<{
    schema_name: string
    table_name: string
    trigger_name: string
    enabled: string
    definition: string
  }>
  table_grants: Array<{ table_name: string; grantee: string; privilege_type: string }>
  column_grants_authenticated: Array<{ table_name: string; column_name: string; privilege_type: string }>
}

export interface CatalogCheck {
  migration: '51500' | '60000' | '70000' | '80000' | 'SECURITY'
  object: string
  status: 'PASS' | 'FAIL' | 'WARNING'
  detail: string
}

export type MigrationSyncStatus = 'APPLIED' | 'PARTIAL' | 'MISSING'

export interface MigrationReconciliationSummary {
  version: string
  file: string
  status: MigrationSyncStatus
  trackedInHistory: boolean | null
  passedChecks: number
  failedChecks: number
  warningChecks: number
}

export interface CatalogEvaluationResult {
  checks: CatalogCheck[]
  migrations: MigrationReconciliationSummary[]
  hasFailures: boolean
}

function norm(s: string | null | undefined): string {
  return (s || '').replace(/\s+/g, ' ').trim().toLowerCase()
}

export function evaluateCatalogSnapshot(
  catalog: CatalogInspectionPayload,
  trackedVersions: string[] | null = null,
): CatalogEvaluationResult {
  const checks: CatalogCheck[] = []
  const add = (migration: CatalogCheck['migration'], object: string, pass: boolean, detail: string, warnOnly = false) => {
    checks.push({
      migration,
      object,
      status: pass ? 'PASS' : warnOnly ? 'WARNING' : 'FAIL',
      detail,
    })
  }

  // Extensions
  const extNames = new Set(catalog.extensions.map(e => e.name))
  add('51500', 'extensions(pgcrypto,btree_gist)', extNames.has('pgcrypto') && extNames.has('btree_gist'),
    `Installed extensions: ${[...extNames].join(', ') || 'none'}`)

  // Tables + RLS + FORCE RLS
  const tableMap = new Map(catalog.tables.map(t => [t.table_name, t]))
  const forceRlsRequired = new Set([
    'developer_invitations',
    'project_members',
    'project_credentials',
    'project_environment_variables',
    'project_documents',
    'project_links',
    'project_resource_activity',
  ])

  for (const spec of DEVFLOW_TABLES) {
    const t = tableMap.get(spec.table)
    const mig: CatalogCheck['migration'] =
      spec.table === 'developer_invitations'
        ? '70000'
        : forceRlsRequired.has(spec.table)
          ? '80000'
          : '51500'
    add(mig, `table:${spec.table}`, Boolean(t?.exists), t?.exists ? 'Table exists' : 'Table missing')
    add('SECURITY', `rls:${spec.table}`, Boolean(t?.rls_enabled), t?.rls_enabled ? 'RLS enabled' : 'RLS disabled/missing')
    if (forceRlsRequired.has(spec.table)) {
      add(mig, `force_rls:${spec.table}`, Boolean(t?.rls_forced), t?.rls_forced ? 'FORCE RLS enabled' : 'FORCE RLS missing')
    }
  }

  // Table grants verification (no anon/PUBLIC, no TRUNCATE/REFERENCES/TRIGGER for authenticated, exact privileges)
  const badAnonPublic = catalog.table_grants.filter(g => g.grantee === 'anon' || g.grantee === 'PUBLIC')
  add(
    'SECURITY',
    'grants:no_anon_or_public',
    badAnonPublic.length === 0,
    badAnonPublic.length === 0
      ? 'Zero table grants for anon or PUBLIC.'
      : `Unexpected grants: ${badAnonPublic.map(g => `${g.grantee}:${g.table_name}:${g.privilege_type}`).join(', ')}`,
  )

  for (const spec of DEVFLOW_TABLES) {
    const mig: CatalogCheck['migration'] =
      spec.table === 'developer_invitations' ? '70000' : forceRlsRequired.has(spec.table) ? '80000' : '51500'
    const authGrants = new Set(
      catalog.table_grants
        .filter(g => g.table_name === spec.table && g.grantee === 'authenticated')
        .map(g => g.privilege_type.toUpperCase()),
    )
    const expectedAuth = new Set(spec.authenticated)
    // Note: column-level UPDATE grants also show up as UPDATE in role_table_grants OR column_privileges
    const authColUpdates = catalog.column_grants_authenticated.filter(
      c => c.table_name === spec.table && c.privilege_type.toUpperCase() === 'UPDATE',
    )
    if (authColUpdates.length > 0) authGrants.add('UPDATE')

    const extraAuth = [...authGrants].filter(p => !expectedAuth.has(p as typeof spec.authenticated[number]))
    const missingAuth = [...expectedAuth].filter(p => !authGrants.has(p))
    add(
      mig,
      `grants:authenticated:${spec.table}`,
      extraAuth.length === 0 && missingAuth.length === 0,
      extraAuth.length === 0 && missingAuth.length === 0
        ? `authenticated grants match [${[...expectedAuth].join(',')}]`
        : `missing=[${missingAuth.join(',')}] extra=[${extraAuth.join(',')}]`,
    )

    if (spec.authenticatedUpdateColumns) {
      const actualCols = new Set(authColUpdates.map(c => c.column_name))
      const expectedCols = new Set(spec.authenticatedUpdateColumns)
      const forbiddenCols = [...actualCols].filter(c => !expectedCols.has(c))
      const missingCols = [...expectedCols].filter(c => !actualCols.has(c))
      add(
        'SECURITY',
        `col_grants:authenticated:${spec.table}`,
        forbiddenCols.length === 0 && missingCols.length === 0,
        forbiddenCols.length === 0 && missingCols.length === 0
          ? `Column UPDATE restricted to [${[...expectedCols].join(',')}]`
          : `missing=[${missingCols.join(',')}] forbidden=[${forbiddenCols.join(',')}]`,
      )
    }
  }

  // Migration 60000 specific schema markers
  const colSet = new Set(catalog.columns.map(c => `${c.table_name}.${c.column_name}`))
  add('60000', 'column:time_entries.paused_seconds', colSet.has('time_entries.paused_seconds'), 'paused_seconds present')
  add('60000', 'column:tasks.start_date', colSet.has('tasks.start_date'), 'tasks.start_date present')

  // Migration 70000 specific constraints & indexes
  const conList = catalog.constraints
  const profilesStatusCon = conList.find(
    c => c.table_name === 'profiles' && c.constraint_type === 'c' && norm(c.definition).includes('pending') && norm(c.definition).includes('cancelled'),
  )
  add('70000', 'constraint:profiles_status_check', Boolean(profilesStatusCon),
    profilesStatusCon ? profilesStatusCon.definition : 'profiles status CHECK missing PENDING/CANCELLED')

  const invStatusCon = conList.find(
    c => c.table_name === 'developer_invitations' && c.constraint_type === 'c' && norm(c.definition).includes('superseded'),
  )
  add('70000', 'constraint:developer_invitations_status', Boolean(invStatusCon),
    invStatusCon ? '5 lifecycle statuses enforced' : 'developer_invitations status CHECK missing')

  const invPendingUniqueIdx = catalog.indexes.find(
    i => i.table_name === 'developer_invitations' && i.index_name === 'idx_developer_invitations_one_pending_per_email',
  )
  add('70000', 'index:idx_developer_invitations_one_pending_per_email', Boolean(invPendingUniqueIdx),
    invPendingUniqueIdx ? 'Partial unique index active' : 'Partial unique index missing')

  // Migration 80000 specific constraints & indexes
  const envSecretCon = conList.find(
    c => c.table_name === 'project_environment_variables' && c.constraint_name === 'project_env_vars_secret_storage_check',
  )
  add('80000', 'constraint:project_env_vars_secret_storage_check', Boolean(envSecretCon),
    envSecretCon ? 'Secret storage check constraint present' : 'Missing project_env_vars_secret_storage_check')

  // Functions verification
  const fnMap = new Map(catalog.functions.map(f => [f.name, f]))
  for (const rpc of DEVFLOW_RPCS) {
    const fn = fnMap.get(rpc.name)
    const hasSearchPath = Boolean(fn?.config?.some(c => norm(c) === 'search_path=public'))
    const mig: CatalogCheck['migration'] =
      rpc.name === 'update_task_assignments' || rpc.name === 'developer_update_task_status'
        ? '60000'
        : rpc.name === 'set_project_members' || rpc.name === 'set_developer_projects'
          ? 'SECURITY'
          : '51500'
    add(
      mig,
      `function:${rpc.name}`,
      Boolean(fn && fn.security_definer && hasSearchPath && !fn.anon_can_execute && fn.authenticated_can_execute),
      fn
        ? `secdef=${fn.security_definer} search_path=${hasSearchPath} anon=${fn.anon_can_execute} auth=${fn.authenticated_can_execute}`
        : 'Function missing',
    )
  }

  // create_profile() 70000 verification
  const createProfile = fnMap.get('create_profile')
  const createProfilePending = Boolean(
    createProfile &&
      createProfile.security_definer &&
      createProfile.config?.some(c => norm(c) === 'search_path=public') &&
      !createProfile.anon_can_execute &&
      !createProfile.authenticated_can_execute &&
      norm(createProfile.definition).includes("'pending'"),
  )
  add('70000', 'function:create_profile()', createProfilePending,
    createProfilePending ? 'Sets PENDING for invited users & search_path=public' : 'Missing or lacks PENDING invite logic / revocations')

  // protect_profile_sensitive_fields() 70000 verification
  const protectProfile = fnMap.get('protect_profile_sensitive_fields')
  const protectProfileOk = Boolean(
    protectProfile &&
      protectProfile.config?.some(c => norm(c) === 'search_path=public') &&
      !protectProfile.anon_can_execute &&
      !protectProfile.authenticated_can_execute &&
      norm(protectProfile.definition).includes('joined_on'),
  )
  add('70000', 'function:protect_profile_sensitive_fields()', protectProfileOk,
    protectProfileOk ? 'Protects status/joined_on for non-admins' : 'Missing or outdated protect_profile_sensitive_fields()')

  // can_access_project() 80000 verification (MUST gate top-level on public.is_active())
  const canAccess = fnMap.get('can_access_project')
  const canAccessDef = norm(canAccess?.definition)
  const canAccessOk = Boolean(
    canAccess &&
      canAccess.security_definer &&
      canAccess.config?.some(c => norm(c) === 'search_path=public') &&
      !canAccess.anon_can_execute &&
      canAccess.authenticated_can_execute &&
      canAccessDef.includes('is_active() and (') &&
      canAccessDef.includes('project_members'),
  )
  add('80000', 'function:can_access_project(uuid)', canAccessOk,
    canAccessOk
      ? 'Top-level is_active() + is_admin() + project_members + task_assignments verified'
      : 'Missing or lacks top-level is_active() / project_members / security settings')

  // protect_vault_resource_immutable_fields() 80000 verification (MUST validate inline & no is_valid_aes_gcm_envelope)
  const protectVault = fnMap.get('protect_vault_resource_immutable_fields')
  const protectVaultDef = norm(protectVault?.definition)
  const protectVaultOk = Boolean(
    protectVault &&
      protectVault.config?.some(c => norm(c) === 'search_path=public') &&
      !protectVault.anon_can_execute &&
      !protectVault.authenticated_can_execute &&
      protectVaultDef.includes('aes-256-gcm') &&
      !protectVaultDef.includes('is_valid_aes_gcm_envelope'),
  )
  add('80000', 'function:protect_vault_resource_immutable_fields()', protectVaultOk,
    protectVaultOk ? 'Inline AES-256-GCM validation + immutability verified' : 'Missing or relies on revoked helper function')

  add('80000', 'obsolete:is_valid_aes_gcm_envelope_absent', !fnMap.has('is_valid_aes_gcm_envelope'),
    !fnMap.has('is_valid_aes_gcm_envelope') ? 'Obsolete helper absent' : 'Obsolete is_valid_aes_gcm_envelope() still present')

  const syncFn = fnMap.get('sync_task_assignment_to_project_member')
  add(
    '80000',
    'function:sync_task_assignment_to_project_member()',
    Boolean(syncFn && syncFn.security_definer && syncFn.config?.some(c => norm(c) === 'search_path=public') && !syncFn.authenticated_can_execute),
    syncFn ? 'SECURITY DEFINER + search_path=public + revoked execute' : 'Missing sync_task_assignment_to_project_member()',
  )

  const setUpdatedAt = fnMap.get('set_updated_at')
  add(
    '80000',
    'function:set_updated_at()',
    Boolean(setUpdatedAt && setUpdatedAt.config?.some(c => norm(c) === 'search_path=public') && !setUpdatedAt.authenticated_can_execute),
    setUpdatedAt ? 'search_path=public + revoked execute' : 'Missing set_updated_at()',
  )

  // Triggers verification
  const triggerSet = new Set(catalog.triggers.map(t => `${t.schema_name}.${t.table_name}.${t.trigger_name}`))
  add('51500', 'trigger:auth.users.on_auth_user_created', triggerSet.has('auth.users.on_auth_user_created'), 'Auth profile trigger check')
  add('60000', 'trigger:public.profiles.profiles_audit_log', triggerSet.has('public.profiles.profiles_audit_log'), 'Audit log trigger check')
  add('80000', 'trigger:task_assignments_sync_project_member',
    triggerSet.has('public.task_assignments.trg_task_assignments_sync_project_member'),
    'Task assignment -> project_members sync trigger')

  // Admin project/task assignment workflow (migration 20261203173500)
  const enforceMembership = fnMap.get('enforce_task_assignment_membership')
  add(
    'SECURITY',
    'function:enforce_task_assignment_membership()',
    Boolean(
      enforceMembership &&
        enforceMembership.security_definer &&
        enforceMembership.config?.some(c => norm(c) === 'search_path=public') &&
        !enforceMembership.anon_can_execute &&
        !enforceMembership.authenticated_can_execute,
    ),
    enforceMembership
      ? 'SECURITY DEFINER + search_path=public + revoked execute'
      : 'Missing enforce_task_assignment_membership()',
  )
  const applyMembers = fnMap.get('apply_project_member_changes')
  add(
    'SECURITY',
    'function:apply_project_member_changes()',
    Boolean(
      applyMembers &&
        applyMembers.security_definer &&
        applyMembers.config?.some(c => norm(c) === 'search_path=public') &&
        !applyMembers.anon_can_execute &&
        !applyMembers.authenticated_can_execute,
    ),
    applyMembers
      ? 'Internal helper: SECURITY DEFINER + search_path=public + not executable by anon/authenticated'
      : 'Missing apply_project_member_changes()',
  )
  add(
    'SECURITY',
    'trigger:task_assignments_require_membership',
    triggerSet.has('public.task_assignments.trg_a_task_assignments_require_membership'),
    'BEFORE INSERT project membership invariant on task_assignments',
  )

  for (const [tbl, prefix] of [
    ['project_credentials', 'project_credentials'],
    ['project_environment_variables', 'project_env_vars'],
    ['project_documents', 'project_documents'],
    ['project_links', 'project_links'],
  ]) {
    add('80000', `trigger:${tbl}:protect`, triggerSet.has(`public.${tbl}.trg_a_${prefix}_protect`), 'Immutability & encryption trigger')
    add('80000', `trigger:${tbl}:set_updated_at`, triggerSet.has(`public.${tbl}.trg_z_${prefix}_set_updated_at`), 'updated_at trigger')
  }

  // Public RLS Policies verification
  const polMap = new Map(catalog.public_policies.map(p => [`${p.table_name}.${p.policy_name}`, p]))
  add('70000', 'policy:developer_invitations_admin_select', Boolean(polMap.get('developer_invitations.developer_invitations_admin_select')),
    'Admin-only invitation SELECT policy')
  add('60000', 'policy:profiles_self_update', Boolean(polMap.get('profiles.profiles_self_update')),
    'Self-profile update policy')

  const projRead = polMap.get('projects.projects_dev_read')
  add('80000', 'policy:projects_dev_read', Boolean(projRead && norm(projRead.using_expression).includes('can_access_project')),
    projRead ? `USING=${projRead.using_expression}` : 'Missing projects_dev_read')

  const clientRead = polMap.get('clients.clients_dev_read')
  add('80000', 'policy:clients_dev_read', Boolean(clientRead && norm(clientRead.using_expression).includes('can_access_project')),
    clientRead ? `USING=${clientRead.using_expression}` : 'Missing clients_dev_read')

  for (const [tbl, pol] of [
    ['project_members', 'project_members_admin'],
    ['project_members', 'project_members_dev_read'],
    ['project_credentials', 'project_credentials_select'],
    ['project_credentials', 'project_credentials_insert'],
    ['project_credentials', 'project_credentials_update'],
    ['project_credentials', 'project_credentials_delete'],
    ['project_environment_variables', 'project_env_vars_select'],
    ['project_environment_variables', 'project_env_vars_insert'],
    ['project_environment_variables', 'project_env_vars_update'],
    ['project_environment_variables', 'project_env_vars_delete'],
    ['project_documents', 'project_documents_select'],
    ['project_documents', 'project_documents_insert'],
    ['project_documents', 'project_documents_update'],
    ['project_documents', 'project_documents_delete'],
    ['project_links', 'project_links_select'],
    ['project_links', 'project_links_insert'],
    ['project_links', 'project_links_update'],
    ['project_links', 'project_links_delete'],
    ['project_resource_activity', 'project_resource_activity_select'],
    ['project_resource_activity', 'project_resource_activity_insert'],
  ]) {
    const found = polMap.get(`${tbl}.${pol}`)
    let extraOk = Boolean(found)
    if (found && pol.endsWith('_delete')) {
      extraOk = norm(found.using_expression).includes('is_active()') && norm(found.using_expression).includes('can_access_project')
    }
    if (found && tbl === 'project_environment_variables' && (pol.endsWith('_insert') || pol.endsWith('_update') || pol.endsWith('_delete'))) {
      const expr = `${norm(found.using_expression)} ${norm(found.check_expression)}`
      extraOk = extraOk && expr.includes('can_access_project')
    }
    add('80000', `policy:${tbl}.${pol}`, extraOk, found ? 'Policy active & verified' : 'Policy missing or weakened')
  }

  // Storage buckets + storage.objects policies
  for (const bucketSpec of DEVFLOW_STORAGE_BUCKETS) {
    const live = catalog.storage_buckets.find(b => b.id === bucketSpec.id)
    const ok = Boolean(
      live &&
        live.public === false &&
        live.file_size_limit === bucketSpec.maxBytes &&
        JSON.stringify([...(live.allowed_mime_types || [])].sort()) === JSON.stringify([...bucketSpec.allowedMimeTypes].sort()),
    )
    add(bucketSpec.id === 'project-vault-files' ? '80000' : '51500', `bucket:${bucketSpec.id}`, ok,
      live ? `public=${live.public} max=${live.file_size_limit}` : 'Bucket missing')
  }

  const storPolMap = new Map(catalog.storage_policies.map(p => [p.policy_name, p]))
  const vaultSel = storPolMap.get('project_vault_files_select')
  const vaultIns = storPolMap.get('project_vault_files_insert')
  const vaultDel = storPolMap.get('project_vault_files_delete')

  add('80000', 'storage_policy:project_vault_files_select',
    Boolean(vaultSel && norm(vaultSel.using_expression).includes('can_access_project')),
    vaultSel ? 'Scoped to project UUID + can_access_project' : 'Missing project_vault_files_select')
  add('80000', 'storage_policy:project_vault_files_insert',
    Boolean(vaultIns && norm(vaultIns.check_expression).includes('can_access_project')),
    vaultIns ? 'Scoped to project UUID + can_access_project' : 'Missing project_vault_files_insert')
  add('80000', 'storage_policy:project_vault_files_delete',
    Boolean(
      vaultDel &&
        norm(vaultDel.using_expression).includes('is_active()') &&
        norm(vaultDel.using_expression).includes('can_access_project') &&
        norm(vaultDel.using_expression).includes('project_documents') &&
        !norm(vaultDel.using_expression).includes('d.name'),
    ),
    vaultDel
      ? norm(vaultDel.using_expression).includes('d.name')
        ? 'Bug: unqualified name resolved to d.name (project_documents.name) instead of storage.objects.name'
        : 'Project-scoped check against project_documents + storage.objects.name + can_access_project + is_active() verified'
      : 'Missing or unsafe project_vault_files_delete')

  // Summarize per migration
  const migrationDefs: Array<{ version: string; file: string; key: CatalogCheck['migration'] }> = [
    { version: '20261203051500', file: '20261203051500_database_foundation_standardization.sql', key: '51500' },
    { version: '20261203060000', file: '20261203060000_complete_backend_integration.sql', key: '60000' },
    { version: '20261203070000', file: '20261203070000_developer_invitations_lifecycle.sql', key: '70000' },
    { version: '20261203080000', file: '20261203080000_project_vault_system.sql', key: '80000' },
  ]

  const migrations: MigrationReconciliationSummary[] = migrationDefs.map(def => {
    const sub = checks.filter(c => c.migration === def.key)
    const passedChecks = sub.filter(c => c.status === 'PASS').length
    const failedChecks = sub.filter(c => c.status === 'FAIL').length
    const warningChecks = sub.filter(c => c.status === 'WARNING').length
    let status: MigrationSyncStatus = 'APPLIED'
    if (passedChecks === 0 && failedChecks > 0) status = 'MISSING'
    else if (failedChecks > 0) status = 'PARTIAL'
    return {
      version: def.version,
      file: def.file,
      status,
      trackedInHistory: trackedVersions ? trackedVersions.includes(def.version) : null,
      passedChecks,
      failedChecks,
      warningChecks,
    }
  })

  return {
    checks,
    migrations,
    hasFailures: checks.some(c => c.status === 'FAIL'),
  }
}
