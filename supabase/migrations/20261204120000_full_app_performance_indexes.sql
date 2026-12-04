-- Full-application performance indexes for RLS actor lookups, dashboard counts,
-- module sorting, and filtered list reads. Purely additive and idempotent.

-- 1. Supporting indexes for can_view_project_profile() & audit actor lookups
create index if not exists idx_submissions_reviewed_by
  on public.submissions (reviewed_by)
  where reviewed_by is not null;

create index if not exists idx_completed_work_reviewed_by
  on public.completed_work (reviewed_by)
  where reviewed_by is not null;

create index if not exists idx_project_resource_activity_actor_id
  on public.project_resource_activity (actor_id)
  where actor_id is not null;

create index if not exists idx_project_credentials_created_by
  on public.project_credentials (created_by)
  where created_by is not null;

create index if not exists idx_project_credentials_updated_by
  on public.project_credentials (updated_by)
  where updated_by is not null;

create index if not exists idx_project_env_vars_created_by
  on public.project_environment_variables (created_by)
  where created_by is not null;

create index if not exists idx_project_env_vars_updated_by
  on public.project_environment_variables (updated_by)
  where updated_by is not null;

create index if not exists idx_project_documents_uploaded_by
  on public.project_documents (uploaded_by)
  where uploaded_by is not null;

create index if not exists idx_project_documents_updated_by
  on public.project_documents (updated_by)
  where updated_by is not null;

create index if not exists idx_project_links_created_by
  on public.project_links (created_by)
  where created_by is not null;

create index if not exists idx_project_links_updated_by
  on public.project_links (updated_by)
  where updated_by is not null;

-- 2. Module list ordering, filtered queues, & dashboard/analytics indexes
create index if not exists idx_clients_created_at_desc
  on public.clients (created_at desc);

create index if not exists idx_projects_created_at_desc
  on public.projects (created_at desc);

create index if not exists idx_projects_status_created_at
  on public.projects (status, created_at desc);

create index if not exists idx_profiles_role_status_full_name
  on public.profiles (role, status, full_name);

create index if not exists idx_profiles_role_created_at
  on public.profiles (role, created_at desc);

create index if not exists idx_tasks_status_deadline
  on public.tasks (status, deadline);

create index if not exists idx_submissions_status_created_at
  on public.submissions (status, created_at desc);

create index if not exists idx_submissions_created_at_desc
  on public.submissions (created_at desc);

create index if not exists idx_submissions_task_work_date
  on public.submissions (task_id, work_date desc);

create index if not exists idx_completed_work_status_work_date
  on public.completed_work (status, work_date desc);

create index if not exists idx_completed_work_status_created_at
  on public.completed_work (status, created_at desc);

create index if not exists idx_completed_work_project_work_date
  on public.completed_work (project_id, work_date desc);

create index if not exists idx_completed_work_created_at_desc
  on public.completed_work (created_at desc);

create index if not exists idx_time_entries_task_work_date
  on public.time_entries (task_id, work_date desc);

create index if not exists idx_time_entries_developer_created_at
  on public.time_entries (developer_id, created_at desc);

create index if not exists idx_time_entries_created_at_desc
  on public.time_entries (created_at desc);

create index if not exists idx_reports_client_created_at
  on public.reports (client_id, created_at desc);

create index if not exists idx_reports_created_at_desc
  on public.reports (created_at desc);
