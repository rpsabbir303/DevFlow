-- Run each statement in autocommit mode on staging first, then during an
-- approved production operation after backup verification. Never wrap in BEGIN.
-- Inspect pg_indexes/pg_index first: IF NOT EXISTS checks names, not definitions.
create index concurrently if not exists idx_tasks_project_created_at
  on public.tasks (project_id, created_at desc);

create index concurrently if not exists idx_tasks_created_at
  on public.tasks (created_at desc);
