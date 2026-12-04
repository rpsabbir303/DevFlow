# DevFlow Production Deployment & Secrets Guide

## 1. End-to-End CI/CD Pipeline

DevFlow uses GitHub Actions + Supabase CLI + Vercel:

1. **Pull Request / Feature Branch** (`.github/workflows/ci-and-staging.yml`):
   - `npm run db:validate` (blocks destructive SQL, missing RLS/`FORCE RLS`, `GRANT ALL`, `anon` grants, missing `search_path`, and silent Storage failures)
   - `npm run typecheck`
   - `npm run lint`
   - `npm run test` (unit, RBAC, Vault AES-256-GCM, invitation lifecycle, and automation guardrail tests)
   - `npm run build`
2. **Staging Branch (`staging`)**:
   - All quality gates above
   - `npm run db:migrate:staging` (validate -> reconciliation check -> `--dry-run` -> `supabase db push` -> `db:verify --env=staging --strict-catalog`)
   - `npm run db:types -- --env=staging --check`
   - Optional Vercel Preview deployment
3. **Production Branch (`main`)** (`.github/workflows/production-deploy.yml`):
   - Pushes run quality gates only; they cannot migrate or deploy.
   - A manual `workflow_dispatch` on `main` defaults to a dry run. The production job uses the `production` GitHub Environment; configure required reviewers in repository settings before any release.
   - Every dispatch (including the default dry run) first takes a **read-only logical backup** of Production (`pg_dump`, `public` + `auth`, plus role definitions), restores it into an isolated, loopback-only PostgreSQL 17 service container, and verifies row counts, a catalog/RLS/privilege fingerprint, foreign-key integrity and index validity (`npm run db:backup:logical`). Only then is a run-bound receipt written; `db:backup:check` and `db:migrate:production` refuse to continue without it. There is no manual checkbox or status-flag bypass, and Supabase managed backup/PITR status is informational only. Production is never restored into or modified. See `docs/DATABASE_RECOVERY.md`.
   - The approved full run additionally requires reconciled migration history, a successful migration dry run, live verification, and all Vercel deployment credentials before it can apply migrations and deploy.
   - `vercel.json` disables automatic Git deployments. Verify this setting in Vercel and use the approved workflow's explicit CLI deployment only.

Before the Project Tasks release, inspect index name/definition conflicts and build the indexes in `supabase/manual/project_task_read_indexes_concurrent.sql` **one statement at a time in autocommit mode**, first on staging. The transactional `20261204100000` migration verifies that both indexes are valid and correctly defined; it does not build them. Confirm a recoverable backup before the approved production index build. Never run `CREATE INDEX CONCURRENTLY` inside `supabase db push`.

