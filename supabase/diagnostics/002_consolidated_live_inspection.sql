-- DevFlow consolidated live schema inspection
-- One read-only SELECT for the Supabase SQL Editor.
--
-- The editor shows only the final result, so every check is returned in the
-- single JSONB column "inspection". Run this whole file as one statement.
-- Do not append another statement after it.
--
-- Catalog only. This does not read application rows, auth.users rows,
-- credentials, emails, tokens, storage.objects, or file paths.
-- Status values:
--   present / missing
--     The pg_catalog entry is visible, or it is not.
--   not_permitted / cannot_inspect
--     The entry or schema is visible, but this role cannot read the detail.
--   present_with_different_signature
--     A function name exists, but not with the expected argument types.
-- On the SQL Editor role, "missing" means the object was not created.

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
    ('company_settings')
),
expected_functions(function_name, reg_signature) AS (
  VALUES
    ('create_profile', 'public.create_profile()'),
    ('is_admin', 'public.is_admin()'),
    ('is_active', 'public.is_active()'),
    ('is_assigned', 'public.is_assigned(uuid)'),
    ('check_completed_work_project', 'public.check_completed_work_project()'),
    ('set_time_duration', 'public.set_time_duration()'),
    ('timer_action', 'public.timer_action(text,uuid,text)'),
    ('generate_monthly_report', 'public.generate_monthly_report(uuid,text,text)'),
    ('create_task', 'public.create_task(jsonb)'),
    ('on_work_submitted', 'public.on_work_submitted()'),
    ('on_work_reviewed', 'public.on_work_reviewed()'),
    ('on_task_assigned', 'public.on_task_assigned()')
),
expected_triggers(schema_name, table_name, trigger_name) AS (
  VALUES
    ('auth', 'users', 'on_auth_user_created'),
    ('public', 'completed_work', 'completed_work_project_check'),
    ('public', 'time_entries', 'time_duration'),
    ('public', 'submissions', 'submission_created'),
    ('public', 'completed_work', 'completed_work_created'),
    ('public', 'submissions', 'submission_reviewed'),
    ('public', 'completed_work', 'completed_work_reviewed'),
    ('public', 'task_assignments', 'task_assigned')
),
required_extensions(extension_name) AS (
  VALUES
    ('pgcrypto'),
    ('btree_gist')
),
public_tables AS (
  SELECT
    c.oid,
    c.relname AS table_name,
    c.relrowsecurity AS rls_enabled,
    c.relforcerowsecurity AS rls_forced,
    (e.table_name IS NOT NULL) AS expected
  FROM pg_class AS c
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  LEFT JOIN expected_tables AS e ON e.table_name = c.relname
  WHERE n.nspname = 'public'
    AND c.relkind = 'r'
),
table_inventory AS (
  SELECT
    e.table_name,
    true AS expected,
    CASE
      WHEN t.oid IS NULL THEN 'missing'
      WHEN NOT has_table_privilege(t.oid, 'SELECT') THEN 'not_permitted'
      ELSE 'present'
    END AS status,
    t.rls_enabled,
    t.rls_forced,
    CASE
      WHEN t.oid IS NULL THEN 'missing'
      WHEN NOT has_table_privilege(t.oid, 'SELECT') THEN 'cannot_inspect'
      ELSE 'inspected'
    END AS columns_status
  FROM expected_tables AS e
  LEFT JOIN public_tables AS t ON t.table_name = e.table_name

  UNION ALL

  SELECT
    t.table_name,
    false AS expected,
    CASE
      WHEN NOT has_table_privilege(t.oid, 'SELECT') THEN 'not_permitted'
      ELSE 'present'
    END AS status,
    t.rls_enabled,
    t.rls_forced,
    CASE
      WHEN NOT has_table_privilege(t.oid, 'SELECT') THEN 'cannot_inspect'
      ELSE 'inspected'
    END AS columns_status
  FROM public_tables AS t
  WHERE NOT t.expected
),
table_columns AS (
  SELECT
    inventory.table_name,
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'ordinal_position', columns.ordinal_position,
          'column_name', columns.column_name,
          'data_type', columns.data_type,
          'udt_name', columns.udt_name,
          'is_nullable', columns.is_nullable,
          'column_default', columns.column_default
        )
        ORDER BY columns.ordinal_position
      ) FILTER (WHERE columns.column_name IS NOT NULL),
      '[]'::jsonb
    ) AS columns
  FROM table_inventory AS inventory
  LEFT JOIN information_schema.columns AS columns
    ON inventory.columns_status = 'inspected'
   AND columns.table_schema = 'public'
   AND columns.table_name = inventory.table_name
  GROUP BY inventory.table_name
),
tables_json AS (
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'name', inventory.table_name,
        'expected', inventory.expected,
        'status', inventory.status,
        'rls_enabled', inventory.rls_enabled,
        'rls_forced', inventory.rls_forced,
        'columns_status', inventory.columns_status,
        'columns', table_columns.columns
      )
      ORDER BY inventory.expected DESC, inventory.table_name
    ),
    '[]'::jsonb
  ) AS value
  FROM table_inventory AS inventory
  JOIN table_columns ON table_columns.table_name = inventory.table_name
),
enums_json AS (
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'name', enum_types.typname,
        'values', enum_types.values
      )
      ORDER BY enum_types.typname
    ),
    '[]'::jsonb
  ) AS value
  FROM (
    SELECT
      t.typname,
      jsonb_agg(e.enumlabel ORDER BY e.enumsortorder) AS values
    FROM pg_type AS t
    JOIN pg_namespace AS n ON n.oid = t.typnamespace
    JOIN pg_enum AS e ON e.enumtypid = t.oid
    WHERE n.nspname = 'public'
      AND t.typtype = 'e'
    GROUP BY t.typname
  ) AS enum_types
),
app_role_json AS (
  SELECT jsonb_build_object(
    'status',
    CASE
      WHEN app_role.oid IS NULL THEN 'missing'
      WHEN app_role.typtype <> 'e' THEN 'present_but_not_enum'
      ELSE 'present'
    END,
    'values', COALESCE(app_role.values, '[]'::jsonb)
  ) AS value
  FROM (
    SELECT 1
  ) AS anchor
  LEFT JOIN (
    SELECT
      t.oid,
      t.typtype,
      jsonb_agg(e.enumlabel ORDER BY e.enumsortorder)
        FILTER (WHERE e.enumlabel IS NOT NULL) AS values
    FROM pg_type AS t
    JOIN pg_namespace AS n ON n.oid = t.typnamespace
    LEFT JOIN pg_enum AS e ON e.enumtypid = t.oid
    WHERE n.nspname = 'public'
      AND t.typname = 'app_role'
    GROUP BY t.oid, t.typtype
  ) AS app_role ON true
),
constraints_json AS (
  SELECT
    COALESCE(jsonb_agg(item ORDER BY item->>'table_name', item->>'constraint_name') FILTER (WHERE item->>'constraint_type' = 'PRIMARY KEY'), '[]'::jsonb) AS primary_keys,
    COALESCE(jsonb_agg(item ORDER BY item->>'table_name', item->>'constraint_name') FILTER (WHERE item->>'constraint_type' = 'UNIQUE'), '[]'::jsonb) AS unique_constraints,
    COALESCE(jsonb_agg(item ORDER BY item->>'table_name', item->>'constraint_name') FILTER (WHERE item->>'constraint_type' = 'CHECK'), '[]'::jsonb) AS check_constraints,
    COALESCE(jsonb_agg(item ORDER BY item->>'table_name', item->>'constraint_name') FILTER (WHERE item->>'constraint_type' = 'EXCLUSION'), '[]'::jsonb) AS exclusion_constraints
  FROM (
    SELECT jsonb_build_object(
      'table_name', src.relname,
      'expected_table', src.relname IN (SELECT table_name FROM expected_tables),
      'constraint_name', con.conname,
      'constraint_type',
      CASE con.contype
        WHEN 'p' THEN 'PRIMARY KEY'
        WHEN 'u' THEN 'UNIQUE'
        WHEN 'c' THEN 'CHECK'
        WHEN 'x' THEN 'EXCLUSION'
      END,
      'definition', pg_get_constraintdef(con.oid)
    ) AS item
    FROM pg_constraint AS con
    JOIN pg_class AS src ON src.oid = con.conrelid
    JOIN pg_namespace AS src_ns ON src_ns.oid = src.relnamespace
    WHERE src_ns.nspname = 'public'
      AND con.contype IN ('p', 'u', 'c', 'x')
  ) AS constraints
),
foreign_keys_json AS (
  SELECT COALESCE(
    jsonb_agg(item ORDER BY item->>'table_name', item->>'constraint_name'),
    '[]'::jsonb
  ) AS value
  FROM (
    SELECT jsonb_build_object(
      'constraint_name', con.conname,
      'table_name', src.relname,
      'expected_table', src.relname IN (SELECT table_name FROM expected_tables),
      'columns', (
        SELECT COALESCE(jsonb_agg(att.attname ORDER BY cols.ordinality), '[]'::jsonb)
        FROM unnest(con.conkey) WITH ORDINALITY AS cols(attnum, ordinality)
        JOIN pg_attribute AS att
          ON att.attrelid = con.conrelid
         AND att.attnum = cols.attnum
      ),
      'foreign_schema', ref_ns.nspname,
      'foreign_table', ref.relname,
      'foreign_columns', (
        SELECT COALESCE(jsonb_agg(att.attname ORDER BY cols.ordinality), '[]'::jsonb)
        FROM unnest(con.confkey) WITH ORDINALITY AS cols(attnum, ordinality)
        JOIN pg_attribute AS att
          ON att.attrelid = con.confrelid
         AND att.attnum = cols.attnum
      )
    ) AS item
    FROM pg_constraint AS con
    JOIN pg_class AS src ON src.oid = con.conrelid
    JOIN pg_namespace AS src_ns ON src_ns.oid = src.relnamespace
    JOIN pg_class AS ref ON ref.oid = con.confrelid
    JOIN pg_namespace AS ref_ns ON ref_ns.oid = ref.relnamespace
    WHERE con.contype = 'f'
      AND src_ns.nspname = 'public'
  ) AS foreign_keys
),
indexes_json AS (
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'table_name', indexes.tablename,
        'expected_table', indexes.tablename IN (SELECT table_name FROM expected_tables),
        'index_name', indexes.indexname,
        'definition', indexes.indexdef
      )
      ORDER BY indexes.tablename, indexes.indexname
    ),
    '[]'::jsonb
  ) AS value
  FROM pg_indexes AS indexes
  WHERE indexes.schemaname = 'public'
),
trigger_rows AS (
  SELECT
    n.nspname AS schema_name,
    c.relname AS table_name,
    t.tgname AS trigger_name,
    pg_get_triggerdef(t.oid) AS definition
  FROM pg_trigger AS t
  JOIN pg_class AS c ON c.oid = t.tgrelid
  JOIN pg_namespace AS n ON n.oid = c.relnamespace
  WHERE NOT t.tgisinternal
    AND (
      n.nspname = 'public'
      OR (n.nspname = 'auth' AND c.relname = 'users')
    )
),
triggers_json AS (
  SELECT jsonb_build_object(
    'auth_users_catalog',
    CASE
      WHEN to_regclass('auth.users') IS NULL THEN 'not_visible'
      ELSE 'visible'
    END,
    'rows',
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'schema_name', schema_name,
            'table_name', table_name,
            'trigger_name', trigger_name,
            'definition', definition
          )
          ORDER BY schema_name, table_name, trigger_name
        )
        FROM trigger_rows
      ),
      '[]'::jsonb
    )
  ) AS value
),
expected_triggers_json AS (
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'schema_name', expected.schema_name,
        'table_name', expected.table_name,
        'trigger_name', expected.trigger_name,
        'status',
        CASE
          WHEN expected.schema_name = 'auth'
           AND expected.table_name = 'users'
           AND to_regclass('auth.users') IS NULL THEN 'cannot_inspect'
          WHEN rows.trigger_name IS NULL THEN 'missing'
          ELSE 'present'
        END
      )
      ORDER BY expected.schema_name, expected.table_name, expected.trigger_name
    ),
    '[]'::jsonb
  ) AS value
  FROM expected_triggers AS expected
  LEFT JOIN trigger_rows AS rows
    ON rows.schema_name = expected.schema_name
   AND rows.table_name = expected.table_name
   AND rows.trigger_name = expected.trigger_name
),
functions_json AS (
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'name', p.proname,
        'identity_arguments', pg_get_function_identity_arguments(p.oid),
        'result_type', pg_get_function_result(p.oid),
        'security_definer', p.prosecdef,
        'uses_default_privileges', p.proacl IS NULL,
        'search_path_setting', (
          SELECT config.option_value
          FROM unnest(COALESCE(p.proconfig, ARRAY[]::text[])) AS config(option_value)
          WHERE config.option_value LIKE 'search_path=%'
          LIMIT 1
        ),
        'anon_can_execute',
        CASE
          WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN NULL
          ELSE has_function_privilege('anon', p.oid, 'execute')
        END,
        'authenticated_can_execute',
        CASE
          WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN NULL
          ELSE has_function_privilege('authenticated', p.oid, 'execute')
        END
      )
      ORDER BY p.proname, pg_get_function_identity_arguments(p.oid)
    ),
    '[]'::jsonb
  ) AS value
  FROM pg_proc AS p
  JOIN pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
),
expected_functions_json AS (
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'name', expected.function_name,
        'expected_signature', expected.reg_signature,
        'status',
        CASE
          WHEN to_regprocedure(expected.reg_signature) IS NOT NULL THEN 'present'
          WHEN EXISTS (
            SELECT 1
            FROM pg_proc AS p
            JOIN pg_namespace AS n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public'
              AND p.proname = expected.function_name
          ) THEN 'present_with_different_signature'
          ELSE 'missing'
        END,
        'actual_signatures', (
          SELECT COALESCE(
            jsonb_agg(
              format('%s(%s)', p.proname, pg_get_function_identity_arguments(p.oid))
              ORDER BY pg_get_function_identity_arguments(p.oid)
            ),
            '[]'::jsonb
          )
          FROM pg_proc AS p
          JOIN pg_namespace AS n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname = expected.function_name
        )
      )
      ORDER BY expected.function_name
    ),
    '[]'::jsonb
  ) AS value
  FROM expected_functions AS expected
),
policies_json AS (
  SELECT COALESCE(
    jsonb_agg(item ORDER BY item->>'schema_name', item->>'table_name', item->>'policy_name'),
    '[]'::jsonb
  ) AS value
  FROM (
    SELECT jsonb_build_object(
      'schema_name', n.nspname,
      'table_name', c.relname,
      'expected_table', n.nspname = 'public' AND c.relname IN (SELECT table_name FROM expected_tables),
      'policy_name', pol.polname,
      'permissive', pol.polpermissive,
      'command',
      CASE pol.polcmd
        WHEN 'r' THEN 'SELECT'
        WHEN 'a' THEN 'INSERT'
        WHEN 'w' THEN 'UPDATE'
        WHEN 'd' THEN 'DELETE'
        WHEN '*' THEN 'ALL'
        ELSE pol.polcmd::text
      END,
      'roles', (
        SELECT COALESCE(jsonb_agg(role_name ORDER BY role_name), '[]'::jsonb)
        FROM (
          SELECT 'public'::text AS role_name
          WHERE 0 = ANY (pol.polroles)
          UNION ALL
          SELECT r.rolname::text
          FROM pg_roles AS r
          WHERE r.oid = ANY (pol.polroles)
        ) AS policy_roles
      ),
      'using_expression', pg_get_expr(pol.polqual, pol.polrelid),
      'check_expression', pg_get_expr(pol.polwithcheck, pol.polrelid)
    ) AS item
    FROM pg_policy AS pol
    JOIN pg_class AS c ON c.oid = pol.polrelid
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
  ) AS policies
),
extensions_json AS (
  SELECT jsonb_build_object(
    'installed',
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'name', e.extname,
            'schema', n.nspname,
            'version', e.extversion
          )
          ORDER BY e.extname
        )
        FROM pg_extension AS e
        JOIN pg_namespace AS n ON n.oid = e.extnamespace
      ),
      '[]'::jsonb
    ),
    'required',
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'name', required.extension_name,
            'status', CASE WHEN e.oid IS NULL THEN 'missing' ELSE 'present' END,
            'schema', n.nspname,
            'version', e.extversion
          )
          ORDER BY required.extension_name
        )
        FROM required_extensions AS required
        LEFT JOIN pg_extension AS e ON e.extname = required.extension_name
        LEFT JOIN pg_namespace AS n ON n.oid = e.extnamespace
      ),
      '[]'::jsonb
    )
  ) AS value
),
storage_relations AS (
  SELECT
    expected.relation_name,
    c.oid,
    c.relrowsecurity AS rls_enabled,
    c.relforcerowsecurity AS rls_forced
  FROM (
    VALUES
      ('buckets'),
      ('objects')
  ) AS expected(relation_name)
  LEFT JOIN pg_namespace AS n ON n.nspname = 'storage'
  LEFT JOIN pg_class AS c
    ON c.relnamespace = n.oid
   AND c.relname = expected.relation_name
   AND c.relkind = 'r'
),
storage_json AS (
  SELECT jsonb_build_object(
    'schema_status',
    CASE
      WHEN NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'storage') THEN 'missing'
      WHEN NOT has_schema_privilege('storage', 'USAGE') THEN 'not_permitted'
      ELSE 'present'
    END,
    'relations',
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'name', relation_name,
            'status',
            CASE
              WHEN oid IS NULL THEN 'missing'
              ELSE 'present'
            END,
            'select_privilege',
            CASE
              WHEN oid IS NULL THEN 'not_applicable'
              WHEN has_table_privilege(oid, 'SELECT') THEN 'permitted'
              ELSE 'not_permitted'
            END,
            'rls_enabled', rls_enabled,
            'rls_forced', rls_forced,
            'rows_queried',
            CASE
              WHEN relation_name <> 'buckets' OR oid IS NULL THEN false
              ELSE has_table_privilege(oid, 'SELECT')
            END
          )
          ORDER BY relation_name
        )
        FROM storage_relations
      ),
      '[]'::jsonb
    ),
    'buckets',
    CASE
      WHEN to_regclass('storage.buckets') IS NULL THEN
        jsonb_build_object('status', 'cannot_inspect', 'reason', 'relation_not_visible')
      WHEN NOT has_table_privilege(to_regclass('storage.buckets'), 'SELECT') THEN
        jsonb_build_object('status', 'cannot_inspect', 'reason', 'select_not_permitted')
      ELSE (
        SELECT jsonb_build_object(
          'status', 'inspected',
          'buckets', COALESCE(
            jsonb_agg(
              jsonb_build_object(
                'bucket_id', b.id,
                'bucket_name', b.name,
                'bucket_is_public', b."public",
                'file_size_limit', b.file_size_limit,
                'allowed_mime_types', b.allowed_mime_types
              )
              ORDER BY b.name
            ),
            '[]'::jsonb
          )
        )
        FROM storage.buckets AS b
      )
    END,
    'policies',
    COALESCE(
      (
        SELECT jsonb_agg(item ORDER BY item->>'table_name', item->>'policy_name')
        FROM (
          SELECT jsonb_build_object(
            'table_name', c.relname,
            'policy_name', pol.polname,
            'permissive', pol.polpermissive,
            'command',
            CASE pol.polcmd
              WHEN 'r' THEN 'SELECT'
              WHEN 'a' THEN 'INSERT'
              WHEN 'w' THEN 'UPDATE'
              WHEN 'd' THEN 'DELETE'
              WHEN '*' THEN 'ALL'
              ELSE pol.polcmd::text
            END,
            'roles', (
              SELECT COALESCE(jsonb_agg(role_name ORDER BY role_name), '[]'::jsonb)
              FROM (
                SELECT 'public'::text AS role_name
                WHERE 0 = ANY (pol.polroles)
                UNION ALL
                SELECT r.rolname::text
                FROM pg_roles AS r
                WHERE r.oid = ANY (pol.polroles)
              ) AS policy_roles
            ),
            'using_expression', pg_get_expr(pol.polqual, pol.polrelid),
            'check_expression', pg_get_expr(pol.polwithcheck, pol.polrelid)
          ) AS item
          FROM pg_policy AS pol
          JOIN pg_class AS c ON c.oid = pol.polrelid
          JOIN pg_namespace AS n ON n.oid = c.relnamespace
          WHERE n.nspname = 'storage'
            AND c.relname IN ('buckets', 'objects')
        ) AS storage_policies
      ),
      '[]'::jsonb
    )
  ) AS value
)
SELECT jsonb_build_object(
  'inspection', 'devflow_live_schema',
  'inspected_as', current_user,
  'search_path', current_setting('search_path'),
  'visibility_note',
  'missing means no catalog entry is visible to the SQL Editor role. not_permitted and cannot_inspect mean the entry or schema exists but its contents cannot be read. storage.objects is never queried.',
  'app_role', (SELECT value FROM app_role_json),
  'enums', (SELECT value FROM enums_json),
  'tables', (SELECT value FROM tables_json),
  'primary_keys', (SELECT primary_keys FROM constraints_json),
  'foreign_keys', (SELECT value FROM foreign_keys_json),
  'unique_constraints', (SELECT unique_constraints FROM constraints_json),
  'check_constraints', (SELECT check_constraints FROM constraints_json),
  'exclusion_constraints', (SELECT exclusion_constraints FROM constraints_json),
  'indexes', (SELECT value FROM indexes_json),
  'triggers', (SELECT value FROM triggers_json),
  'expected_triggers', (SELECT value FROM expected_triggers_json),
  'functions', (SELECT value FROM functions_json),
  'expected_functions', (SELECT value FROM expected_functions_json),
  'policies', (SELECT value FROM policies_json),
  'extensions', (SELECT value FROM extensions_json),
  'storage', (SELECT value FROM storage_json)
) AS inspection;
