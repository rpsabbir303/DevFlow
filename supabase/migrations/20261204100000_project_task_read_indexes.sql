-- Build the indexes separately with CREATE INDEX CONCURRENTLY using
-- supabase/manual/project_task_read_indexes_concurrent.sql in autocommit mode.
-- Supabase migration files run in a transaction, where CONCURRENTLY is forbidden.
-- Fail closed if either index is missing, invalid, or name-conflicted.
do $$
begin
  if not exists (
    select 1 from pg_index i
    join pg_class c on c.oid = i.indexrelid
    where c.relnamespace = 'public'::regnamespace
      and c.relname = 'idx_tasks_project_created_at'
      and i.indrelid = 'public.tasks'::regclass
      and i.indisvalid and i.indisready and i.indpred is null
      and pg_get_indexdef(i.indexrelid) like '%USING btree (project_id, created_at DESC)%'
  ) then
    raise exception 'Missing or conflicting idx_tasks_project_created_at; build the reviewed index concurrently first';
  end if;

  if not exists (
    select 1 from pg_index i
    join pg_class c on c.oid = i.indexrelid
    where c.relnamespace = 'public'::regnamespace
      and c.relname = 'idx_tasks_created_at'
      and i.indrelid = 'public.tasks'::regclass
      and i.indisvalid and i.indisready and i.indpred is null
      and pg_get_indexdef(i.indexrelid) like '%USING btree (created_at DESC)%'
  ) then
    raise exception 'Missing or conflicting idx_tasks_created_at; build the reviewed index concurrently first';
  end if;
end
$$;
