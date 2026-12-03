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
   - All quality gates above
   - `npm run db:backup:check -- --env=production`
   - `npm run db:migrate:production` (validates non-destructive -> checks reconciled baseline -> `--dry-run` -> `supabase db push` -> `db:verify --env=production --strict-catalog`)
   - Vercel Production deployment **after** database verification succeeds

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

### B. GitHub Actions Repository / Environment Secrets

Configure under **GitHub Repository → Settings → Environments (`staging`, `production`) & Secrets**:

| Secret Name | Scope | Purpose |
|---|---|---|
| `SUPABASE_ACCESS_TOKEN` | Repo / Env | Supabase Personal Access Token (`sbp_...`) for CLI & read-only catalog/backup verification |
| `SUPABASE_PROJECT_REF` | `production` | Production 20-char Supabase project reference ID |
| `SUPABASE_DB_PASSWORD` | `production` | Production Postgres password for `supabase db push` |
| `NEXT_PUBLIC_SUPABASE_URL` | `production` | Production Supabase URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `production` | Production Supabase anon/publishable key |
| `SUPABASE_SERVICE_ROLE_KEY` | `production` | Production service role key (used by verification probes only) |
| `PROJECT_VAULT_ENCRYPTION_KEY` | `production` | Production Vault AES-256-GCM key |
| `SUPABASE_STAGING_PROJECT_REF` | `staging` | Staging Supabase project reference ID |
| `SUPABASE_STAGING_DB_PASSWORD` | `staging` | Staging Postgres password |
| `SUPABASE_STAGING_URL` | `staging` | Staging Supabase URL |
| `SUPABASE_STAGING_ANON_KEY` | `staging` | Staging anon key |
| `SUPABASE_STAGING_SERVICE_ROLE_KEY` | `staging` | Staging service role key |
| `STAGING_PROJECT_VAULT_ENCRYPTION_KEY` | `staging` | Separate non-production AES-256-GCM key for staging |
| `VERCEL_TOKEN` | Optional | Enables explicit post-migration Vercel deploy from GitHub Actions |
| `VERCEL_ORG_ID` | Optional | Vercel organization/team ID |
| `VERCEL_PROJECT_ID` | Optional | Vercel project ID |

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
npm.cmd run db:migrate:production

# Standard app verification
npm.cmd run typecheck
npm.cmd run lint
npm.cmd test
```
