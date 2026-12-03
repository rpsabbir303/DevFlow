-- ============================================================================
-- Migration: 20261203060000_complete_backend_integration
-- Purpose:
--   Completes backend integration features on top of
--   20261203051500_database_foundation_standardization.sql:
--     1. Developer self-profile editing & Admin developer profile editing
--        with explicit column-level UPDATE grants on public.profiles and
--        strict protection of role/email/id/created_at/status/joined_on
--     2. Admin company settings editing (company_settings INSERT/UPDATE grants)
--     3. Attachment evidence INSERT/DELETE grants & pending-only ownership RLS
--     4. Task start_date support, reassignment RPC, developer IN_PROGRESS RPC,
--        and automatic task status transitions on submission/review
--     5. Timer DISCARD action, paused_seconds audit tracking, last-active
--        session boundaries (RUNNING->STOPPED uses STOP time; PAUSED->STOPPED
--        preserves PAUSE time), atomic START conflict handling, and dynamic
--        company timezone on SAVE
--     6. Monthly report item linkage (report_items) + audit activity logging
--     7. Comprehensive non-recursive activity_logs triggers across core tables
-- ============================================================================

-- 1. Schema, foreign keys & indexes ------------------------------------------
alter table public.time_entries
  add column if not exists paused_seconds integer not null default 0 check (paused_seconds >= 0);

do $$
begin
  if not exists (
    select 1
    from pg_index i
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
    where i.indrelid = 'public.active_timers'::regclass
      and i.indisunique
      and i.indnkeyatts = 1
      and a.attname = 'developer_id'
  ) then
    alter table public.active_timers
      add constraint active_timers_developer_id_unique unique (developer_id);
  end if;
end $$;

create index if not exists idx_tasks_created_by on public.tasks (created_by);
create index if not exists idx_reports_client_period on public.reports (client_id, period);
create index if not exists idx_report_items_report_id on public.report_items (report_id);
create index if not exists idx_report_items_submission_id on public.report_items (submission_id);
create index if not exists idx_report_items_completed_work_id on public.report_items (completed_work_id);

