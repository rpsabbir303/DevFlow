-- DevFlow live schema inspection
-- Read-only catalog diagnostics for the Supabase SQL Editor.
--
-- This script only reads information_schema and pg_catalog, plus Storage
-- configuration metadata when that catalog is available. It does not read
-- rows from application tables, auth.users, or storage.objects.
-- It contains no INSERT, UPDATE, DELETE, DROP, ALTER, CREATE, or TRUNCATE.
--
-- Run each numbered section if the editor shows only one result at a time.
-- Do not add API keys, passwords, or user records to the saved output.

-- ---------------------------------------------------------------------------
-- 1. Public tables and columns
-- Confirms which base tables exist in public and lists their column definitions.
-- column_default is schema metadata such as now() or gen_random_uuid().
-- ---------------------------------------------------------------------------
select
  c.table_name,
  c.ordinal_position,
  c.column_name,
  c.data_type,
  c.udt_name,
  c.is_nullable,
  c.column_default
from information_schema.columns as c
where c.table_schema = 'public'
order by c.table_name, c.ordinal_position;

-- ---------------------------------------------------------------------------
-- 2. Enums and enum values
-- Reports public enum types, including the expected app_role values.
-- ---------------------------------------------------------------------------
select
  t.typname as enum_name,
  e.enumsortorder as sort_order,
  e.enumlabel as enum_value
from pg_type as t
join pg_enum as e on e.enumtypid = t.oid
join pg_namespace as n on n.oid = t.typnamespace
where n.nspname = 'public'
order by t.typname, e.enumsortorder;

-- ---------------------------------------------------------------------------
-- 3. Foreign key constraints and names
-- Names matter because PostgREST embeds fail when two FKs point at profiles
-- and a query does not name the relationship explicitly.
-- ---------------------------------------------------------------------------
select
  con.conname as constraint_name,
  src.relname as table_name,
  src_att.attname as column_name,
  src_cols.ordinality as column_position,
  ref_ns.nspname as foreign_schema,
  ref.relname as foreign_table,
  ref_att.attname as foreign_column
from pg_constraint as con
join pg_class as src on src.oid = con.conrelid
join pg_namespace as src_ns on src_ns.oid = src.relnamespace
join pg_class as ref on ref.oid = con.confrelid
join pg_namespace as ref_ns on ref_ns.oid = ref.relnamespace
join unnest(con.conkey) with ordinality as src_cols(attnum, ordinality) on true
join pg_attribute as src_att
  on src_att.attrelid = con.conrelid
 and src_att.attnum = src_cols.attnum
join unnest(con.confkey) with ordinality as ref_cols(attnum, ordinality)
  on ref_cols.ordinality = src_cols.ordinality
join pg_attribute as ref_att
  on ref_att.attrelid = con.confrelid
 and ref_att.attnum = ref_cols.attnum
where con.contype = 'f'
  and src_ns.nspname = 'public'
order by src.relname, con.conname, src_cols.ordinality;

-- ---------------------------------------------------------------------------
-- 4. Primary keys, unique constraints, check constraints, and exclusion constraints
-- Exclusion constraints are included because the timer overlap rule is not a
-- normal check constraint and would otherwise be absent from this inspection.
-- ---------------------------------------------------------------------------
select
  src.relname as table_name,
  con.conname as constraint_name,
  case con.contype
    when 'p' then 'PRIMARY KEY'
    when 'u' then 'UNIQUE'
    when 'c' then 'CHECK'
    when 'x' then 'EXCLUSION'
  end as constraint_type,
  pg_get_constraintdef(con.oid) as definition
from pg_constraint as con
join pg_class as src on src.oid = con.conrelid
join pg_namespace as src_ns on src_ns.oid = src.relnamespace
where src_ns.nspname = 'public'
  and con.contype in ('p', 'u', 'c', 'x')
order by src.relname, constraint_type, con.conname;

-- ---------------------------------------------------------------------------
-- 5. Indexes
-- Lists every index in public, including indexes created automatically for
-- primary keys and unique constraints.
-- ---------------------------------------------------------------------------
select
  tablename as table_name,
  indexname as index_name,
  indexdef as definition
from pg_indexes
where schemaname = 'public'
order by tablename, indexname;

-- ---------------------------------------------------------------------------
-- 6. Triggers on public tables and auth.users
-- Catalog definitions only. This does not read rows from auth.users.
-- ---------------------------------------------------------------------------
select
  n.nspname as schema_name,
  c.relname as table_name,
  t.tgname as trigger_name,
  pg_get_triggerdef(t.oid) as definition
from pg_trigger as t
join pg_class as c on c.oid = t.tgrelid
join pg_namespace as n on n.oid = c.relnamespace
where not t.tgisinternal
  and (
    n.nspname = 'public'
    or (n.nspname = 'auth' and c.relname = 'users')
  )
order by n.nspname, c.relname, t.tgname;

