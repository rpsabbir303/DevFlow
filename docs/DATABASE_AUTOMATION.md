# DevFlow Database Automation Guide

This document defines DevFlow's automated, migration-driven Supabase workflow. All schema changes, RLS policies, least-privilege grants, triggers, functions, and private Storage policies are version-controlled under `supabase/migrations/` and enforced by automated scripts and tests.

## 1. Architecture Overview

| Component | Purpose | Location |
|---|---|---|
| Migrations | Timestamped, additive, idempotent SQL migrations | `supabase/migrations/` |
| Migration template | Enforces schema + RLS/FORCE RLS + REVOKE/GRANT + `SET search_path` | `supabase/templates/migration_template.sql` |
| Static SQL validator | Blocks destructive DDL/DML and missing RLS/grants before remote access | `scripts/db/lib/sql-validator.ts` |
| Read-only catalog query | Inspects tables, columns, constraints, indexes, policies, triggers, functions, grants, buckets | `supabase/diagnostics/004_full_migration_reconciliation.sql` |
| Reconciliation evaluator | Compares remote `pg_catalog` & `schema_migrations` against `51500`–`80000` | `scripts/db/lib/catalog-evaluator.ts` |
| Permission contract | Single source of truth for all 22 tables, 5 RPCs, and 3 Storage buckets | `src/lib/supabase/permissions-matrix.ts` |
| CLI & Management API tools | Automated status, diff, validate, reconcile, verify, types, test, backup-check, migrate | `scripts/db/*.ts` |

## 2. Historical Migrations & Reconciliation Strategy

DevFlow's baseline migrations are:
1. `20261203051500_database_foundation_standardization.sql` (consolidated foundation + least-privilege grants — replaces any earlier standalone `001_authenticated_least_privilege_grants.sql` script)
2. `20261203060000_complete_backend_integration.sql`
3. `20261203070000_developer_invitations_lifecycle.sql`
4. `20261203080000_project_vault_system.sql`

Because sections of `70000` and `80000` were previously executed manually in the Supabase SQL Editor, `supabase_migrations.schema_migrations` may not yet reflect every applied version. **Never reset production and never blindly mark unverified migrations as applied.**

### Safe One-Time Reconciliation Procedure

1. Authenticate Supabase CLI once (or set `SUPABASE_ACCESS_TOKEN`):
   ```powershell
   npx supabase login
   npx supabase link --project-ref <YOUR_PROJECT_REF>
   ```
2. Run read-only reconciliation:
   ```powershell
   npm.cmd run db:reconcile
   ```
3. Review the output for each migration (`51500`, `60000`, `70000`, `80000`):
   - **`APPLIED` (0 failures) and `UNTRACKED`**: safe to record in migration history:
     ```powershell
     npx supabase migration repair --status applied <VERSION> --remote
     ```
   - **`PARTIAL` or `MISSING`**: **do not** mark as applied and **do not** re-run the old migration file blindly. Instead, create a new additive, idempotent catch-up migration with `npm.cmd run db:new-migration -- reconcile_<scope>` containing only the missing or drifted objects.
4. Re-run `npm.cmd run db:verify -- --env=production --strict-catalog` until all checks pass.

## 3. Routine Feature Development Workflow

For every future database change:

1. **Generate a migration**:
   ```powershell
   npm.cmd run db:new-migration -- add_<feature_name>
   ```
2. **Implement all 4 security sections** inside the new SQL file:
   - Tables, explicit FK names, CHECK/UNIQUE constraints, indexes.
   - Functions/triggers with `SET search_path = public` and explicit `REVOKE ALL ... FROM public, anon`.
   - `ENABLE ROW LEVEL SECURITY` **and** `FORCE ROW LEVEL SECURITY` on every new table, plus explicit Admin & active Developer policies (`public.is_active()` / `public.is_admin()` / `public.can_access_project()`).
   - `REVOKE ALL` followed by least-privilege `GRANT` statements (never `GRANT ALL`, never grant to `anon` or `PUBLIC`).
   - Fail-loud `storage.objects` policies when Storage access changes (never swallow `insufficient_privilege` with `RAISE NOTICE`).
3. **Update contracts & types**:
   - Update `src/lib/supabase/permissions-matrix.ts` when adding tables, columns, RPCs, or buckets.
   - Update `src/types/database.ts` via `npm.cmd run db:types` after applying to staging/local.
4. **Validate and test**:
   ```powershell
   npm.cmd run db:validate
   npm.cmd run typecheck
   npm.cmd run lint
   npm.cmd run db:test
   ```

## 4. Automated Safety Guardrails

`npm.cmd run db:validate` and `db:migrate:*` automatically **block**:
- `DROP TABLE`, `DROP SCHEMA`, `ALTER TABLE ... DROP COLUMN`, `TRUNCATE`, top-level `DELETE FROM`
- `DISABLE ROW LEVEL SECURITY`, `NO FORCE ROW LEVEL SECURITY`, unpaired `DROP POLICY`, unpaired `DROP CONSTRAINT`
- `GRANT ALL`, any `GRANT ... TO anon` or `GRANT ... TO PUBLIC`
- Missing `ENABLE`/`FORCE ROW LEVEL SECURITY` or missing `REVOKE` on newly created tables
- Functions missing `SET search_path` or `REVOKE ALL ON FUNCTION`
- Silent `insufficient_privilege` exception handling around `storage.objects` policies

Destructive migrations cannot run automatically. They require explicit `--allow-destructive` **and** `CONFIRM_DESTRUCTIVE_MIGRATION=YES` (plus manual workflow dispatch if running via CI).

## 5. Package Scripts Reference

| Script | Purpose | Modifies Remote DB? |
|---|---|---|
| `npm.cmd run db:status` | Env capability check, local migrations, CLI link & remote history status | No (read-only) |
| `npm.cmd run db:validate` | Static SQL safety & permission-matrix validation | No |
| `npm.cmd run db:reconcile` | Read-only REST/Storage + `pg_catalog` reconciliation across `51500`–`80000` | No (read-only) |
| `npm.cmd run db:verify` | Live security, RLS, Storage, function & grant verification | No (read-only) |
| `npm.cmd run db:diff` | Runs `supabase db diff` against local shadow / remote | No |
| `npm.cmd run db:types` | Generates `src/types/database.ts` via Supabase CLI | No |
| `npm.cmd run db:backup:logical` | Read-only logical dump of Production, restored and verified in an isolated PostgreSQL 17 container; writes a run-bound receipt (CI/Linux + Docker) | No (Production is only read) |
| `npm.cmd run db:backup:check` | Production: requires the verified logical-backup receipt (managed backup/PITR is informational). Staging: physical backup / PITR status | No (read-only) |
| `npm.cmd run db:test` | Runs static SQL check + Vitest unit/mocked suite + live remote verify (clearly separated) | No |
| `npm.cmd run db:check` | Runs Vitest `database-foundation.test.ts` contract tests | No |
| `npm.cmd run db:migrate:staging` | Validate -> reconciliation gate -> dry-run -> apply -> verify staging | Yes (staging only) |
| `npm.cmd run db:migrate:production` | Validate -> reconciliation gate -> backup check -> dry-run -> apply -> strict verify | Yes (production) |
