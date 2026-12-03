-- ============================================================================
-- DevFlow Consolidated Database Foundation Standardization Migration
-- Timestamp: 2026-12-03 05:15:00 UTC
--
-- Purpose:
--   Idempotently standardizes all 15 tables, constraints, non-destructive
--   indexes, SECURITY DEFINER/trigger functions (with fixed search_path),
--   RLS policies, least-privilege GRANT/REVOKE rules, profile-field protection,
--   and private Storage buckets + policies without modifying existing data or
--   existing Admin accounts.
--
-- Safety:
--   - Does NOT drop, truncate, or recreate existing tables.
--   - Does NOT modify existing user rows or roles.
--   - Does NOT disable RLS or grant unrestricted ALL privileges.
--   - Does NOT grant any table or function access to `anon` or `PUBLIC`.
-- ============================================================================

-- 1. Extensions & enum type --------------------------------------------------
create extension if not exists pgcrypto;
create extension if not exists btree_gist;

do $$
begin
  if to_regtype('public.app_role') is null then
    create type public.app_role as enum ('ADMIN', 'DEVELOPER');
  end if;
end $$;

-- 2. Baseline tables (complete no-op for tables already present) ------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null default '',
  role public.app_role not null default 'DEVELOPER',
  phone text,
  job_title text,
  skills text[],
  avatar_path text,
  joined_on date,
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'INACTIVE')),
  created_at timestamptz not null default now()
);

create table if not exists public.clients (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  company_name text not null,
  email text not null,
  phone text,
  address text,
  website text,
  notes text,
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'ARCHIVED')),
  created_at timestamptz not null default now()
);

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  code text not null unique,
  client_id uuid not null references public.clients(id),
  description text,
  type text not null,
  start_date date,
  due_date date,
  status text not null default 'PLANNING' check (status in ('PLANNING', 'ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED')),
  priority text not null default 'MEDIUM' check (priority in ('LOW', 'MEDIUM', 'HIGH', 'URGENT')),
  notes text,
  created_at timestamptz not null default now()
);

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text not null,
  project_id uuid not null references public.projects(id),
  priority text not null default 'MEDIUM' check (priority in ('LOW', 'MEDIUM', 'HIGH', 'URGENT')),
  status text not null default 'BACKLOG' check (status in ('BACKLOG', 'ASSIGNED', 'IN_PROGRESS', 'SUBMITTED_FOR_REVIEW', 'REVISION_REQUIRED', 'APPROVED', 'CANCELLED')),
  start_date date,
  deadline date,
  estimated_hours numeric(8,2),
  requirements text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

create table if not exists public.task_assignments (
  task_id uuid not null references public.tasks(id) on delete cascade,
  developer_id uuid not null references public.profiles(id),
  primary key (task_id, developer_id)
);

create table if not exists public.submissions (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks(id),
  developer_id uuid not null references public.profiles(id),
  title text not null,
  description text not null,
  work_date date not null,
  hours numeric(8,2) not null check (hours > 0 and hours <= 24),
  notes text,
  github_url text,
  figma_url text,
  live_url text,
  status text not null default 'PENDING_VERIFICATION' check (status in ('PENDING_VERIFICATION', 'APPROVED', 'REVISION_REQUIRED', 'REJECTED')),
  review_feedback text,
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.completed_work (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id),
  project_id uuid not null references public.projects(id),
  developer_id uuid not null references public.profiles(id),
  title text not null,
  description text not null,
  work_date date not null,
  hours numeric(8,2) not null check (hours > 0 and hours <= 24),
  category text not null,
  notes text,
  link_url text,
  status text not null default 'PENDING_VERIFICATION' check (status in ('PENDING_VERIFICATION', 'APPROVED', 'REVISION_REQUIRED', 'REJECTED')),
  review_feedback text,
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.time_entries (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks(id),
  developer_id uuid not null references public.profiles(id),
  work_date date not null,
  started_at timestamptz not null,
  ended_at timestamptz not null,
  duration_minutes integer not null check (duration_minutes > 0 and duration_minutes <= 1440),
  notes text not null,
  source text not null default 'MANUAL' check (source in ('MANUAL', 'TIMER')),
  created_at timestamptz not null default now(),
  check (ended_at > started_at)
);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'no_overlapping_time'
      and conrelid = 'public.time_entries'::regclass
  ) then
    alter table public.time_entries
      add constraint no_overlapping_time
      exclude using gist (developer_id with =, tstzrange(started_at, ended_at, '[)') with &&);
  end if;
