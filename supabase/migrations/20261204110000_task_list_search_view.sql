-- A security-invoker view keeps the signed-in caller's existing table RLS
-- policies in force for tasks, projects, assignments, and profiles.
create view public.task_list_rows with (security_invoker = true) as
select
  t.id,
  t.title,
  t.project_id,
  p.name as project_name,
  coalesce(assignees.assignee_name, '') as assignee_name,
  t.priority,
  t.status,
  t.deadline,
  t.created_at,
  concat_ws(' ', t.id::text, t.title, p.name, assignees.assignee_name,
    t.priority, t.status, t.deadline::text) as search_text
from public.tasks t
join public.projects p on p.id = t.project_id
left join lateral (
  select string_agg(pr.full_name, ', ' order by pr.full_name) as assignee_name
  from public.task_assignments ta
  join public.profiles pr on pr.id = ta.developer_id
  where ta.task_id = t.id
) assignees on true;

revoke all on public.task_list_rows from public, anon;
grant select on public.task_list_rows to authenticated, service_role;
