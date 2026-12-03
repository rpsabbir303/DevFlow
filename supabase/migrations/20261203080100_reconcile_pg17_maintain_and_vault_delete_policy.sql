-- Migration: 20261203080100_reconcile_pg17_maintain_and_vault_delete_policy
-- ============================================================================
-- Additive, non-destructive catch-up reconciliation migration:
--   1. Revokes PostgreSQL 17's MAINTAIN privilege from public, anon, and
--      authenticated on the 15 baseline public tables (matching 70000 & 80000
--      tables which used REVOKE ALL). All existing SELECT/INSERT/UPDATE/DELETE
--      and column-level grants are completely preserved.
--   2. Fixes storage.objects policy `project_vault_files_delete` so `name`
--      inside EXISTS (SELECT 1 FROM public.project_documents d ...) qualifies
--      `objects.name` (storage.objects.name) instead of resolving to `d.name`
--      (project_documents.name).
-- ============================================================================

begin;

-- 1. Revoke PostgreSQL 17 MAINTAIN privilege from public, anon, authenticated --
revoke maintain on table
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

-- 2. Fix unqualified `name` shadowing in project_vault_files_delete ----------
-- Fail-loud Storage policy (never wrapped in silent insufficient_privilege handler).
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
            and d.uploaded_by = auth.uid()
        )
      )
    )
  );

commit;
