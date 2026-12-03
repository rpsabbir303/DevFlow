-- Migration: 20261203173500_admin_project_task_assignment_workflow
-- ============================================================================
-- DevFlow Admin-only Developer -> Project and Developer -> Task assignment
-- ============================================================================
-- Additive, idempotent migration on top of 20261203161927_developer_full_project_access.sql.
-- Re-uses the existing public.project_members and public.task_assignments
-- tables (NO new tables).
--
-- What this migration does:
--   1. public.can_access_project(): developer access is now derived from
--      explicit public.project_members rows only. Removing a developer from a
--      project therefore revokes project access immediately, while every
--      historical task assignment, submission, time entry and audit record is
--      preserved untouched in the database.
--   2. BEFORE INSERT trigger on public.task_assignments requires an existing
--      public.project_members row for the task's project (database-level
--      "membership first, task assignment second" invariant).
--   3. Atomic ADMIN-only RPCs:
--        - public.set_project_members(project, developer[], release boolean)
--        - public.set_developer_projects(developer, project[], release boolean)
--      Removing a member who still has ACTIVE task assignments is refused
--      unless the caller explicitly passes release=true. Only assignments on
--      non-final tasks (not APPROVED / CANCELLED) are released; assignments on
--      completed/cancelled tasks are kept as history.
--   4. public.create_task() and public.update_task_assignments() are now
--      ADMIN-only for assignment changes and require every assignee to be an
--      ACTIVE developer who is already a member of the task's project.
--      Developers can still create/edit tasks (unassigned) in their projects.
-- ============================================================================

begin;

-- 1. Project access is derived from explicit project membership ---------------
create or replace function public.can_access_project(p_project_id uuid)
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
        from public.project_members pm
        where pm.project_id = p_project_id
          and pm.developer_id = auth.uid()
      )
    );
$$;

revoke all on function public.can_access_project(uuid) from public, anon;
grant execute on function public.can_access_project(uuid) to authenticated;

-- 2. Database-level invariant: task assignees must be project members ---------
create or replace function public.enforce_task_assignment_membership()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_project_id uuid;
begin
  select t.project_id into v_project_id
  from public.tasks t
  where t.id = new.task_id;

  if v_project_id is null or not exists (
    select 1
    from public.project_members pm
    where pm.project_id = v_project_id
      and pm.developer_id = new.developer_id
  ) then
    raise exception 'Developer must be assigned to the project before being assigned to its tasks'
      using errcode = '23514';
  end if;

  return new;
end
$$;

revoke all on function public.enforce_task_assignment_membership() from public, anon, authenticated;

drop trigger if exists trg_a_task_assignments_require_membership on public.task_assignments;
create trigger trg_a_task_assignments_require_membership
  before insert on public.task_assignments
  for each row execute procedure public.enforce_task_assignment_membership();