-- ---------------------------------------------------------------------------
-- 7. Public functions, security mode, search_path, and execute privileges
-- has_function_privilege is a catalog permission check. It does not call the
-- inspected function. A null access-control list means PostgreSQL default
-- privileges are still in effect.
-- ---------------------------------------------------------------------------
select
  p.proname as function_name,
  pg_get_function_identity_arguments(p.oid) as identity_arguments,
  pg_get_function_result(p.oid) as result_type,
  p.prosecdef as security_definer,
  p.proacl is null as uses_default_privileges,
  (
    select option_value
    from unnest(coalesce(p.proconfig, array[]::text[])) as config(option_value)
    where config.option_value like 'search_path=%'
    limit 1
  ) as search_path_setting,
  has_function_privilege('anon', p.oid, 'execute') as anon_can_execute,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated_can_execute
from pg_proc as p
join pg_namespace as n on n.oid = p.pronamespace
where n.nspname = 'public'
order by p.proname, identity_arguments;

-- ---------------------------------------------------------------------------
-- 8. RLS status and policies on every public table
-- relrowsecurity reports whether RLS is enabled. relforcerowsecurity reports
-- whether table owners are also subject to those policies.
-- ---------------------------------------------------------------------------
select
  c.relname as table_name,
  c.relrowsecurity as rls_enabled,
  c.relforcerowsecurity as rls_forced
from pg_class as c
join pg_namespace as n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relkind = 'r'
order by c.relname;

select
  tablename as table_name,
  policyname as policy_name,
  permissive,
  roles,
  cmd as command,
  qual as using_expression,
  with_check as check_expression
from pg_policies
where schemaname = 'public'
order by tablename, policyname;

-- ---------------------------------------------------------------------------
-- 9. Extensions and the schema where each extension is installed
-- ---------------------------------------------------------------------------
select
  e.extname as extension_name,
  n.nspname as extension_schema,
  e.extversion as extension_version
from pg_extension as e
join pg_namespace as n on n.oid = e.extnamespace
order by e.extname;

-- ---------------------------------------------------------------------------
-- 10. Storage bucket configuration and storage policies
-- Bucket metadata only: names, visibility, size limits, and MIME limits.
-- This does not select storage.objects, object names, or file paths.
-- Run the visibility check first. Run the bucket query only when it returns true.
-- ---------------------------------------------------------------------------
select
  to_regclass('storage.buckets') is not null as buckets_catalog_visible,
  to_regclass('storage.objects') is not null as objects_catalog_visible;

-- Bucket configuration only. Do not replace this with a query against storage.objects.
select
  b.id as bucket_id,
  b.name as bucket_name,
  b."public" as bucket_is_public,
  b.file_size_limit,
  b.allowed_mime_types
from storage.buckets as b
order by b.name;

select
  c.relname as table_name,
  c.relrowsecurity as rls_enabled,
  c.relforcerowsecurity as rls_forced
from pg_class as c
join pg_namespace as n on n.oid = c.relnamespace
where n.nspname = 'storage'
  and c.relname in ('buckets', 'objects')
  and c.relkind = 'r'
order by c.relname;

select
  tablename as table_name,
  policyname as policy_name,
  permissive,
  roles,
  cmd as command,
  qual as using_expression,
  with_check as check_expression
from pg_policies
where schemaname = 'storage'
  and tablename in ('buckets', 'objects')
order by tablename, policyname;

-- ---------------------------------------------------------------------------
-- 11. Expected DevFlow tables and supporting objects
-- Returns one row per expected object. exists = false means the migration has
-- not created it. This checks registry entries only, not table contents.
-- ---------------------------------------------------------------------------
select
  expected.object_name,
  to_regclass(expected.object_name) is not null as object_exists
from (
  values
    ('public.profiles'),
    ('public.clients'),
    ('public.projects'),
    ('public.tasks'),
    ('public.task_assignments'),
    ('public.submissions'),
    ('public.completed_work'),
    ('public.time_entries'),
    ('public.active_timers'),
    ('public.notifications'),
    ('public.activity_logs'),
    ('public.reports'),
    ('public.report_items'),
    ('public.attachments'),
    ('public.company_settings')
) as expected(object_name)
order by expected.object_name;

select
  expected.function_signature,
  to_regprocedure(expected.function_signature) is not null as function_exists
from (
  values
    ('public.create_profile()'),
    ('public.is_admin()'),
    ('public.is_active()'),
    ('public.is_assigned(uuid)'),
    ('public.check_completed_work_project()'),
    ('public.set_time_duration()'),
    ('public.timer_action(text,uuid,text)'),
    ('public.generate_monthly_report(uuid,text,text)'),
    ('public.create_task(jsonb)'),
    ('public.on_work_submitted()'),
    ('public.on_work_reviewed()'),
    ('public.on_task_assigned()')
) as expected(function_signature)
order by expected.function_signature;

select
  to_regtype('public.app_role') is not null as app_role_enum_exists;