-- 2. Functions & triggers (all set search_path = public) ---------------------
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
    if not public.is_admin() then
      if new.status is distinct from old.status or new.joined_on is distinct from old.joined_on then
        raise exception 'Protected employment fields can only be updated by an Admin';
      end if;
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
  insert into public.tasks (title, description, project_id, priority, status, start_date, deadline, estimated_hours, requirements, created_by)
  values (
    p_payload->>'title',
    p_payload->>'description',
    (p_payload->>'project_id')::uuid,
    p_payload->>'priority',
    case when jsonb_array_length(v_assignees) > 0 then 'ASSIGNED' else 'BACKLOG' end,
    nullif(p_payload->>'start_date', '')::date,
    nullif(p_payload->>'deadline', '')::date,
    nullif(p_payload->>'estimated_hours', '')::numeric,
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

create or replace function public.update_task_assignments(p_task_id uuid, p_developer_ids uuid[] default '{}'::uuid[])
returns void
language plpgsql
security definer
set search_path = public
as $reassign$
declare
  v_task_status text;
  v_unique_ids uuid[];
  v_developer uuid;
begin
  if not public.is_admin() then
    raise exception 'Access denied';
  end if;
  select status into v_task_status from public.tasks where id = p_task_id;
  if not found then
    raise exception 'Task not found';
  end if;

  select coalesce(array_agg(distinct dev_id), array[]::uuid[])
  into v_unique_ids
  from unnest(coalesce(p_developer_ids, array[]::uuid[])) as dev_id
  where dev_id is not null;

  foreach v_developer in array v_unique_ids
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
  end loop;

  delete from public.task_assignments
  where task_id = p_task_id
    and not (developer_id = any(v_unique_ids));

  insert into public.task_assignments (task_id, developer_id)
  select p_task_id, dev_id
  from unnest(v_unique_ids) as dev_id
  on conflict (task_id, developer_id) do nothing;

  if v_task_status = 'BACKLOG' and cardinality(v_unique_ids) > 0 then
    update public.tasks set status = 'ASSIGNED' where id = p_task_id;
  elsif v_task_status = 'ASSIGNED' and cardinality(v_unique_ids) = 0 then
    update public.tasks set status = 'BACKLOG' where id = p_task_id;
  end if;

  insert into public.activity_logs (actor_id, action, entity_type, entity_id, details)
  values (auth.uid(), 'REASSIGNED', 'tasks', p_task_id::text, jsonb_build_object('developer_count', cardinality(v_unique_ids)));
end
$reassign$;

revoke all on function public.update_task_assignments(uuid, uuid[]) from public, anon;
grant execute on function public.update_task_assignments(uuid, uuid[]) to authenticated, service_role;

create or replace function public.developer_update_task_status(p_task_id uuid, p_status text)
returns text
language plpgsql
security definer
set search_path = public
as $dev_status$
declare
  v_current text;
begin
  if not public.is_active() or public.is_admin() then
    raise exception 'Access denied';
  end if;
  if not public.is_assigned(p_task_id) then
    raise exception 'Task is not assigned to you';
  end if;
  if p_status <> 'IN_PROGRESS' then
    raise exception 'Developers can only transition assigned tasks to IN_PROGRESS';
  end if;
  select status into v_current from public.tasks where id = p_task_id;
  if not found then
    raise exception 'Task not found';
  end if;
  if v_current not in ('ASSIGNED', 'REVISION_REQUIRED', 'IN_PROGRESS') then
    raise exception 'Task cannot be started from status %', v_current;
  end if;
  if v_current <> p_status then
    update public.tasks set status = p_status where id = p_task_id;
  end if;
  return p_status;
end
$dev_status$;

revoke all on function public.developer_update_task_status(uuid, text) from public, anon;
grant execute on function public.developer_update_task_status(uuid, text) to authenticated, service_role;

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

  if tg_table_name = 'submissions' then
    update public.tasks
    set status = 'SUBMITTED_FOR_REVIEW'
    where id = new.task_id
      and status in ('BACKLOG', 'ASSIGNED', 'IN_PROGRESS', 'REVISION_REQUIRED');
  end if;

  return new;
end
$notify$;

revoke all on function public.on_work_submitted() from public, anon, authenticated;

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

    if tg_table_name = 'submissions' then
      if new.status = 'APPROVED' then
        update public.tasks set status = 'APPROVED' where id = new.task_id and status <> 'CANCELLED';
      elsif new.status = 'REVISION_REQUIRED' then
        update public.tasks set status = 'REVISION_REQUIRED' where id = new.task_id and status <> 'CANCELLED';
      elsif new.status = 'REJECTED' then
        update public.tasks set status = 'IN_PROGRESS' where id = new.task_id and status = 'SUBMITTED_FOR_REVIEW';
      end if;
    end if;
  end if;
  return new;
end
$review$;

revoke all on function public.on_work_reviewed() from public, anon, authenticated;

create or replace function public.timer_action(p_action text, p_task_id uuid default null, p_notes text default '')
returns jsonb
language plpgsql
security definer
set search_path = public
as $timer$
declare
  v_timer public.active_timers%rowtype;
  v_seconds integer;
  v_ended_at timestamptz;
  v_paused_seconds integer;
  v_now timestamptz := now();
  v_tz text;
begin
  if not public.is_active() or public.is_admin() then
    raise exception 'Access denied';
  end if;
  if p_action is null or p_action not in ('START', 'PAUSE', 'RESUME', 'STOP', 'DISCARD', 'SAVE') then
    raise exception 'Invalid timer transition';
  end if;
  if p_action = 'START' then
    if p_task_id is null or not public.is_assigned(p_task_id) then
      raise exception 'Assigned task required';
    end if;
    if exists (select 1 from public.tasks where id = p_task_id and status = 'CANCELLED') then
      raise exception 'Cannot start timer on a cancelled task';
    end if;
    insert into public.active_timers (developer_id, task_id, state, started_at, segment_started_at, updated_at)
    values (auth.uid(), p_task_id, 'RUNNING', v_now, v_now, v_now)
    on conflict (developer_id) do nothing;
    if not found then
      raise exception 'An active timer already exists' using errcode = '23505';
    end if;
  else
    select * into v_timer from public.active_timers where developer_id = auth.uid() for update;
    if not found then
      raise exception 'No active timer';
    end if;
    if p_action = 'PAUSE' and v_timer.state = 'RUNNING' then
      update public.active_timers
      set state = 'PAUSED',
          segment_started_at = null,
          accumulated_seconds = accumulated_seconds + greatest(0, floor(extract(epoch from (v_now - coalesce(v_timer.segment_started_at, v_now))))::integer),
          updated_at = v_now
      where developer_id = auth.uid();
    elsif p_action = 'RESUME' and v_timer.state = 'PAUSED' then
      if not public.is_assigned(v_timer.task_id) then
        raise exception 'Task is no longer assigned to you';
      end if;
      update public.active_timers
      set state = 'RUNNING',
          segment_started_at = v_now,
          updated_at = v_now
      where developer_id = auth.uid();
    elsif p_action = 'STOP' and v_timer.state in ('RUNNING', 'PAUSED') then
      -- RUNNING -> STOPPED records v_now as the final active boundary.
      -- PAUSED -> STOPPED intentionally preserves updated_at (the previous PAUSE
      -- timestamp) so ended_at reflects the last active session boundary rather
      -- than a later STOP click after idle time.
      update public.active_timers
      set state = 'STOPPED',
          segment_started_at = null,
          accumulated_seconds = accumulated_seconds + case
            when v_timer.state = 'RUNNING' then greatest(0, floor(extract(epoch from (v_now - coalesce(v_timer.segment_started_at, v_now))))::integer)
            else 0
          end,
          updated_at = case
            when v_timer.state = 'RUNNING' then v_now
            else v_timer.updated_at
          end
      where developer_id = auth.uid();
    elsif p_action = 'DISCARD' and v_timer.state in ('RUNNING', 'PAUSED', 'STOPPED') then
      delete from public.active_timers where developer_id = auth.uid();
      return jsonb_build_object('discarded', true);
    elsif p_action = 'SAVE' and v_timer.state = 'STOPPED' then
      v_seconds := v_timer.accumulated_seconds;
      if v_seconds < 30 or v_seconds > 86400 then
        raise exception 'Timer duration must be between 30 seconds and 24 hours';
      end if;
      select coalesce(nullif(timezone, ''), 'Asia/Dhaka')
      into v_tz
      from public.company_settings
      where id = true;
      v_tz := coalesce(v_tz, 'Asia/Dhaka');

      -- started_at is the session START timestamp.
      -- ended_at is the last active session boundary:
      --   * RUNNING -> STOPPED: actual STOP timestamp (v_now at STOP).
      --   * PAUSED  -> STOPPED: previous PAUSE timestamp (not the later STOP click).
      -- duration_minutes reflects active work only (excluding pauses);
      -- paused_seconds captures paused intervals strictly inside [started_at, ended_at].
      v_ended_at := greatest(v_timer.updated_at, v_timer.started_at + make_interval(secs => v_seconds));
      v_paused_seconds := greatest(0, floor(extract(epoch from (v_ended_at - v_timer.started_at)))::integer - v_seconds);

      insert into public.time_entries (task_id, developer_id, work_date, started_at, ended_at, duration_minutes, paused_seconds, notes, source)
      values (
        v_timer.task_id,
        auth.uid(),
        (v_timer.started_at at time zone v_tz)::date,
        v_timer.started_at,
        v_ended_at,
        greatest(1, round(v_seconds / 60.0))::integer,
        v_paused_seconds,
        coalesce(nullif(trim(p_notes), ''), 'Timer work session'),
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
      'developer_id', d.id,
      'work_date', s.work_date,
      'hours', s.hours,
      'project', p.name,
      'project_id', p.id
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
      'developer_id', d.id,
      'work_date', w.work_date,
      'hours', w.hours,
      'project', p.name,
      'project_id', p.id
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

  insert into public.report_items (report_id, submission_id, completed_work_id)
  select
    v_report_id,
    case when item->>'source' = 'submission' then (item->>'id')::uuid else null end,
    case when item->>'source' = 'completed_work' then (item->>'id')::uuid else null end
  from jsonb_array_elements(v_items) as item
  on conflict do nothing;

  insert into public.activity_logs (actor_id, action, entity_type, entity_id, details)
  values (auth.uid(), 'GENERATED', 'reports', v_report_id::text, jsonb_build_object('period', p_period, 'version', v_version));

  return v_report_id;
end
$report$;

revoke all on function public.generate_monthly_report(uuid, text, text) from public, anon;
grant execute on function public.generate_monthly_report(uuid, text, text) to authenticated, service_role;

create or replace function public.log_entity_activity()
returns trigger
language plpgsql
security definer
set search_path = public
as $audit$
declare
  v_action text;
  v_entity_id text;
begin
  if tg_table_name = 'company_settings' then
    v_entity_id := coalesce(new.id::text, 'true');
    if tg_op = 'INSERT' then
      v_action := 'CREATED';
    elsif new is distinct from old then
      v_action := 'UPDATED';
    else
      return new;
    end if;
  else
    v_entity_id := new.id::text;
    if tg_op = 'INSERT' then
      v_action := 'CREATED';
    elsif tg_table_name = 'clients' then
      if new.status = 'ARCHIVED' and old.status is distinct from 'ARCHIVED' then
        v_action := 'ARCHIVED';
      elsif new is distinct from old then
        v_action := 'UPDATED';
      else
        return new;
      end if;
    elsif tg_table_name = 'projects' then
      if new.status is distinct from old.status then
        v_action := new.status;
      elsif new is distinct from old then
        v_action := 'UPDATED';
      else
        return new;
      end if;
    elsif tg_table_name = 'tasks' then
      if new.status is distinct from old.status then
        v_action := new.status;
      elsif new is distinct from old then
        v_action := 'UPDATED';
      else
        return new;
      end if;
    elsif tg_table_name = 'profiles' then
      if new.status is distinct from old.status then
        v_action := case when new.status = 'ACTIVE' then 'ACTIVATED' else 'DEACTIVATED' end;
      elsif new is distinct from old then
        v_action := 'UPDATED';
      else
        return new;
      end if;
    else
      v_action := 'UPDATED';
    end if;
  end if;

  insert into public.activity_logs (actor_id, action, entity_type, entity_id)
  values (auth.uid(), v_action, tg_table_name, v_entity_id);
  return new;
end
$audit$;

revoke all on function public.log_entity_activity() from public, anon, authenticated;

drop trigger if exists clients_audit_log on public.clients;
create trigger clients_audit_log
  after insert or update on public.clients
  for each row execute procedure public.log_entity_activity();

drop trigger if exists projects_audit_log on public.projects;
create trigger projects_audit_log
  after insert or update on public.projects
  for each row execute procedure public.log_entity_activity();

drop trigger if exists tasks_audit_log on public.tasks;
create trigger tasks_audit_log
  after update on public.tasks
  for each row execute procedure public.log_entity_activity();

drop trigger if exists profiles_audit_log on public.profiles;
create trigger profiles_audit_log
  after update on public.profiles
  for each row execute procedure public.log_entity_activity();

drop trigger if exists company_settings_audit_log on public.company_settings;
create trigger company_settings_audit_log
  after insert or update on public.company_settings
  for each row execute procedure public.log_entity_activity();

-- 3. Row Level Security ------------------------------------------------------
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

drop policy if exists profiles_self_update on public.profiles;
create policy profiles_self_update on public.profiles
  for update to authenticated
  using (public.is_active() and id = auth.uid())
  with check (
    public.is_active()
    and id = auth.uid()
    and status = 'ACTIVE'
  );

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
        where s.id = submission_id
          and s.developer_id = auth.uid()
          and s.status = 'PENDING_VERIFICATION'
      ))
      or (completed_work_id is not null and exists (
        select 1 from public.completed_work w
        where w.id = completed_work_id
          and w.developer_id = auth.uid()
          and w.status = 'PENDING_VERIFICATION'
      ))
    )
  );