end $$;

create table if not exists public.active_timers (
  developer_id uuid primary key references public.profiles(id),
  task_id uuid not null references public.tasks(id),
  state text not null check (state in ('RUNNING', 'PAUSED', 'STOPPED')),
  started_at timestamptz not null,
  segment_started_at timestamptz,
  accumulated_seconds integer not null default 0 check (accumulated_seconds >= 0),
  notes text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id),
  title text not null,
  message text not null,
  type text not null,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.activity_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles(id),
  action text not null,
  entity_type text not null,
  entity_id text not null,
  details jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id),
  period text not null,
  version integer not null default 1,
  snapshot jsonb not null,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  unique (client_id, period, version)
);

create table if not exists public.report_items (
  report_id uuid not null references public.reports(id),
  submission_id uuid references public.submissions(id),
  completed_work_id uuid references public.completed_work(id),
  check ((submission_id is null) <> (completed_work_id is null)),
  unique (report_id, submission_id),
  unique (report_id, completed_work_id)
);

create table if not exists public.attachments (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid references public.submissions(id),
  completed_work_id uuid references public.completed_work(id),
  storage_path text not null,
  file_name text not null,
  size_bytes bigint not null,
  content_type text not null,
  uploaded_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);

create table if not exists public.company_settings (
  id boolean primary key default true check (id),
  name text not null,
  email text,
  phone text,
  address text,
  website text,
  logo_path text,
  report_title text,
  report_footer text,
  signature text,
  default_report_notes text,
  timezone text not null default 'Asia/Dhaka',
  date_format text not null default 'MMM d, yyyy'
);

-- 3. Non-destructive query & foreign-key indexes -----------------------------
create index if not exists idx_projects_client_id on public.projects (client_id);
create index if not exists idx_tasks_project_id on public.tasks (project_id);
create index if not exists idx_tasks_status on public.tasks (status);
create index if not exists idx_task_assignments_developer_id on public.task_assignments (developer_id);
create index if not exists idx_submissions_task_id on public.submissions (task_id);
create index if not exists idx_submissions_developer_work_date on public.submissions (developer_id, work_date);
create index if not exists idx_submissions_status on public.submissions (status);
create index if not exists idx_completed_work_client_id on public.completed_work (client_id);
create index if not exists idx_completed_work_project_id on public.completed_work (project_id);
create index if not exists idx_completed_work_developer_work_date on public.completed_work (developer_id, work_date);
create index if not exists idx_completed_work_status on public.completed_work (status);
create index if not exists idx_time_entries_task_id on public.time_entries (task_id);
create index if not exists idx_time_entries_developer_started_at on public.time_entries (developer_id, started_at);
create index if not exists idx_notifications_user_read_at on public.notifications (user_id, read_at);
create index if not exists idx_notifications_user_created_at on public.notifications (user_id, created_at desc);
create index if not exists idx_activity_logs_created_at on public.activity_logs (created_at desc);
create index if not exists idx_attachments_submission_id on public.attachments (submission_id);
create index if not exists idx_attachments_completed_work_id on public.attachments (completed_work_id);
create index if not exists idx_attachments_uploaded_by on public.attachments (uploaded_by);

-- 4. Functions & triggers (hardened search_path + EXECUTE controls) ----------
create or replace function public.create_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, coalesce(new.email, ''), coalesce(new.raw_user_meta_data->>'full_name', ''))
  on conflict (id) do nothing;
  return new;
end
$$;

revoke all on function public.create_profile() from public, anon, authenticated;

do $$
begin
  if not exists (
    select 1
    from pg_trigger
    where tgname = 'on_auth_user_created'
      and tgrelid = 'auth.users'::regclass
      and not tgisinternal
  ) then
    create trigger on_auth_user_created
      after insert on auth.users
      for each row execute procedure public.create_profile();
  end if;
end $$;

