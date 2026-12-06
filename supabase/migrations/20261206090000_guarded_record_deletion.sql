begin;

-- All checks and the delete run in one database transaction. No parent cascade is
-- reachable until every dependent relationship has been explicitly checked.
create or replace function public.delete_devflow_records(p_kind text, p_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = public
as $delete$
declare
  v_id uuid;
  v_count integer;
  v_project_status text;
  v_task public.tasks%rowtype;
  v_submission public.submissions%rowtype;
  v_work public.completed_work%rowtype;
begin
  if not public.is_active() then
    raise exception 'Active sign-in required' using errcode = '42501';
  end if;
  if p_ids is null or cardinality(p_ids) < 1 or cardinality(p_ids) > 100
     or array_position(p_ids, null) is not null
     or (select count(distinct selected.id) from unnest(p_ids) as selected(id)) <> cardinality(p_ids) then
    raise exception 'Select between 1 and 100 distinct records' using errcode = '22023';
  end if;

  if p_kind = 'notifications' then
    delete from public.notifications
    where id = any(p_ids) and user_id = auth.uid();
    get diagnostics v_count = row_count;
    if v_count <> cardinality(p_ids) then
      raise exception 'One or more notifications are unavailable' using errcode = '42501';
    end if;
    return v_count;
  end if;

  if cardinality(p_ids) <> 1 then
    raise exception 'Delete one record at a time for this type' using errcode = '22023';
  end if;
  v_id := p_ids[1];

  if p_kind = 'clients' then
    if not public.is_admin() then
      raise exception 'Only Admins can delete clients' using errcode = '42501';
    end if;
    perform 1 from public.clients where id = v_id for update;
    if not found then raise exception 'Client not found' using errcode = 'P0002'; end if;
    if exists(select 1 from public.projects where client_id = v_id)
       or exists(select 1 from public.completed_work where client_id = v_id)
       or exists(select 1 from public.reports where client_id = v_id) then
      raise exception 'Client has projects, work history, or reports. Archive it instead.' using errcode = '23503';
    end if;
    delete from public.clients where id = v_id;

  elsif p_kind = 'projects' then
    if not public.is_admin() then
      raise exception 'Only Admins can delete projects' using errcode = '42501';
    end if;
    select status into v_project_status from public.projects where id = v_id for update;
    if not found then raise exception 'Project not found' using errcode = 'P0002'; end if;
    if v_project_status in ('COMPLETED', 'CANCELLED') then
      raise exception 'Completed or cancelled projects are retained as history' using errcode = '23503';
    end if;
    if exists(select 1 from public.tasks where project_id = v_id)
       or exists(select 1 from public.completed_work where project_id = v_id)
       or exists(select 1 from public.project_members where project_id = v_id)
       or exists(select 1 from public.project_credentials where project_id = v_id)
       or exists(select 1 from public.project_environment_variables where project_id = v_id)
       or exists(select 1 from public.project_documents where project_id = v_id)
       or exists(select 1 from public.project_links where project_id = v_id)
       or exists(select 1 from public.project_resource_activity where project_id = v_id) then
      raise exception 'Project has tasks, work, team members, or vault history. Archive it instead.' using errcode = '23503';
    end if;
    delete from public.projects where id = v_id;

  elsif p_kind = 'tasks' then
    select * into v_task from public.tasks where id = v_id for update;
    if not found then raise exception 'Task not found' using errcode = 'P0002'; end if;
    -- created_by is nullable. Without IS TRUE, NULL = auth.uid() makes the AND chain
    -- UNKNOWN and the outer IF skips the raise, letting unauthorized developers delete.
    if not public.is_admin() and not (
      (
        v_task.created_by = auth.uid()
        and v_task.status = 'BACKLOG'
        and public.can_access_project(v_task.project_id)
      ) is true
    ) then
      raise exception 'You can delete only your own unassigned backlog tasks' using errcode = '42501';
    end if;
    if v_task.status not in ('BACKLOG', 'ASSIGNED', 'IN_PROGRESS')
       or exists(select 1 from public.task_assignments where task_id = v_id)
       or exists(select 1 from public.submissions where task_id = v_id)
       or exists(select 1 from public.time_entries where task_id = v_id)
       or exists(select 1 from public.active_timers where task_id = v_id) then
      raise exception 'Task has assignments or work history. Remove assignees or retain the task as history.' using errcode = '23503';
    end if;
    delete from public.tasks where id = v_id;

  elsif p_kind = 'submissions' then
    select * into v_submission from public.submissions where id = v_id for update;
    if not found then raise exception 'Submission not found' using errcode = 'P0002'; end if;
    if not public.is_admin() and v_submission.developer_id <> auth.uid() then
      raise exception 'You can delete only your own submission' using errcode = '42501';
    end if;
    if v_submission.status <> 'PENDING_VERIFICATION' or v_submission.reviewed_by is not null or v_submission.reviewed_at is not null
       or nullif(btrim(v_submission.review_feedback), '') is not null
       or exists(select 1 from public.attachments where submission_id = v_id)
       or exists(select 1 from public.report_items where submission_id = v_id) then
      raise exception 'Submission has review history, evidence, or report links and cannot be deleted' using errcode = '23503';
    end if;
    delete from public.submissions where id = v_id;
    update public.tasks set status = 'IN_PROGRESS'
    where id = v_submission.task_id and status = 'SUBMITTED_FOR_REVIEW'
      and not exists(select 1 from public.submissions where task_id = v_submission.task_id and status = 'PENDING_VERIFICATION');

  elsif p_kind = 'completed_work' then
    select * into v_work from public.completed_work where id = v_id for update;
    if not found then raise exception 'Work record not found' using errcode = 'P0002'; end if;
    if not public.is_admin() and v_work.developer_id <> auth.uid() then
      raise exception 'You can delete only your own work record' using errcode = '42501';
    end if;
    if v_work.status <> 'PENDING_VERIFICATION' or v_work.reviewed_by is not null or v_work.reviewed_at is not null
       or nullif(btrim(v_work.review_feedback), '') is not null
       or exists(select 1 from public.attachments where completed_work_id = v_id)
       or exists(select 1 from public.report_items where completed_work_id = v_id) then
      raise exception 'Work record has review history, evidence, or report links and cannot be deleted' using errcode = '23503';
    end if;
    delete from public.completed_work where id = v_id;
  else
    raise exception 'Unsupported record type' using errcode = '22023';
  end if;

  insert into public.activity_logs (actor_id, action, entity_type, entity_id)
  values (auth.uid(), 'DELETED', p_kind, v_id::text);
  return 1;
end
$delete$;

revoke all on function public.delete_devflow_records(text, uuid[]) from public, anon;
grant execute on function public.delete_devflow_records(text, uuid[]) to authenticated;

commit;