drop policy if exists attachments_dev_delete on public.attachments;
create policy attachments_dev_delete on public.attachments
  for delete to authenticated
  using (
    public.is_active()
    and not public.is_admin()
    and uploaded_by = auth.uid()
    and (
      (submission_id is not null and exists (
        select 1 from public.submissions s
        where s.id = submission_id
          and s.developer_id = auth.uid()
          and s.status = 'PENDING_VERIFICATION'
      ))
      or (completed_work_id is not null and exists (
        select 1 from public.completed_work w
        where w.id = completed_work_id
          and w.developer_id = auth.uid()
          and w.status = 'PENDING_VERIFICATION'
      ))
    )
  );

do $$
begin
  if to_regclass('storage.objects') is null or to_regprocedure('storage.foldername(text)') is null then
    raise notice 'storage.objects not visible; ensure workspace-assets avatar UPDATE policy exists in Storage Dashboard.';
    return;
  end if;

  drop policy if exists workspace_assets_avatar_update on storage.objects;
  create policy workspace_assets_avatar_update on storage.objects
    for update to authenticated
    using (
      bucket_id = 'workspace-assets'
      and public.is_active()
      and (storage.foldername(name))[1] = 'avatars'
      and (storage.foldername(name))[2] = auth.uid()::text
    )
    with check (
      bucket_id = 'workspace-assets'
      and public.is_active()
      and (storage.foldername(name))[1] = 'avatars'
      and (storage.foldername(name))[2] = auth.uid()::text
    );
