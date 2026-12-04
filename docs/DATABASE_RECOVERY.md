# DevFlow Database Backup & Recovery Runbook

This runbook defines backup verification, pre-migration safety, and non-destructive recovery procedures for DevFlow's Supabase PostgreSQL database, Storage buckets, and Project Vault encryption keys.

## 1. Golden Rules

1. **Never assume a backup exists without checking.** Always run `npm.cmd run db:backup:check -- --env=production` before risky operations.
2. **Never run `supabase db reset` on staging or production.**
3. **Never delete or overwrite production data automatically.**
4. **Never expose database credentials, service-role keys, or `PROJECT_VAULT_ENCRYPTION_KEY` in logs, commits, or tickets.**
5. **Back up `PROJECT_VAULT_ENCRYPTION_KEY` separately from database dumps.** A database dump without `PROJECT_VAULT_ENCRYPTION_KEY` (and any historical keys in `PROJECT_VAULT_ENCRYPTION_KEYS_JSON`) cannot decrypt `project_credentials` or secret `project_environment_variables`.

## 2. Verifying Backup Availability

Supabase provides physical backups (Pro/Team plans) and Point-in-Time Recovery (PITR add-on). Check live backup availability using either:

```powershell
# Automated read-only check via Management API
npm.cmd run db:backup:check -- --env=production

# Enforce non-zero exit if physical backup or PITR is not active
npm.cmd run db:backup:check -- --env=production --require-backup

# Official Supabase CLI command
npx supabase backups list --remote=<PROJECT_REF> --output json
```

### Automated Logical Backup Gate (Production, Supabase Free compatible)

The production workflow (`.github/workflows/production-deploy.yml`) does not trust a status flag or a checkbox. Before any migration or deployment step it runs `npm run db:backup:logical -- --env=production`:

1. **Read-only source session.** It connects to the Supabase **session pooler** (IPv4-compatible, works on Free) with the existing `SUPABASE_DB_PASSWORD` secret. The pooler hostname comes from the `DEVFLOW_BACKUP_DB_HOST` production Environment secret (resolution order: that secret, then `supabase/.temp/pooler-url` locally, then the Supabase Management API); it is a hostname only and must be a `*.supabase.com`/`*.supabase.co` host. The password, host and user are passed to short-lived `postgres:17` Docker containers by environment variable only (never on a command line) and are scrubbed from all output. Every catalog query is validated by the repo's read-only SQL guard and runs with `default_transaction_read_only = on`.
2. **Dump.** `pg_dump` (PostgreSQL 17 client) writes `schema.sql` (public + auth) and `data.sql` (public + auth data); role definitions (`roles.sql`, attributes only: no passwords, `NOLOGIN`, no superuser/replication) and available extensions (`extensions.sql`) are generated from the catalog. Files are created `0600` in a `0700` temp directory.
3. **Isolated restore.** Everything is replayed into a fresh database inside the job's `postgres:17` **service container**, bound to `127.0.0.1` only and discarded with the job. The restore target host is hard-coded to loopback; nothing is ever replayed into Production.
4. **Verification.** The restore must complete with `ON_ERROR_STOP`, and then: exact row counts of every `public`/`auth` table equal the source (bracketed by counts before and after the dump; a live source that changed during the dump is retried up to 3 times), a catalog fingerprint (columns, constraints, indexes, RLS flags, policies, triggers, views, functions incl. `SECURITY DEFINER`/`search_path`, enums, and `anon`/`authenticated`/`service_role` table and function privileges) matches, every foreign key in the restored copy has no orphans (including `public` → `auth.users`), and no index is invalid.
5. **Receipt and gate.** Only after all checks pass, a receipt (counts/fingerprint digests, file hashes, no data, no secrets) is written, bound to the GitHub run id/attempt/commit and project, valid for 60 minutes. `db:backup:check --require-backup` and `db:migrate:production` both re-validate it and abort otherwise. Any previous receipt is deleted at the start of each run.
6. **Cleanup.** Dump files are overwritten with zeros, fsynced and deleted in a `finally` block; the workflow's `if: always()` step additionally `shred`s the temp root and deletes the receipt. Nothing is uploaded as an artifact.