Destructive SQL (`DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, `DELETE FROM`, `DISABLE RLS`, unpaired `DROP POLICY`) is **always blocked on normal pushes**. It can only run via manual `workflow_dispatch` with explicit confirmation (`allow_destructive=true`) and GitHub Environment protection.

## 2. Required Environment Variables & Where to Configure Them

Never print, commit, or share secret values.

### A. Vercel Environment Variables (Preview & Production)

| Variable Name | Visibility | Purpose |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Public | `https://<project-ref>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public | Supabase Publishable / anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | **Server Secret** | Server-side Admin Auth invitation & orphan storage cleanup only |
| `PROJECT_VAULT_ENCRYPTION_KEY` | **Server Secret** | 32-byte AES-256-GCM key (`64` hex chars or base64). **Required for Project Vault secrets; routes fail closed if missing.** |
| `PROJECT_VAULT_ENCRYPTION_KEY_ID` | Server | Active key version identifier (default `v1`) |
| `PROJECT_VAULT_ENCRYPTION_KEYS_JSON` | **Server Secret** | Optional JSON map of retired key IDs during key rotation |
| `NEXT_PUBLIC_DEMO_MODE` | Public | Must be `false` in staging & production |

### B. GitHub Actions secrets and environments

Create the `production` and `staging` environments at **Repository Settings → Environments**. Add environment secrets inside the matching environment. A shared `SUPABASE_ACCESS_TOKEN` can instead be added at **Repository Settings → Secrets and variables → Actions → Repository secrets**. Repository secrets are available to both jobs; environment secrets are available only to jobs that declare that environment and take precedence over repository secrets with the same name. Use environment secrets for project-specific credentials so staging cannot inherit production credentials by accident. The names below exactly match the `${{ secrets.NAME }}` references in the workflows.

| Production job (`environment: production`) | GitHub scope | Use |
|---|---|---|
| `SUPABASE_ACCESS_TOKEN` | `production` Environment or shared Repository secret | Supabase CLI and backup/catalog checks. **Explicitly checked.** |
| `SUPABASE_PROJECT_REF` | `production` Environment secret | Production project reference. **Explicitly checked.** |
| `NEXT_PUBLIC_SUPABASE_URL` | `production` Environment secret | Production project URL. **Explicitly checked.** |
| `SUPABASE_DB_PASSWORD` | `production` Environment secret | Migration authentication when required by the CLI. |
| `DEVFLOW_BACKUP_DB_HOST` | `production` Environment secret | Hostname only (no scheme/port/user/password) of the project's IPv4-compatible **Session Pooler**, e.g. `aws-N-<region>.pooler.supabase.com`. Copy it from Supabase Dashboard → Connect → Session pooler. Required by the logical backup gate; the workflow fails early if it is missing or not a `*.pooler.supabase.com` host. Optional overrides: `DEVFLOW_BACKUP_DB_PORT` (default `5432`) and `DEVFLOW_BACKUP_DB_USER` (default `postgres.<project-ref>`). |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `production` Environment secret | Production verification probes. |
| `SUPABASE_SERVICE_ROLE_KEY` | `production` Environment secret | Production verification probes. |
| `PROJECT_VAULT_ENCRYPTION_KEY` | `production` Environment secret | Vault configuration verification; use the production key. |

`Check production secrets availability` fails if **any** of `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF`, or `NEXT_PUBLIC_SUPABASE_URL` is empty. Configure those three exact names in GitHub Settings to resolve that failure. The remaining entries are also referenced by the job; the first gate does not validate them all, so a later step can still fail if its required credential is absent. The backup check, migration safety checks, and live verification remain required.

| Staging job (`environment: staging`) | GitHub scope | Use |
|---|---|---|
| `SUPABASE_ACCESS_TOKEN` | `staging` Environment or shared Repository secret | Supabase CLI. Remote staging migration is skipped when this or the staging project ref is empty. |
| `SUPABASE_STAGING_PROJECT_REF` | `staging` Environment secret | Staging project reference; controls the remote migration gate. |
| `SUPABASE_STAGING_DB_PASSWORD` | `staging` Environment secret | Staging migration authentication when required by the CLI. |
| `SUPABASE_STAGING_URL` | `staging` Environment secret | Staging project URL for verification. |
| `SUPABASE_STAGING_ANON_KEY` | `staging` Environment secret | Staging verification probes. |
| `SUPABASE_STAGING_SERVICE_ROLE_KEY` | `staging` Environment secret | Staging verification probes. |
| `STAGING_PROJECT_VAULT_ENCRYPTION_KEY` | `staging` Environment secret | Separate staging Vault key; mapped to `PROJECT_VAULT_ENCRYPTION_KEY` inside the job. |

The staging job runs only on pushes to `staging`, after quality gates pass. Pull requests run quality gates without entering either GitHub Environment or reading these secrets. The workflow checks only `SUPABASE_ACCESS_TOKEN` and `SUPABASE_STAGING_PROJECT_REF` before deciding whether to run remote staging migration and type verification. Configure all staging entries for the full remote pipeline; a skipped step does not mean the staging database was verified.

| Vercel CLI deployment secret | GitHub scope | Use |
|---|---|---|
| `VERCEL_TOKEN` | `production` and/or `staging` Environment, or shared Repository secret | Enables explicit Production or Preview deployment from that job. |
| `VERCEL_ORG_ID` | Same scope as the token for each enabled job | Vercel team/account ID for noninteractive CLI project linking. |
| `VERCEL_PROJECT_ID` | Same scope as the token for each enabled job | Vercel project ID for noninteractive CLI project linking. |

For GitHub Actions Vercel deployment, configure **all three** Vercel secrets together in the applicable environment. The Production deployment runs only after database migration and live verification succeed, and only when `VERCEL_TOKEN` is present and `dry_run_only` is false. Without `VERCEL_TOKEN`, the workflow explicitly leaves deployment to Vercel Git integration or a manual deploy. Vercel application variables in section A are configured separately in the Vercel Dashboard; GitHub Actions secrets do not populate them automatically.

## 3. One-Time Setup Checklist

1. **Local `.env.local`**:
   - Ensure `PROJECT_VAULT_ENCRYPTION_KEY` is generated and added to `.env.local`:
     ```powershell
     node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
     ```
2. **Vercel Dashboard**:
   - Add `PROJECT_VAULT_ENCRYPTION_KEY` (and `PROJECT_VAULT_ENCRYPTION_KEY_ID=v1`) to Vercel Production & Preview environment variables.
   - Confirm `NEXT_PUBLIC_DEMO_MODE=false` and Supabase Auth Redirect URLs include your production `/reset-password` and `/accept-invitation` URLs, with **Public Signups disabled**.
3. **Supabase CLI Link & Reconciliation**:
   ```powershell
   npx supabase login
   npx supabase link --project-ref <YOUR_PROJECT_REF>
   npm.cmd run db:reconcile
   ```
   Mark verified baseline versions (`20261203051500`, `20261203060000`, `20261203070000`, `20261203080000`) as `applied` via `npx supabase migration repair --status applied <VERSION> --remote` **only after** `db:reconcile` confirms zero catalog failures.
   Then generate up-to-date TypeScript schema types:
   ```powershell
   npm.cmd run db:types
   ```
4. **GitHub Repository & Staging Branch**:
   - Initialize/push git repository to GitHub (`main` + `staging` branches).
   - Create a dedicated non-production Supabase Staging project for `staging` branch testing (recommended; do not share production credentials with staging).
   - Add GitHub Environment secrets above and enable branch protection on `main` requiring `quality-and-security-gates` to pass.

## 4. Normal Future Developer / Codex Commands

```powershell
# Start a new feature schema change
npm.cmd run db:new-migration -- add_feature_name

# Validate migration safety & RLS/grant rules locally
npm.cmd run db:validate

# Check live REST/Storage, CLI link & migration history
npm.cmd run db:status

# Run full static + mocked + live security/schema test suite
npm.cmd run db:test

# Generate updated TypeScript database types
npm.cmd run db:types

# Preview and apply staging / production migrations safely
npm.cmd run db:migrate:staging
# Production is released through the approved manual GitHub Actions workflow.

# Standard app verification
npm.cmd run typecheck
npm.cmd run lint
npm.cmd test
```