exception
  when insufficient_privilege then
    raise notice 'Insufficient privilege on storage.objects; add workspace_assets_avatar_update in Dashboard -> Storage -> Policies if needed.';
end $$;

-- 4. Least-privilege GRANT / REVOKE ------------------------------------------
-- profiles: ensure column-level UPDATE grants match exact permitted columns
-- (never id, email, role, created_at). Trigger protect_profile_sensitive_fields()
-- and RLS additionally restrict status & joined_on to Admins on DEVELOPER rows.
revoke insert, update, delete, truncate, references, trigger on table public.profiles from public, anon, authenticated;
grant select on table public.profiles to authenticated;
grant update (full_name, phone, job_title, skills, avatar_path, joined_on, status) on table public.profiles to authenticated;

-- company_settings: Admin configuration/branding upsert (id = true singleton) + active read.
revoke insert, update, delete, truncate, references, trigger on table public.company_settings from public, anon, authenticated;
grant select on table public.company_settings to authenticated;
grant insert, update on table public.company_settings to authenticated;

-- attachments: Work evidence upload/read/pending-delete (no UPDATE).
revoke insert, update, delete, truncate, references, trigger on table public.attachments from public, anon, authenticated;
grant select on table public.attachments to authenticated;
grant insert, delete on table public.attachments to authenticated;
