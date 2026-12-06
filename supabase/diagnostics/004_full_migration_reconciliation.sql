-- ============================================================================
-- DevFlow Full Database Reconciliation & Security Catalog Audit (READ-ONLY)
-- Covers migrations:
--   - 20261203051500_database_foundation_standardization.sql
--   - 20261203060000_complete_backend_integration.sql
--   - 20261203070000_developer_invitations_lifecycle.sql
--   - 20261203080000_project_vault_system.sql
--   - 20261206090000_guarded_record_deletion.sql
--
-- expected_functions must include every application RPC listed in
-- DEVFLOW_RPCS (src/lib/supabase/permissions-matrix.ts), plus helper/trigger
-- functions required for security reconciliation. Keep this allowlist in sync
-- when adding new SECURITY DEFINER RPCs.
--
-- Strictly read-only SELECT returning a single JSONB inspection document.
-- Zero schema, privilege, policy, or row mutations.
-- ============================================================================

WITH expected_tables(table_name) AS (
  VALUES
    ('profiles'),
    ('clients'),
    ('projects'),
    ('tasks'),
    ('task_assignments'),
    ('submissions'),
    ('completed_work'),
    ('time_entries'),
    ('active_timers'),
    ('notifications'),
    ('activity_logs'),
    ('reports'),
    ('report_items'),
    ('attachments'),
    ('company_settings'),
    ('developer_invitations'),
    ('project_members'),
    ('project_credentials'),
    ('project_environment_variables'),
    ('project_documents'),
    ('project_links'),
    ('project_resource_activity')
),
expected_functions(function_name) AS (
  VALUES
    ('create_profile'),
    ('protect_profile_sensitive_fields'),
    ('is_admin'),
    ('is_active'),
    ('is_assigned'),
    ('can_access_project'),
    ('check_completed_work_project'),
    ('set_time_duration'),
    ('timer_action'),
    ('generate_monthly_report'),
    ('create_task'),
    ('update_task_assignments'),
    ('developer_update_task_status'),
    ('delete_devflow_records'),
    ('on_work_submitted'),
    ('on_work_reviewed'),
    ('on_task_assigned'),
    ('log_entity_activity'),
    ('sync_task_assignment_to_project_member'),
    ('set_project_members'),
    ('set_developer_projects'),
    ('apply_project_member_changes'),
    ('enforce_task_assignment_membership'),
    ('set_updated_at'),
    ('protect_vault_resource_immutable_fields'),
    ('is_valid_aes_gcm_envelope')
)
SELECT jsonb_build_object(
  'audit_version', 'devflow_reconciliation_v2',
  'inspected_as', current_user,
  'current_database', current_database(),
  'migration_history_table_exists', to_regclass('supabase_migrations.schema_migrations') IS NOT NULL,
  'extensions', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'name', e.extname,
      'schema', n.nspname,
      'version', e.extversion
    ) ORDER BY e.extname), '[]'::jsonb)
    FROM pg_extension e
    JOIN pg_namespace n ON n.oid = e.extnamespace
    WHERE e.extname IN ('pgcrypto', 'btree_gist')
  ),
  'tables', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'table_name', et.table_name,
      'exists', c.oid IS NOT NULL,
      'rls_enabled', c.relrowsecurity,
      'rls_forced', c.relforcerowsecurity,
      'owner', r.rolname
    ) ORDER BY et.table_name), '[]'::jsonb)
    FROM expected_tables et
    LEFT JOIN pg_namespace n ON n.nspname = 'public'
    LEFT JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = et.table_name AND c.relkind = 'r'
    LEFT JOIN pg_roles r ON r.oid = c.relowner
  ),
  'extra_public_tables', (
    SELECT COALESCE(jsonb_agg(c.relname ORDER BY c.relname), '[]'::jsonb)
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND c.relname NOT IN (SELECT table_name FROM expected_tables)
  ),
  'columns', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'table_name', col.table_name,
      'column_name', col.column_name,
      'data_type', col.data_type,
      'udt_name', col.udt_name,
      'is_nullable', col.is_nullable,
      'column_default', col.column_default
    ) ORDER BY col.table_name, col.ordinal_position), '[]'::jsonb)
    FROM information_schema.columns col
    WHERE col.table_schema = 'public'
      AND col.table_name IN (SELECT table_name FROM expected_tables)
  ),
  'constraints', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'table_name', c.relname,
      'constraint_name', con.conname,
      'constraint_type', con.contype,
      'definition', pg_get_constraintdef(con.oid)
    ) ORDER BY c.relname, con.contype, con.conname), '[]'::jsonb)
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN (SELECT table_name FROM expected_tables)
  ),
  'indexes', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'table_name', idx.tablename,
      'index_name', idx.indexname,
      'definition', idx.indexdef
    ) ORDER BY idx.tablename, idx.indexname), '[]'::jsonb)
    FROM pg_indexes idx
    WHERE idx.schemaname = 'public'
      AND idx.tablename IN (SELECT table_name FROM expected_tables)
  ),
  'public_policies', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'table_name', c.relname,
      'policy_name', pol.polname,
      'command', CASE pol.polcmd
        WHEN 'r' THEN 'SELECT'
        WHEN 'a' THEN 'INSERT'
        WHEN 'w' THEN 'UPDATE'
        WHEN 'd' THEN 'DELETE'
        WHEN '*' THEN 'ALL'
        ELSE pol.polcmd::text
      END,
      'permissive', pol.polpermissive,
      'roles', (
        SELECT COALESCE(jsonb_agg(COALESCE(r.rolname, 'public') ORDER BY COALESCE(r.rolname, 'public')), '[]'::jsonb)
        FROM unnest(pol.polroles) oid_val
        LEFT JOIN pg_roles r ON r.oid = oid_val
      ),
      'using_expression', pg_get_expr(pol.polqual, pol.polrelid),
      'check_expression', pg_get_expr(pol.polwithcheck, pol.polrelid)
    ) ORDER BY c.relname, pol.polname), '[]'::jsonb)
    FROM pg_policy pol
    JOIN pg_class c ON c.oid = pol.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
  ),
  'storage_rls', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'table_name', c.relname,
      'rls_enabled', c.relrowsecurity,
      'rls_forced', c.relforcerowsecurity
    ) ORDER BY c.relname), '[]'::jsonb)
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'storage' AND c.relname IN ('buckets', 'objects')
  ),
  'storage_buckets', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', b.id,
      'name', b.name,
      'public', b."public",
      'file_size_limit', b.file_size_limit,
      'allowed_mime_types', b.allowed_mime_types
    ) ORDER BY b.id), '[]'::jsonb)
    FROM storage.buckets b
  ),
  'storage_policies', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'table_name', c.relname,
      'policy_name', pol.polname,
      'command', CASE pol.polcmd
        WHEN 'r' THEN 'SELECT'
        WHEN 'a' THEN 'INSERT'
        WHEN 'w' THEN 'UPDATE'
        WHEN 'd' THEN 'DELETE'
        WHEN '*' THEN 'ALL'
        ELSE pol.polcmd::text
      END,
      'roles', (
        SELECT COALESCE(jsonb_agg(COALESCE(r.rolname, 'public') ORDER BY COALESCE(r.rolname, 'public')), '[]'::jsonb)
        FROM unnest(pol.polroles) oid_val
        LEFT JOIN pg_roles r ON r.oid = oid_val
      ),
      'using_expression', pg_get_expr(pol.polqual, pol.polrelid),
      'check_expression', pg_get_expr(pol.polwithcheck, pol.polrelid)
    ) ORDER BY c.relname, pol.polname), '[]'::jsonb)
    FROM pg_policy pol
    JOIN pg_class c ON c.oid = pol.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'storage'
      AND c.relname IN ('buckets', 'objects')
  ),
  'functions', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'name', p.proname,
      'identity_args', pg_get_function_identity_arguments(p.oid),
      'security_definer', p.prosecdef,
      'config', p.proconfig,
      'uses_default_acl', p.proacl IS NULL,
      'anon_can_execute', has_function_privilege('anon', p.oid, 'EXECUTE'),
      'authenticated_can_execute', has_function_privilege('authenticated', p.oid, 'EXECUTE'),
      'service_role_can_execute', has_function_privilege('service_role', p.oid, 'EXECUTE'),
      'definition', pg_get_functiondef(p.oid)
    ) ORDER BY p.proname), '[]'::jsonb)
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (SELECT function_name FROM expected_functions)
  ),
  'triggers', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'schema_name', n.nspname,
      'table_name', c.relname,
      'trigger_name', t.tgname,
      'enabled', t.tgenabled,
      'definition', pg_get_triggerdef(t.oid)
    ) ORDER BY n.nspname, c.relname, t.tgname), '[]'::jsonb)
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE NOT t.tgisinternal
      AND (
        (n.nspname = 'auth' AND c.relname = 'users')
        OR (n.nspname = 'public' AND c.relname IN (SELECT table_name FROM expected_tables))
      )
  ),
  'table_grants', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'table_name', c.relname,
      'grantee', COALESCE(r.rolname, 'PUBLIC'),
      'privilege_type', a.privilege_type
    ) ORDER BY c.relname, COALESCE(r.rolname, 'PUBLIC'), a.privilege_type), '[]'::jsonb)
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(c.relacl) a
    LEFT JOIN pg_roles r ON r.oid = a.grantee
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND c.relname IN (SELECT table_name FROM expected_tables)
      AND COALESCE(r.rolname, 'PUBLIC') IN ('PUBLIC', 'anon', 'authenticated', 'service_role')
  ),
  'column_grants_authenticated', (
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'table_name', c.relname,
      'column_name', att.attname,
      'privilege_type', a.privilege_type
    ) ORDER BY c.relname, att.attname, a.privilege_type), '[]'::jsonb)
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute att ON att.attrelid = c.oid
    CROSS JOIN LATERAL aclexplode(att.attacl) a
    JOIN pg_roles r ON r.oid = a.grantee
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND c.relname IN (SELECT table_name FROM expected_tables)
      AND att.attacl IS NOT NULL
      AND NOT att.attisdropped
      AND r.rolname = 'authenticated'
  )
) AS reconciliation_report;