Not covered by this automated restore proof: Storage object files, `storage`/`realtime`/other Supabase-managed schemas, extensions that are not available in the stock `postgres:17` image (reported in the receipt as `skippedExtensions`), and passwords for roles (not dumped). Keep `PROJECT_VAULT_ENCRYPTION_KEY` separately (see Golden Rule 5). A restore into a *Supabase* project (rather than plain PostgreSQL) is not exercised.

### If Running on Supabase Free Plan (No Managed Physical Backups) — manual backups

Supabase Free tier does not retain managed physical backups or PITR. The automated gate above is what allows production releases on Free. For an additional manual copy before major migrations:
1. Take an encrypted logical schema + data backup using the official CLI (`supabase db dump`) stored securely outside git (never commit `.sql` data dumps to the repository):
   ```powershell
   npx supabase db dump --remote=<PROJECT_REF> -f backup_schema.sql
   npx supabase db dump --remote=<PROJECT_REF> --data-only -f backup_data.sql
   ```
2. Upgrade to Supabase Pro (+ PITR if RPO < 24h is required) before opening production to external client secrets.

## 3. Recovery Scenarios

### Scenario A: Failed or Partially Applied Migration in Production

Supabase CLI wraps individual migration files in a transaction by default, rolling back cleanly on error. If a manual SQL Editor execution or multi-statement change left partial objects:

1. **Inspect live catalog state first (read-only)**:
   ```powershell
   npm.cmd run db:reconcile
   ```
   Or run `supabase/diagnostics/004_full_migration_reconciliation.sql` read-only in Supabase SQL Editor.
2. **Do not** re-run old migration files blindly. Create a forward-only idempotent repair migration:
   ```powershell
   npm.cmd run db:new-migration -- fix_<description>
   ```
3. Validate, test on staging first, and apply via `npm.cmd run db:migrate:production`.

### Scenario B: Accidental Data Loss / Need Point-in-Time Restore (PITR)

1. Confirm available restore points first:
   ```powershell
   npx supabase backups list --remote=<PROJECT_REF>
   ```
2. Check if PITR is enabled (`pitrEnabled: true`).
3. Put the application into maintenance or pause mutating deployments in Vercel.
4. Restore to the target UTC timestamp (recall DevFlow UI uses `Asia/Dhaka` = `UTC+6`, so subtract 6 hours when converting local incident time to UTC!) via **Supabase Dashboard → Database → Backups** or `npx supabase backups restore --remote=<PROJECT_REF>` (manual operator action only; never automated).
5. After restore completes, verify database integrity immediately:
   ```powershell
   npm.cmd run db:reconcile
   npm.cmd run db:verify -- --env=production --strict-catalog
   ```

### Scenario C: Project Vault Key Compromise or Rotation

1. Generate a new 32-byte key:
   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```
2. Move the previous key into `PROJECT_VAULT_ENCRYPTION_KEYS_JSON` (e.g. `{"v1":"<previous_key>"}`), set `PROJECT_VAULT_ENCRYPTION_KEY_ID=v2`, and set `PROJECT_VAULT_ENCRYPTION_KEY` to the new key in Vercel (Preview & Production) and local `.env.local`.
3. Existing `v1` records remain readable via `PROJECT_VAULT_ENCRYPTION_KEYS_JSON` while new/updated secrets encrypt under `v2` (`encryption_key_id = 'v2'`).
4. Note: `protect_vault_resource_immutable_fields()` enforces that `encryption_key_id` and `encryption_version` match the ciphertext envelope `kid` and `v` and only change when the ciphertext itself is re-encrypted.

### Scenario D: Storage Bucket Policy or File Incident

- Private buckets (`work-attachments`, `workspace-assets`, `project-vault-files`) are non-public (`public = false`).
- If `project-vault-files` Storage policies ever show missing or drifted in `db:verify`, verify the executing database role has permission on `storage.objects` and deploy an additive migration with `DROP POLICY IF EXISTS` + `CREATE POLICY` (never silent `insufficient_privilege` handlers).