-- 3. Internal helper: apply membership changes for ONE project atomically -----
-- Not callable by anon/authenticated; only invoked by the ADMIN RPCs below.
create or replace function public.apply_project_member_changes(
  p_project_id uuid,
  p_add uuid[],
  p_remove uuid[],
  p_release boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $apply$
declare
  v_active integer := 0;
  v_released integer := 0;
  v_task_ids uuid[] := array[]::uuid[];
begin
  if cardinality(p_add) > 0 then
    if exists (select 1 from public.projects pr where pr.id = p_project_id and pr.status = 'CANCELLED') then
      raise exception 'Cannot assign developers to a cancelled project';
    end if;

    if (
      select count(*)
      from public.profiles p
      where p.id = any(p_add)
        and p.role = 'DEVELOPER'
        and p.status = 'ACTIVE'
    ) <> cardinality(p_add) then
      raise exception 'Only ACTIVE developers can be assigned to projects';
    end if;

    insert into public.project_members (project_id, developer_id, added_by)
    select p_project_id, d, auth.uid()
    from unnest(p_add) as d
    on conflict (project_id, developer_id) do nothing;
  end if;

  if cardinality(p_remove) > 0 then
    select count(*) into v_active
    from public.task_assignments ta
    join public.tasks t on t.id = ta.task_id
    where t.project_id = p_project_id
      and ta.developer_id = any(p_remove)
      and t.status not in ('APPROVED', 'CANCELLED');

    if v_active > 0 and not p_release then
      raise exception 'ACTIVE_TASK_ASSIGNMENTS: % active task assignment(s) must be released before removing project members', v_active;
    end if;

    if v_active > 0 then
      with released as (
        delete from public.task_assignments ta
        using public.tasks t
        where t.id = ta.task_id
          and t.project_id = p_project_id
          and ta.developer_id = any(p_remove)
          and t.status not in ('APPROVED', 'CANCELLED')
        returning ta.task_id
      )
      select coalesce(array_agg(distinct released.task_id), array[]::uuid[]), count(*)::integer
      into v_task_ids, v_released
      from released;

      -- Tasks left without any assignee fall back to the backlog.
      update public.tasks t
      set status = 'BACKLOG'
      where t.id = any(v_task_ids)
        and t.status = 'ASSIGNED'
        and not exists (select 1 from public.task_assignments ta where ta.task_id = t.id);
    end if;

    delete from public.project_members pm
    where pm.project_id = p_project_id
      and pm.developer_id = any(p_remove);
  end if;

  if cardinality(p_add) > 0 or cardinality(p_remove) > 0 then
    insert into public.activity_logs (actor_id, action, entity_type, entity_id, details)
    values (
      auth.uid(),
      'MEMBERS_UPDATED',
      'projects',
      p_project_id::text,
      jsonb_build_object(
        'added', to_jsonb(p_add),
        'removed', to_jsonb(p_remove),
        'released_task_assignments', v_released
      )
    );
  end if;

  return jsonb_build_object(
    'project_id', p_project_id,
    'added', to_jsonb(p_add),
    'removed', to_jsonb(p_remove),
    'released_task_assignments', v_released
  );
end
$apply$;

revoke all on function public.apply_project_member_changes(uuid, uuid[], uuid[], boolean) from public, anon, authenticated;

-- 4. ADMIN RPC: set the complete team for one project --------------------------
create or replace function public.set_project_members(
  p_project_id uuid,
  p_developer_ids uuid[] default '{}'::uuid[],
  p_release_active_assignments boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $set_members$
declare
  v_desired uuid[];
  v_current uuid[];
  v_add uuid[];
  v_remove uuid[];
begin
  if not (public.is_active() and public.is_admin()) then
    raise exception 'Only Admins can manage project members' using errcode = '42501';
  end if;

  perform 1 from public.projects pr where pr.id = p_project_id for update;
  if not found then
    raise exception 'Project not found';
  end if;

  select coalesce(array_agg(distinct d), array[]::uuid[])
  into v_desired
  from unnest(coalesce(p_developer_ids, array[]::uuid[])) as d
  where d is not null;

  select coalesce(array_agg(pm.developer_id), array[]::uuid[])
  into v_current
  from public.project_members pm
  where pm.project_id = p_project_id;

  select coalesce(array_agg(d), array[]::uuid[]) into v_add
  from unnest(v_desired) as d
  where not (d = any(v_current));

  select coalesce(array_agg(d), array[]::uuid[]) into v_remove
  from unnest(v_current) as d
  where not (d = any(v_desired));

  return public.apply_project_member_changes(p_project_id, v_add, v_remove, coalesce(p_release_active_assignments, false));
end
$set_members$;

revoke all on function public.set_project_members(uuid, uuid[], boolean) from public, anon;
grant execute on function public.set_project_members(uuid, uuid[], boolean) to authenticated, service_role;

-- 5. ADMIN RPC: set the complete project list for one developer ----------------
create or replace function public.set_developer_projects(
  p_developer_id uuid,
  p_project_ids uuid[] default '{}'::uuid[],
  p_release_active_assignments boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $set_projects$
declare
  v_desired uuid[];
  v_current uuid[];
  v_project uuid;
  v_results jsonb := '[]'::jsonb;
  v_known integer;
begin
  if not (public.is_active() and public.is_admin()) then
    raise exception 'Only Admins can manage project members' using errcode = '42501';
  end if;

  if not exists (select 1 from public.profiles p where p.id = p_developer_id and p.role = 'DEVELOPER') then
    raise exception 'Developer not found';
  end if;

  select coalesce(array_agg(distinct d), array[]::uuid[])
  into v_desired
  from unnest(coalesce(p_project_ids, array[]::uuid[])) as d
  where d is not null;

  select count(*) into v_known from public.projects pr where pr.id = any(v_desired);
  if v_known <> cardinality(v_desired) then
    raise exception 'Project not found';
  end if;

  select coalesce(array_agg(pm.project_id), array[]::uuid[])
  into v_current
  from public.project_members pm
  where pm.developer_id = p_developer_id;

  -- Lock affected projects in a stable order to avoid deadlocks.
  perform 1
  from public.projects pr
  where pr.id = any(v_desired) or pr.id = any(v_current)
  order by pr.id
  for update;

  for v_project in
    select d from unnest(v_desired) as d where not (d = any(v_current)) order by d
  loop
    v_results := v_results || jsonb_build_array(
      public.apply_project_member_changes(v_project, array[p_developer_id], array[]::uuid[], false)
    );
  end loop;

  for v_project in
    select d from unnest(v_current) as d where not (d = any(v_desired)) order by d
  loop
    v_results := v_results || jsonb_build_array(
      public.apply_project_member_changes(
        v_project,
        array[]::uuid[],
        array[p_developer_id],
        coalesce(p_release_active_assignments, false)
      )
    );
  end loop;

  return jsonb_build_object('developer_id', p_developer_id, 'changes', v_results);
end
$set_projects$;

revoke all on function public.set_developer_projects(uuid, uuid[], boolean) from public, anon;
grant execute on function public.set_developer_projects(uuid, uuid[], boolean) to authenticated, service_role;

-- 6. create_task(): Admin-only assignment, assignees must be project members ----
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

  if not v_is_admin and jsonb_array_length(v_assignees) > 0 then
    raise exception 'Only Admins can assign developers to tasks' using errcode = '42501';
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

    if not exists (
      select 1
      from public.project_members pm
      where pm.project_id = v_project_id
        and pm.developer_id = v_developer
    ) then
      raise exception 'Developer must be assigned to the project before being assigned to its tasks';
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

-- 7. update_task_assignments(): ADMIN only, project members only ---------------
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
  v_existing_ids uuid[];
  v_developer uuid;
begin
  if not (public.is_active() and public.is_admin()) then
    raise exception 'Only Admins can assign or remove task assignees' using errcode = '42501';
  end if;

  select status, project_id
  into v_task_status, v_project_id
  from public.tasks
  where id = p_task_id
  for update;
  if not found then
    raise exception 'Task not found';
  end if;

  select coalesce(array_agg(distinct dev_id), array[]::uuid[])
  into v_unique_ids
  from unnest(coalesce(p_developer_ids, array[]::uuid[])) as dev_id
  where dev_id is not null;

  select coalesce(array_agg(ta.developer_id), array[]::uuid[])
  into v_existing_ids
  from public.task_assignments ta
  where ta.task_id = p_task_id;

  -- Historical assignments on approved/cancelled tasks are immutable.
  if v_task_status in ('APPROVED', 'CANCELLED')
     and (
       exists (select 1 from unnest(v_unique_ids) as d where not (d = any(v_existing_ids)))
       or exists (select 1 from unnest(v_existing_ids) as d where not (d = any(v_unique_ids)))
     ) then
    raise exception 'Assignees of approved or cancelled tasks are preserved as history and cannot be changed';
  end if;

  -- Only NEWLY added assignees must be ACTIVE developers and project members.
  foreach v_developer in array v_unique_ids
  loop
    if v_developer = any(v_existing_ids) then
      continue;
    end if;

    if not exists (
      select 1
      from public.profiles
      where id = v_developer
        and role = 'DEVELOPER'
        and status = 'ACTIVE'
    ) then
      raise exception 'Invalid developer assignment';
    end if;

    if not exists (
      select 1
      from public.project_members pm
      where pm.project_id = v_project_id
        and pm.developer_id = v_developer
    ) then
      raise exception 'Developer must be assigned to the project before being assigned to its tasks';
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

commit;
