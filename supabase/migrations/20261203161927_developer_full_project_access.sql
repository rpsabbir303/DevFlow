-- Migration: 20261203161927_developer_full_project_access
-- ============================================================================
-- DevFlow Full Project-Level Feature Access for DEVELOPER Role
-- ============================================================================
-- Additive, idempotent migration on top of:
--   - 20261203051500_database_foundation_standardization.sql
--   - 20261203060000_complete_backend_integration.sql
--   - 20261203070000_developer_invitations_lifecycle.sql
--   - 20261203080000_project_vault_system.sql
--   - 20261203080100_reconcile_pg17_maintain_and_vault_delete_policy.sql
--
-- What this migration updates:
--   1. Adds public.can_access_task(uuid) and public.can_view_project_profile(uuid)
--      helpers, strictly gated on public.is_active() and public.can_access_project().
--   2. Expands project-scoped SELECT visibility for active Developers across
--      assigned projects ONLY:
--        - public.profiles (project teammates & project activity actors only)
--        - public.project_members (all team members on assigned projects)
--        - public.tasks & public.task_assignments (all tasks in assigned projects)
--        - public.submissions, public.completed_work, public.time_entries,
--          public.attachments, and work-attachments storage objects (assigned projects)
--   3. Enables project-scoped CRUD for active Developers within assigned projects:
--        - Update non-admin project fields (description, type, dates, priority,
--          notes, non-cancelled status) with trigger guard blocking id/code/client_id/CANCELLED.
--        - Create & update tasks and coordinate assignments ONLY among existing
--          project_members (never assigning outside developers to a project, and
--          never approving/cancelling tasks — Admin verification stays protected).
--        - Update task working statuses (BACKLOG/ASSIGNED/IN_PROGRESS/
--          SUBMITTED_FOR_REVIEW/REVISION_REQUIRED) via developer_update_task_status().
--        - Submit work, log manual time, and run live timers on any task inside
--          assigned projects; strengthens completed_work INSERT to enforce
--          can_access_project(project_id) and client_id consistency.
--        - Full CRUD on assigned Project Vault resources (credentials, env vars
--          across all environments, documents, links, and project-vault-files
--          storage deletion) while preserving append-only project_resource_activity.
--   4. Keeps ALL Admin-only controls strictly Admin-only:
--        - Creating/archiving/cancelling projects globally, clients management
--        - Global developer management, invitations, project_members INSERT/DELETE
--        - Company settings, global activity_logs, client-wide reports & approvals.
-- ============================================================================

begin;