create or replace function public.protect_profile_sensitive_fields()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if new.id is distinct from old.id
      or new.email is distinct from old.email
      or new.created_at is distinct from old.created_at then
      raise exception 'Protected profile identity fields cannot be modified';
    end if;
    if new.role is distinct from old.role then
      raise exception 'Profile role cannot be modified via client API';
    end if;
    if old.role = 'ADMIN' and new.status is distinct from old.status then
      raise exception 'Admin account status cannot be modified via client API';
    end if;
  end if;
  return new;
end
$$;

revoke all on function public.protect_profile_sensitive_fields() from public, anon, authenticated;

drop trigger if exists protect_profile_sensitive_fields on public.profiles;
create trigger protect_profile_sensitive_fields
  before update on public.profiles
  for each row execute procedure public.protect_profile_sensitive_fields();

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and role = 'ADMIN'
      and status = 'ACTIVE'
  );
$$;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated, service_role;

create or replace function public.is_active()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and status = 'ACTIVE'
  );
$$;

revoke all on function public.is_active() from public, anon;
grant execute on function public.is_active() to authenticated, service_role;

create or replace function public.is_assigned(task uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.task_assignments
    where task_id = task
      and developer_id = auth.uid()
  );
$$;

revoke all on function public.is_assigned(uuid) from public, anon;
grant execute on function public.is_assigned(uuid) to authenticated, service_role;

create or replace function public.check_completed_work_project()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (
    select 1
    from public.projects
    where id = new.project_id
      and client_id = new.client_id
  ) then
    raise exception 'Project does not belong to client';
  end if;
  return new;
end
$$;

revoke all on function public.check_completed_work_project() from public, anon, authenticated;

drop trigger if exists completed_work_project_check on public.completed_work;
create trigger completed_work_project_check
  before insert or update on public.completed_work
  for each row execute procedure public.check_completed_work_project();

create or replace function public.set_time_duration()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.source = 'MANUAL' then
    new.duration_minutes := round(extract(epoch from (new.ended_at - new.started_at)) / 60);
  end if;
  return new;
end
$$;

revoke all on function public.set_time_duration() from public, anon, authenticated;

drop trigger if exists time_duration on public.time_entries;
create trigger time_duration
  before insert or update on public.time_entries
  for each row execute procedure public.set_time_duration();

create or replace function public.timer_action(p_action text, p_task_id uuid default null, p_notes text default '')
returns jsonb
language plpgsql
security definer
set search_path = public
as $timer$
declare
  v_timer public.active_timers%rowtype;
  v_seconds integer;
  v_now timestamptz := now();
begin
  if not public.is_active() or public.is_admin() then
    raise exception 'Access denied';
  end if;
  if p_action = 'START' then
    if p_task_id is null or not public.is_assigned(p_task_id) then
      raise exception 'Assigned task required';
    end if;
    insert into public.active_timers (developer_id, task_id, state, started_at, segment_started_at)
    values (auth.uid(), p_task_id, 'RUNNING', v_now, v_now);
  else
    select * into v_timer from public.active_timers where developer_id = auth.uid() for update;
    if not found then
      raise exception 'No active timer';
    end if;
    if p_action = 'PAUSE' and v_timer.state = 'RUNNING' then
      update public.active_timers
      set state = 'PAUSED',
          segment_started_at = null,
          accumulated_seconds = accumulated_seconds + floor(extract(epoch from (v_now - v_timer.segment_started_at)))::integer,
          updated_at = v_now
      where developer_id = auth.uid();
    elsif p_action = 'RESUME' and v_timer.state = 'PAUSED' then
      update public.active_timers
      set state = 'RUNNING',
          segment_started_at = v_now,
          updated_at = v_now
      where developer_id = auth.uid();
    elsif p_action = 'STOP' and v_timer.state in ('RUNNING', 'PAUSED') then
      update public.active_timers
      set state = 'STOPPED',
          segment_started_at = null,
          accumulated_seconds = accumulated_seconds + case
            when v_timer.state = 'RUNNING' then floor(extract(epoch from (v_now - v_timer.segment_started_at)))::integer
            else 0
          end,
          updated_at = v_now
      where developer_id = auth.uid();
    elsif p_action = 'SAVE' and v_timer.state = 'STOPPED' then
      v_seconds := v_timer.accumulated_seconds;
      if v_seconds < 30 or v_seconds > 86400 then
        raise exception 'Timer duration must be between 30 seconds and 24 hours';
      end if;
      insert into public.time_entries (task_id, developer_id, work_date, started_at, ended_at, duration_minutes, notes, source)
      values (
        v_timer.task_id,
        auth.uid(),
        (v_timer.started_at at time zone 'Asia/Dhaka')::date,
        v_timer.started_at,
        v_timer.updated_at,
        greatest(1, round(v_seconds / 60.0))::integer,
        coalesce(p_notes, ''),
        'TIMER'
      );
      delete from public.active_timers where developer_id = auth.uid();
      return jsonb_build_object('saved', true);
    else
      raise exception 'Invalid timer transition';
    end if;
  end if;
  select * into v_timer from public.active_timers where developer_id = auth.uid();
  return to_jsonb(v_timer);
