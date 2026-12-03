-- DevFlow read-only privilege inspection for the `authenticated` role.
-- Single-row JSONB SELECT for Supabase SQL Editor.
-- Read-only catalog query only. No GRANT, REVOKE, INSERT, UPDATE, DELETE, or DDL.

WITH devflow_tables(table_name) AS (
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
    ('company_settings')
)
SELECT jsonb_build_object(
  'sql_editor_role', current_user,
  'authenticated_schema_usage', has_schema_privilege('authenticated', 'public', 'USAGE'),
  'requested_checks', jsonb_build_object(
    'tasks_select', has_table_privilege('authenticated', 'public.tasks', 'SELECT'),
    'clients_select', has_table_privilege('authenticated', 'public.clients', 'SELECT'),
    'projects_select', has_table_privilege('authenticated', 'public.projects', 'SELECT'),
    'profiles_select', has_table_privilege('authenticated', 'public.profiles', 'SELECT'),
    'task_assignments_select', has_table_privilege('authenticated', 'public.task_assignments', 'SELECT')
  ),
  'table_privileges', (
    SELECT jsonb_agg(
      jsonb_build_object(
        'table_name', dt.table_name,
        'exists', c.oid IS NOT NULL,
        'owner', r.rolname,
        'rls_enabled', c.relrowsecurity,
        'rls_forced', c.relforcerowsecurity,
        'authenticated_select', CASE WHEN c.oid IS NULL THEN NULL ELSE has_table_privilege('authenticated', c.oid, 'SELECT') END,
        'authenticated_insert', CASE WHEN c.oid IS NULL THEN NULL ELSE has_table_privilege('authenticated', c.oid, 'INSERT') END,
        'authenticated_update', CASE WHEN c.oid IS NULL THEN NULL ELSE has_table_privilege('authenticated', c.oid, 'UPDATE') END,
        'authenticated_delete', CASE WHEN c.oid IS NULL THEN NULL ELSE has_table_privilege('authenticated', c.oid, 'DELETE') END,
        'raw_acl', COALESCE(array_to_json(c.relacl)::jsonb, '[]'::jsonb)
      )
      ORDER BY dt.table_name
    )
    FROM devflow_tables dt
    LEFT JOIN pg_namespace n ON n.nspname = 'public'
    LEFT JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = dt.table_name AND c.relkind = 'r'
    LEFT JOIN pg_roles r ON r.oid = c.relowner
  ),
  'column_privileges_authenticated', (
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'table_name', table_name,
          'column_name', column_name,
          'privilege_type', privilege_type
        )
        ORDER BY table_name, column_name, privilege_type
      ),
      '[]'::jsonb
    )
    FROM information_schema.column_privileges
    WHERE table_schema = 'public'
      AND grantee = 'authenticated'
      AND table_name IN (SELECT table_name FROM devflow_tables)
  ),
  'helper_function_execute', (
    SELECT jsonb_agg(
      jsonb_build_object(
        'signature', f.sig,
        'exists', to_regprocedure(f.sig) IS NOT NULL,
        'authenticated_execute', CASE WHEN to_regprocedure(f.sig) IS NULL THEN NULL ELSE has_function_privilege('authenticated', to_regprocedure(f.sig), 'EXECUTE') END
      )
      ORDER BY f.sig
    )
    FROM (
      VALUES
        ('public.is_admin()'),
        ('public.is_active()'),
        ('public.is_assigned(uuid)'),
        ('public.create_task(jsonb)'),
        ('public.generate_monthly_report(uuid,text,text)'),
        ('public.timer_action(text,uuid,text)')
    ) AS f(sig)
  )
) AS privilege_diagnostics;