-- 1. Project-scoped helper functions -----------------------------------------
create or replace function public.can_access_task(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    public.is_active()
    and (
      public.is_admin()
      or exists (
        select 1
        from public.tasks t
        where t.id = p_task_id
          and public.can_access_project(t.project_id)
      )
    );
$$;

revoke all on function public.can_access_task(uuid) from public, anon;
grant execute on function public.can_access_task(uuid) to authenticated;

create or replace function public.can_view_project_profile(p_profile_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    public.is_active()
    and (
      p_profile_id = auth.uid()
      or public.is_admin()
      or exists (
        select 1
        from public.project_members pm
        where pm.developer_id = p_profile_id
          and public.can_access_project(pm.project_id)
      )
      or exists (
        select 1
        from public.task_assignments ta
        join public.tasks t on t.id = ta.task_id
        where ta.developer_id = p_profile_id
          and public.can_access_project(t.project_id)
      )
      or exists (
        select 1
        from public.tasks t
        where t.created_by = p_profile_id
          and public.can_access_project(t.project_id)
      )
      or exists (
        select 1
        from public.submissions s
        join public.tasks t on t.id = s.task_id
        where (s.developer_id = p_profile_id or s.reviewed_by = p_profile_id)
          and public.can_access_project(t.project_id)
      )
      or exists (
        select 1
        from public.completed_work w
        where (w.developer_id = p_profile_id or w.reviewed_by = p_profile_id)
          and public.can_access_project(w.project_id)
      )
      or exists (
        select 1
        from public.project_resource_activity a
        where a.actor_id = p_profile_id
          and public.can_access_project(a.project_id)
      )
      or exists (
        select 1
        from public.project_credentials c
        where (c.created_by = p_profile_id or c.updated_by = p_profile_id)
          and public.can_access_project(c.project_id)
      )
      or exists (
        select 1
        from public.project_environment_variables e
        where (e.created_by = p_profile_id or e.updated_by = p_profile_id)
          and public.can_access_project(e.project_id)
      )
      or exists (
        select 1
        from public.project_documents d
        where (d.uploaded_by = p_profile_id or d.updated_by = p_profile_id)
          and public.can_access_project(d.project_id)
      )
      or exists (
        select 1
        from public.project_links l
        where (l.created_by = p_profile_id or l.updated_by = p_profile_id)
          and public.can_access_project(l.project_id)
      )
    );
$$;

revoke all on function public.can_view_project_profile(uuid) from public, anon;
grant execute on function public.can_view_project_profile(uuid) to authenticated;

-- 2. Profiles & project team visibility (strictly scoped to shared projects) -
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles
  for select to authenticated
  using (
    public.is_admin()
    or id = auth.uid()
    or public.can_view_project_profile(id)
  );

drop policy if exists project_members_dev_read on public.project_members;
create policy project_members_dev_read on public.project_members
  for select to authenticated
  using (public.can_access_project(project_id));

-- 3. Assigned project details update (Admin-only fields strictly protected) --
create or replace function public.protect_project_admin_fields()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('anon', 'authenticated') and not public.is_admin() then
    if new.id is distinct from old.id
      or new.client_id is distinct from old.client_id
      or new.code is distinct from old.code
      or new.created_at is distinct from old.created_at then
      raise exception 'Only Admins can modify project identity, code, or client assignment';
    end if;
    if new.status = 'CANCELLED' or old.status = 'CANCELLED' then
      raise exception 'Only Admins can cancel or restore cancelled projects';
    end if;
  end if;
  return new;
end
$$;

revoke all on function public.protect_project_admin_fields() from public, anon, authenticated;

drop trigger if exists trg_protect_project_admin_fields on public.projects;
create trigger trg_protect_project_admin_fields
  before update on public.projects
  for each row execute procedure public.protect_project_admin_fields();

drop policy if exists projects_dev_update on public.projects;
create policy projects_dev_update on public.projects
  for update to authenticated
  using (
    public.can_access_project(id)
    and not public.is_admin()
    and status <> 'CANCELLED'
  )
  with check (
    public.can_access_project(id)
    and not public.is_admin()
    and status <> 'CANCELLED'
  );

-- 4. Project tasks & task assignments (full project access, no org leak) -----
drop policy if exists tasks_dev_read on public.tasks;
create policy tasks_dev_read on public.tasks
  for select to authenticated
  using (public.can_access_project(project_id));

create or replace function public.protect_task_admin_fields()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('anon', 'authenticated') and not public.is_admin() then
    if new.id is distinct from old.id
      or new.project_id is distinct from old.project_id
      or new.created_by is distinct from old.created_by
      or new.created_at is distinct from old.created_at then
      raise exception 'Task project and ownership fields cannot be modified by developers';
    end if;
    if new.status is distinct from old.status then
      if new.status in ('APPROVED', 'CANCELLED') or old.status in ('APPROVED', 'CANCELLED') then
        raise exception 'Only Admins can approve, cancel, or reopen approved/cancelled tasks';
      end if;
    end if;
  end if;
  return new;
end
$$;

revoke all on function public.protect_task_admin_fields() from public, anon, authenticated;

drop trigger if exists trg_protect_task_admin_fields on public.tasks;
create trigger trg_protect_task_admin_fields
  before update on public.tasks
  for each row execute procedure public.protect_task_admin_fields();

drop policy if exists tasks_dev_update on public.tasks;
create policy tasks_dev_update on public.tasks
  for update to authenticated
  using (
    public.can_access_project(project_id)
    and not public.is_admin()
  )
  with check (
    public.can_access_project(project_id)
    and not public.is_admin()
    and status in ('BACKLOG', 'ASSIGNED', 'IN_PROGRESS', 'SUBMITTED_FOR_REVIEW', 'REVISION_REQUIRED')
  );

drop policy if exists assignments_dev_read on public.task_assignments;
create policy assignments_dev_read on public.task_assignments
  for select to authenticated
  using (public.can_access_task(task_id));

-- 5. Updated RPCs: project-scoped task creation, assignment, status, timer ---
create or replace function public.create_task(p_payload jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $create_task$
declare
  v_id uuid;
  v_project_id uuid;
  v_developer uuid;
  v_assignees jsonb;
  v_is_admin boolean;
begin
  v_is_admin := public.is_admin();
  v_project_id := nullif(p_payload->>'project_id', '')::uuid;
  if v_project_id is null then
    raise exception 'Project is required';
  end if;

  if not v_is_admin then
    if not public.can_access_project(v_project_id) then
      raise exception 'Access denied';
    end if;
  end if;

  v_assignees := coalesce(p_payload->'assigned_developer_ids', '[]'::jsonb);
  if jsonb_typeof(v_assignees) <> 'array' then
    raise exception 'Invalid assignees';
  end if;

  -- Validate every assignee BEFORE inserting the task
  for v_developer in select distinct value::uuid from jsonb_array_elements_text(v_assignees)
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

    -- Developers cannot add outside developers to a project via task creation.
    if not v_is_admin and not exists (
      select 1
      from public.project_members pm
      where pm.project_id = v_project_id
        and pm.developer_id = v_developer
    ) and not exists (
      select 1
      from public.tasks t
      join public.task_assignments ta on ta.task_id = t.id
      where t.project_id = v_project_id
        and ta.developer_id = v_developer
    ) then
      raise exception 'Developers can only assign tasks to existing project team members';
    end if;
  end loop;

  insert into public.tasks (title, description, project_id, priority, status, start_date, deadline, estimated_hours, requirements, created_by)
  values (
    p_payload->>'title',
    p_payload->>'description',
    v_project_id,
    p_payload->>'priority',
    case when jsonb_array_length(v_assignees) > 0 then 'ASSIGNED' else 'BACKLOG' end,
    nullif(p_payload->>'start_date', '')::date,
    nullif(p_payload->>'deadline', '')::date,
    nullif(p_payload->>'estimated_hours', '')::numeric,
    p_payload->>'requirements',
    auth.uid()
  )
  returning id into v_id;

  for v_developer in select distinct value::uuid from jsonb_array_elements_text(v_assignees)
  loop
    insert into public.task_assignments (task_id, developer_id)
    values (v_id, v_developer)
    on conflict (task_id, developer_id) do nothing;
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
  v_project_id uuid;
  v_unique_ids uuid[];
  v_developer uuid;
  v_is_admin boolean;
begin
  v_is_admin := public.is_admin();

  select status, project_id
  into v_task_status, v_project_id
  from public.tasks
  where id = p_task_id;
  if not found then
    raise exception 'Task not found';
  end if;

  if not v_is_admin then
    if not public.can_access_project(v_project_id) then
      raise exception 'Access denied';
    end if;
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

    -- Developers cannot add outside developers to a project via task reassignment.
    if not v_is_admin and not exists (
      select 1
      from public.project_members pm
      where pm.project_id = v_project_id
        and pm.developer_id = v_developer
    ) and not exists (
      select 1
      from public.tasks t
      join public.task_assignments ta on ta.task_id = t.id
      where t.project_id = v_project_id
        and ta.developer_id = v_developer
    ) then
      raise exception 'Developers can only assign tasks to existing project team members';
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
  v_project_id uuid;
begin
  if not public.is_active() or public.is_admin() then
    raise exception 'Access denied';
  end if;

  select status, project_id
  into v_current, v_project_id
  from public.tasks
  where id = p_task_id;
  if not found then
    raise exception 'Task not found';
  end if;

  if not public.can_access_project(v_project_id) then
    raise exception 'Access denied';
  end if;

  if p_status not in ('BACKLOG', 'ASSIGNED', 'IN_PROGRESS', 'SUBMITTED_FOR_REVIEW', 'REVISION_REQUIRED') then
    raise exception 'Only Admins can approve or cancel tasks';
  end if;

  if v_current in ('APPROVED', 'CANCELLED') then
    raise exception 'Task status % can only be changed by an Admin', v_current;
  end if;

  if v_current <> p_status then
    update public.tasks set status = p_status where id = p_task_id;
  end if;
  return p_status;
end
$dev_status$;

revoke all on function public.developer_update_task_status(uuid, text) from public, anon;
grant execute on function public.developer_update_task_status(uuid, text) to authenticated, service_role;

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
    if p_task_id is null or not public.can_access_task(p_task_id) then
      raise exception 'Assigned project task required';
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
      if not public.can_access_task(v_timer.task_id) then
        raise exception 'Task is no longer in an assigned project';
      end if;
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

-- 6. Project-scoped work, time entries, and evidence attachments -------------
drop policy if exists submissions_dev_read on public.submissions;
create policy submissions_dev_read on public.submissions
  for select to authenticated
  using (
    public.is_active()
    and (developer_id = auth.uid() or public.can_access_task(task_id))
  );

drop policy if exists submissions_dev_insert on public.submissions;
create policy submissions_dev_insert on public.submissions
  for insert to authenticated
  with check (
    public.is_active()
    and not public.is_admin()
    and developer_id = auth.uid()
    and public.can_access_task(task_id)
    and status = 'PENDING_VERIFICATION'
    and reviewed_by is null
    and reviewed_at is null
    and review_feedback is null
  );

drop policy if exists completed_dev_read on public.completed_work;
create policy completed_dev_read on public.completed_work
  for select to authenticated
  using (
    public.is_active()
    and (developer_id = auth.uid() or public.can_access_project(project_id))
  );

drop policy if exists completed_dev_insert on public.completed_work;
create policy completed_dev_insert on public.completed_work
  for insert to authenticated
  with check (
    public.is_active()
    and not public.is_admin()
    and developer_id = auth.uid()
    and public.can_access_project(project_id)
    and exists (
      select 1
      from public.projects p
      where p.id = project_id
        and p.client_id = client_id
    )
    and status = 'PENDING_VERIFICATION'
    and reviewed_by is null
    and reviewed_at is null
    and review_feedback is null
  );

drop policy if exists time_dev_read on public.time_entries;
create policy time_dev_read on public.time_entries
  for select to authenticated
  using (
    public.is_active()
    and (developer_id = auth.uid() or public.can_access_task(task_id))
  );

drop policy if exists time_dev_insert on public.time_entries;
create policy time_dev_insert on public.time_entries
  for insert to authenticated
  with check (
    public.is_active()
    and not public.is_admin()
    and developer_id = auth.uid()
    and public.can_access_task(task_id)
    and source = 'MANUAL'
  );

drop policy if exists attachments_dev_read on public.attachments;
create policy attachments_dev_read on public.attachments
  for select to authenticated
  using (
    public.is_active()
    and (
      uploaded_by = auth.uid()
      or (submission_id is not null and exists (
        select 1
        from public.submissions s
        where s.id = submission_id
          and public.can_access_task(s.task_id)
      ))
      or (completed_work_id is not null and exists (
        select 1
        from public.completed_work w
        where w.id = completed_work_id
          and public.can_access_project(w.project_id)
      ))
    )
  );

-- 7. Full assigned-project CRUD on Project Vault tables ----------------------
drop policy if exists project_credentials_delete on public.project_credentials;
create policy project_credentials_delete on public.project_credentials
  for delete to authenticated
  using (public.is_active() and public.can_access_project(project_id));

drop policy if exists project_env_vars_insert on public.project_environment_variables;
create policy project_env_vars_insert on public.project_environment_variables
  for insert to authenticated
  with check (
    public.can_access_project(project_id)
    and created_by = auth.uid()
    and updated_by = auth.uid()
  );

drop policy if exists project_env_vars_update on public.project_environment_variables;
create policy project_env_vars_update on public.project_environment_variables
  for update to authenticated
  using (public.can_access_project(project_id))
  with check (
    public.can_access_project(project_id)
    and updated_by = auth.uid()
  );

drop policy if exists project_env_vars_delete on public.project_environment_variables;
create policy project_env_vars_delete on public.project_environment_variables
  for delete to authenticated
  using (public.is_active() and public.can_access_project(project_id));

drop policy if exists project_documents_delete on public.project_documents;
create policy project_documents_delete on public.project_documents
  for delete to authenticated
  using (public.is_active() and public.can_access_project(project_id));

drop policy if exists project_links_delete on public.project_links;
create policy project_links_delete on public.project_links
  for delete to authenticated
  using (public.is_active() and public.can_access_project(project_id));

-- 8. Private Storage RLS alignment (fail-loud, strictly project-scoped) ------
drop policy if exists project_vault_files_delete on storage.objects;
create policy project_vault_files_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'project-vault-files'
    and (storage.foldername(objects.name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    and public.is_active()
    and (
      public.is_admin()
      or (
        public.can_access_project(((storage.foldername(objects.name))[1])::uuid)
        and exists (
          select 1
          from public.project_documents d
          where d.project_id = ((storage.foldername(objects.name))[1])::uuid
            and d.storage_path = objects.name
        )
      )
    )
  );

drop policy if exists work_attachments_select on storage.objects;
create policy work_attachments_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'work-attachments'
    and (
      public.is_admin()
      or (
        public.is_active()
        and (
          (storage.foldername(objects.name))[1] = auth.uid()::text
          or exists (
            select 1
            from public.attachments a
            where a.storage_path = objects.name
              and (
                (a.submission_id is not null and exists (
                  select 1
                  from public.submissions s
                  where s.id = a.submission_id
                    and public.can_access_task(s.task_id)
                ))
                or (a.completed_work_id is not null and exists (
                  select 1
                  from public.completed_work w
                  where w.id = a.completed_work_id
                    and public.can_access_project(w.project_id)
                ))
              )
          )
        )
      )
    )
  );

commit;