end
$timer$;

revoke all on function public.timer_action(text, uuid, text) from public, anon;
grant execute on function public.timer_action(text, uuid, text) to authenticated, service_role;

create or replace function public.generate_monthly_report(p_client_id uuid, p_period text, p_notes text default '')
returns uuid
language plpgsql
security definer
set search_path = public
as $report$
declare
  v_client public.clients%rowtype;
  v_start date;
  v_version integer;
  v_items jsonb;
  v_report_id uuid;
begin
  if not public.is_admin() then
    raise exception 'Access denied';
  end if;
  if p_period !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception 'Invalid reporting period';
  end if;
  select * into v_client from public.clients where id = p_client_id;
  if not found then
    raise exception 'Client not found';
  end if;
  v_start := (p_period || '-01')::date;
  perform pg_advisory_xact_lock(hashtext(p_client_id::text || p_period));
  select coalesce(max(version), 0) + 1 into v_version from public.reports where client_id = p_client_id and period = p_period;
  select coalesce(jsonb_agg(item order by item->>'work_date', item->>'id'), '[]'::jsonb)
  into v_items
  from (
    select jsonb_build_object(
      'id', s.id,
      'source', 'submission',
      'title', s.title,
      'description', s.description,
      'developer', d.full_name,
      'work_date', s.work_date,
      'hours', s.hours,
      'project', p.name
    ) as item
    from public.submissions s
    join public.tasks t on t.id = s.task_id
    join public.projects p on p.id = t.project_id
    join public.profiles d on d.id = s.developer_id
    where p.client_id = p_client_id
      and s.status = 'APPROVED'
      and s.work_date >= v_start
      and s.work_date < (v_start + interval '1 month')
    union all
    select jsonb_build_object(
      'id', w.id,
      'source', 'completed_work',
      'title', w.title,
      'description', w.description,
      'developer', d.full_name,
      'work_date', w.work_date,
      'hours', w.hours,
      'project', p.name
    ) as item
    from public.completed_work w
    join public.projects p on p.id = w.project_id
    join public.profiles d on d.id = w.developer_id
    where w.client_id = p_client_id
      and p.client_id = p_client_id
      and w.status = 'APPROVED'
      and w.work_date >= v_start
      and w.work_date < (v_start + interval '1 month')
  ) eligible;
  insert into public.reports (client_id, period, version, snapshot, created_by)
  values (
    p_client_id,
    p_period,
    v_version,
    jsonb_build_object(
      'client', jsonb_build_object('name', v_client.name, 'company_name', v_client.company_name, 'email', v_client.email),
      'period', p_period,
      'version', v_version,
      'items', v_items,
      'notes', coalesce(p_notes, ''),
      'generated_at', now()
    ),
    auth.uid()
  )
  returning id into v_report_id;
  return v_report_id;
end
$report$;

revoke all on function public.generate_monthly_report(uuid, text, text) from public, anon;
grant execute on function public.generate_monthly_report(uuid, text, text) to authenticated, service_role;

create or replace function public.create_task(p_payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $create_task$
declare
  v_id uuid;
  v_developer uuid;
  v_assignees jsonb;
begin
  if not public.is_admin() then
    raise exception 'Access denied';
  end if;
  v_assignees := coalesce(p_payload->'assigned_developer_ids', '[]'::jsonb);
  if jsonb_typeof(v_assignees) <> 'array' then
    raise exception 'Invalid assignees';
  end if;
  insert into public.tasks (title, description, project_id, priority, status, deadline, estimated_hours, requirements, created_by)
  values (
    p_payload->>'title',
    p_payload->>'description',
    (p_payload->>'project_id')::uuid,
    p_payload->>'priority',
    case when jsonb_array_length(v_assignees) > 0 then 'ASSIGNED' else 'BACKLOG' end,
    nullif(p_payload->>'deadline', '')::date,
    (p_payload->>'estimated_hours')::numeric,
    p_payload->>'requirements',
    auth.uid()
  )
  returning id into v_id;
  for v_developer in select value::uuid from jsonb_array_elements_text(v_assignees)
  loop
    if not exists (
      select 1
      from public.profiles
      where id = v_developer
        and role = 'DEVELOPER'
        and status = 'ACTIVE'
    ) then
      raise exception 'Invalid developer assignment';
    end if;
    insert into public.task_assignments (task_id, developer_id) values (v_id, v_developer);
  end loop;
  insert into public.activity_logs (actor_id, action, entity_type, entity_id)
  values (auth.uid(), 'CREATED', 'tasks', v_id::text);
  return v_id;
end
$create_task$;

revoke all on function public.create_task(jsonb) from public, anon;
grant execute on function public.create_task(jsonb) to authenticated, service_role;

create or replace function public.on_work_submitted()
returns trigger
language plpgsql
security definer
set search_path = public
as $notify$
begin
  insert into public.notifications (user_id, title, message, type)
  select id, 'Work submitted', new.title || ' is ready for review', 'WORK_SUBMITTED'
  from public.profiles
  where role = 'ADMIN'
    and status = 'ACTIVE';
  insert into public.activity_logs (actor_id, action, entity_type, entity_id)
  values (new.developer_id, 'SUBMITTED', tg_table_name, new.id::text);
  return new;
end
$notify$;

revoke all on function public.on_work_submitted() from public, anon, authenticated;

drop trigger if exists submission_created on public.submissions;
create trigger submission_created
  after insert on public.submissions
  for each row execute procedure public.on_work_submitted();

drop trigger if exists completed_work_created on public.completed_work;
create trigger completed_work_created
  after insert on public.completed_work
  for each row execute procedure public.on_work_submitted();

create or replace function public.on_work_reviewed()
returns trigger
language plpgsql
security definer
set search_path = public
as $review$
begin
  if new.status is distinct from old.status then
    insert into public.notifications (user_id, title, message, type)
    values (new.developer_id, 'Work ' || lower(replace(new.status, '_', ' ')), new.title || ' review was updated', 'WORK_REVIEWED');
    insert into public.activity_logs (actor_id, action, entity_type, entity_id)
    values (auth.uid(), new.status, tg_table_name, new.id::text);
  end if;
  return new;
end
$review$;

revoke all on function public.on_work_reviewed() from public, anon, authenticated;

drop trigger if exists submission_reviewed on public.submissions;
create trigger submission_reviewed
  after update on public.submissions
  for each row execute procedure public.on_work_reviewed();

drop trigger if exists completed_work_reviewed on public.completed_work;
create trigger completed_work_reviewed
  after update on public.completed_work
  for each row execute procedure public.on_work_reviewed();

create or replace function public.on_task_assigned()
returns trigger
language plpgsql
security definer
set search_path = public
as $assigned$
declare
  v_title text;
begin
  select title into v_title from public.tasks where id = new.task_id;
  insert into public.notifications (user_id, title, message, type)
  values (new.developer_id, 'Task assigned', coalesce(v_title, 'A task') || ' was assigned to you', 'TASK_ASSIGNED');
  insert into public.activity_logs (actor_id, action, entity_type, entity_id)
  values (auth.uid(), 'ASSIGNED', 'tasks', new.task_id::text);
  return new;
end
$assigned$;

revoke all on function public.on_task_assigned() from public, anon, authenticated;

drop trigger if exists task_assigned on public.task_assignments;
create trigger task_assigned
  after insert on public.task_assignments
  for each row execute procedure public.on_task_assigned();

-- 5. Enable RLS & standardize all Row Level Security policies ---------------
alter table public.profiles enable row level security;
alter table public.clients enable row level security;
alter table public.projects enable row level security;
alter table public.tasks enable row level security;
alter table public.task_assignments enable row level security;
alter table public.submissions enable row level security;
alter table public.completed_work enable row level security;
alter table public.time_entries enable row level security;
alter table public.active_timers enable row level security;
alter table public.notifications enable row level security;
alter table public.activity_logs enable row level security;
alter table public.reports enable row level security;
alter table public.report_items enable row level security;
alter table public.attachments enable row level security;
alter table public.company_settings enable row level security;

-- profiles
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles
  for select to authenticated
  using (public.is_admin() or id = auth.uid());

drop policy if exists profiles_admin_write on public.profiles;
create policy profiles_admin_write on public.profiles
  for update to authenticated
  using (public.is_admin())
  with check (
    public.is_admin()
    and (
      role = 'DEVELOPER'
      or (id = auth.uid() and status = 'ACTIVE')
    )
  );

-- clients
drop policy if exists clients_admin on public.clients;
create policy clients_admin on public.clients
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists clients_dev_read on public.clients;
create policy clients_dev_read on public.clients
  for select to authenticated
  using (
    public.is_active()
    and exists (
      select 1
      from public.projects p
      join public.tasks t on t.project_id = p.id
      where p.client_id = clients.id
        and public.is_assigned(t.id)
    )
  );

-- projects
drop policy if exists projects_admin on public.projects;
create policy projects_admin on public.projects
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists projects_dev_read on public.projects;
create policy projects_dev_read on public.projects
  for select to authenticated
  using (
    public.is_active()
    and exists (
      select 1
      from public.tasks t
      where t.project_id = projects.id
        and public.is_assigned(t.id)
    )
  );

-- tasks
drop policy if exists tasks_admin on public.tasks;
create policy tasks_admin on public.tasks
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists tasks_dev_read on public.tasks;
create policy tasks_dev_read on public.tasks
  for select to authenticated
  using (public.is_active() and public.is_assigned(id));

-- task_assignments
drop policy if exists assignments_admin on public.task_assignments;
create policy assignments_admin on public.task_assignments
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists assignments_dev_read on public.task_assignments;
create policy assignments_dev_read on public.task_assignments
  for select to authenticated
  using (public.is_active() and developer_id = auth.uid());

-- submissions
drop policy if exists submissions_admin on public.submissions;
create policy submissions_admin on public.submissions
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists submissions_dev_read on public.submissions;
create policy submissions_dev_read on public.submissions
  for select to authenticated
  using (public.is_active() and developer_id = auth.uid());

drop policy if exists submissions_dev_insert on public.submissions;
create policy submissions_dev_insert on public.submissions
  for insert to authenticated
  with check (
    public.is_active()
    and not public.is_admin()
    and developer_id = auth.uid()
    and public.is_assigned(task_id)
    and status = 'PENDING_VERIFICATION'
    and reviewed_by is null
    and reviewed_at is null
    and review_feedback is null
  );

-- completed_work
drop policy if exists completed_admin on public.completed_work;
create policy completed_admin on public.completed_work
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists completed_dev_read on public.completed_work;
create policy completed_dev_read on public.completed_work
  for select to authenticated
  using (public.is_active() and developer_id = auth.uid());

drop policy if exists completed_dev_insert on public.completed_work;
create policy completed_dev_insert on public.completed_work
  for insert to authenticated
  with check (
    public.is_active()
    and not public.is_admin()
    and developer_id = auth.uid()
    and status = 'PENDING_VERIFICATION'
    and reviewed_by is null
    and reviewed_at is null
    and review_feedback is null
  );

-- time_entries
drop policy if exists time_admin on public.time_entries;
create policy time_admin on public.time_entries
  for select to authenticated
  using (public.is_admin());

drop policy if exists time_dev_read on public.time_entries;
create policy time_dev_read on public.time_entries
  for select to authenticated
  using (public.is_active() and developer_id = auth.uid());

drop policy if exists time_dev_insert on public.time_entries;
create policy time_dev_insert on public.time_entries
  for insert to authenticated
  with check (
    public.is_active()
    and not public.is_admin()
    and developer_id = auth.uid()
    and public.is_assigned(task_id)
    and source = 'MANUAL'
  );

-- active_timers
drop policy if exists active_timer_read on public.active_timers;
create policy active_timer_read on public.active_timers
  for select to authenticated
  using (public.is_active() and developer_id = auth.uid());

-- notifications
drop policy if exists notifications_read on public.notifications;
create policy notifications_read on public.notifications
  for select to authenticated
  using (public.is_active() and user_id = auth.uid());

drop policy if exists notifications_update on public.notifications;
create policy notifications_update on public.notifications
  for update to authenticated
  using (public.is_active() and user_id = auth.uid())
  with check (public.is_active() and user_id = auth.uid());

-- activity_logs
drop policy if exists logs_admin on public.activity_logs;
create policy logs_admin on public.activity_logs
  for select to authenticated
  using (public.is_admin());

-- reports & report_items (created solely via generate_monthly_report RPC)
drop policy if exists reports_admin_read on public.reports;
create policy reports_admin_read on public.reports
  for select to authenticated
  using (public.is_admin());

drop policy if exists reports_admin_insert on public.reports;

drop policy if exists report_items_admin_read on public.report_items;
create policy report_items_admin_read on public.report_items
  for select to authenticated
  using (public.is_admin());

drop policy if exists report_items_admin_insert on public.report_items;

-- attachments (IDOR-hardened insert policy ready for upload feature)
drop policy if exists attachments_admin on public.attachments;
create policy attachments_admin on public.attachments
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists attachments_dev_read on public.attachments;
create policy attachments_dev_read on public.attachments
  for select to authenticated
  using (public.is_active() and uploaded_by = auth.uid());

drop policy if exists attachments_dev_insert on public.attachments;
create policy attachments_dev_insert on public.attachments
  for insert to authenticated
  with check (
    public.is_active()
    and not public.is_admin()
    and uploaded_by = auth.uid()
    and ((submission_id is null) <> (completed_work_id is null))
    and storage_path like (auth.uid()::text || '/%')
    and (
      (submission_id is not null and exists (
        select 1 from public.submissions s
        where s.id = submission_id and s.developer_id = auth.uid()
      ))
      or (completed_work_id is not null and exists (
        select 1 from public.completed_work w
        where w.id = completed_work_id and w.developer_id = auth.uid()
      ))
    )
  );

-- company_settings
drop policy if exists company_admin on public.company_settings;
create policy company_admin on public.company_settings
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists company_dev_read on public.company_settings;
create policy company_dev_read on public.company_settings
  for select to authenticated
  using (public.is_active());

-- 6. Centralized least-privilege GRANT / REVOKE matrix ----------------------
revoke create on schema public from public, anon, authenticated;
grant usage on schema public to authenticated, service_role;

-- Clear any legacy or accidental grants on all 15 DevFlow tables first.
revoke select, insert, update, delete, truncate, references, trigger on table
  public.profiles,
  public.clients,
  public.projects,
  public.tasks,
  public.task_assignments,
  public.submissions,
  public.completed_work,
  public.time_entries,
  public.active_timers,
  public.notifications,
  public.activity_logs,
  public.reports,
  public.report_items,
  public.attachments,
  public.company_settings
from public, anon, authenticated;

-- Authenticated role privileges (enforced before RLS):
-- profiles: read + safe column-level UPDATE only (role, email, id, created_at cannot be written).
grant select on table public.profiles to authenticated;
grant update (full_name, phone, job_title, skills, avatar_path, joined_on, status) on table public.profiles to authenticated;

-- clients & projects: Admin create/edit/archive; Developer read assigned via RLS.
grant select, insert, update on table public.clients, public.projects to authenticated;

-- tasks: SELECT and UPDATE only (INSERT stays revoked; creation uses create_task RPC).
grant select, update on table public.tasks to authenticated;

-- task_assignments: read-only from app (written inside create_task RPC).
grant select on table public.task_assignments to authenticated;

-- submissions & completed_work: Developer INSERT + Admin review UPDATE.
grant select, insert, update on table public.submissions, public.completed_work to authenticated;

-- time_entries: Developer manual INSERT + read (immutable).
grant select, insert on table public.time_entries to authenticated;

-- active_timers: read-only (state transitions use timer_action RPC).
grant select on table public.active_timers to authenticated;

-- notifications: read + column-level UPDATE(read_at) only.
grant select on table public.notifications to authenticated;
grant update (read_at) on table public.notifications to authenticated;

-- activity_logs, reports, report_items, attachments, company_settings: read-only for authenticated.
grant select on table
  public.activity_logs,
  public.reports,
  public.report_items,
  public.attachments,
  public.company_settings
to authenticated;

-- service_role privileges (only what server CLI / read diagnostics require; no GRANT ALL):
grant select, update on table public.profiles to service_role;
grant select on table
  public.clients,
  public.projects,
  public.tasks,
  public.task_assignments,
  public.submissions,
  public.completed_work,
  public.time_entries,
  public.active_timers,
  public.notifications,
  public.activity_logs,
  public.reports,
  public.report_items,
  public.attachments,
  public.company_settings
to service_role;

-- 7. Private Storage buckets & path-scoped RLS policies ----------------------
do $$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'storage.buckets not visible; create private buckets work-attachments and workspace-assets in Supabase Dashboard.';
    return;
  end if;

  insert into storage.buckets (id, name, "public", file_size_limit, allowed_mime_types)
  values (
    'work-attachments',
    'work-attachments',
    false,
    10485760,
    array['image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'text/plain', 'application/zip']
  )
  on conflict (id) do update
  set "public" = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

  insert into storage.buckets (id, name, "public", file_size_limit, allowed_mime_types)
  values (
    'workspace-assets',
    'workspace-assets',
    false,
    2097152,
    array['image/png', 'image/jpeg', 'image/webp']
  )
  on conflict (id) do update
  set "public" = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
exception
  when insufficient_privilege then
    raise notice 'Insufficient privilege on storage.buckets; create private buckets work-attachments and workspace-assets in Dashboard -> Storage.';
end $$;

do $$
begin
  if to_regclass('storage.objects') is null or to_regprocedure('storage.foldername(text)') is null then
    raise notice 'storage.objects or storage.foldername not visible; skip automatic storage policy creation.';
    return;
  end if;

  drop policy if exists work_attachments_select on storage.objects;
  create policy work_attachments_select on storage.objects
    for select to authenticated
    using (
      bucket_id = 'work-attachments'
      and (
        public.is_admin()
        or (public.is_active() and (storage.foldername(name))[1] = auth.uid()::text)
      )
    );

  drop policy if exists work_attachments_insert on storage.objects;
  create policy work_attachments_insert on storage.objects
    for insert to authenticated
    with check (
      bucket_id = 'work-attachments'
      and public.is_active()
      and not public.is_admin()
      and (storage.foldername(name))[1] = auth.uid()::text
    );

  drop policy if exists work_attachments_delete on storage.objects;
  create policy work_attachments_delete on storage.objects
    for delete to authenticated
    using (
      bucket_id = 'work-attachments'
      and (
        public.is_admin()
        or (public.is_active() and (storage.foldername(name))[1] = auth.uid()::text)
      )
    );

  drop policy if exists workspace_assets_select on storage.objects;
  create policy workspace_assets_select on storage.objects
    for select to authenticated
    using (
      bucket_id = 'workspace-assets'
      and public.is_active()
      and (storage.foldername(name))[1] in ('branding', 'avatars')
    );

  drop policy if exists workspace_assets_admin_manage on storage.objects;
  create policy workspace_assets_admin_manage on storage.objects
    for all to authenticated
    using (
      bucket_id = 'workspace-assets'
      and public.is_admin()
      and (storage.foldername(name))[1] = 'branding'
    )
    with check (
      bucket_id = 'workspace-assets'
      and public.is_admin()
      and (storage.foldername(name))[1] = 'branding'
    );

  drop policy if exists workspace_assets_avatar_insert on storage.objects;
  create policy workspace_assets_avatar_insert on storage.objects
    for insert to authenticated
    with check (
      bucket_id = 'workspace-assets'
      and public.is_active()
      and (storage.foldername(name))[1] = 'avatars'
      and (storage.foldername(name))[2] = auth.uid()::text
    );

  drop policy if exists workspace_assets_avatar_delete on storage.objects;
  create policy workspace_assets_avatar_delete on storage.objects
    for delete to authenticated
    using (
      bucket_id = 'workspace-assets'
      and public.is_active()
      and (storage.foldername(name))[1] = 'avatars'
      and (storage.foldername(name))[2] = auth.uid()::text
    );
exception
  when insufficient_privilege then
    raise notice 'Insufficient privilege to alter storage.objects policies from this SQL role; configure the work-attachments and workspace-assets policies in Dashboard -> Storage -> Policies.';
end $$;
