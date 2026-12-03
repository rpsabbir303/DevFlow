# DevFlow

DevFlow is a Next.js frontend for managing a small development agency. The repository was created from an empty workspace; the requested `/docs` source documents were not present. The supplied request is the only specification available, so business rules in those missing documents could not be reconciled.

## Run locally

```powershell
Copy-Item .env.example .env.local
npm.cmd install
npm.cmd run dev
```

Fill in the empty values in `.env.local`. See [Supabase credentials](#supabase-credentials) for the exact dashboard value that belongs in each variable.

For a **visual-only** preview without Supabase, set `NEXT_PUBLIC_DEMO_MODE=true` and leave the Supabase URL blank. The UI displays a `DEMO DATA` banner. This mode has no authentication and cannot save data. Do not enable it on a deployed instance.

## Supabase credentials

`.env.local` is already created and is listed in `.gitignore`. Enter the values yourself; do not commit that file. `.env.example` contains the same names with empty placeholders only.

Open the Supabase dashboard for this project:

1. **Project URL** — click **Connect** at the top of the Supabase project. Copy **Project URL**. It has the form `https://<project-ref>.supabase.co`, with nothing after the host. Paste it into `NEXT_PUBLIC_SUPABASE_URL`. Do not paste the REST endpoint from Integrations → Data API; that value ends in `/rest/v1/` and makes sign-in request an invalid path.
2. **Publishable key** — Project Settings → API Keys → Publishable key. Paste it into `NEXT_PUBLIC_SUPABASE_ANON_KEY`. The dashboard calls this the Publishable key; the application variable keeps the name `NEXT_PUBLIC_SUPABASE_ANON_KEY` because that is what the current client code reads.
3. **Secret key** — Project Settings → API Keys → Secret key (shown in older dashboards as the `service_role` key). Paste it into `SUPABASE_SERVICE_ROLE_KEY`. This key bypasses Row Level Security and is used only by the server-side developer invitation route. It must remain server-side only. Never put it in a `NEXT_PUBLIC_` variable, client code, logs, or `.env.example`.

`DATABASE_URL` and `DIRECT_URL` are not used. This project has no Prisma schema and connects through the Supabase client instead.

Restart `npm.cmd run dev` after saving `.env.local` so Next.js loads the new values. Leave `NEXT_PUBLIC_DEMO_MODE=false` once the URL and Publishable key are set.

## Supabase setup

1. Create a Supabase project and enable Email authentication. Disable public sign-up in Auth settings. In Authentication → URL Configuration set **Site URL** to the production URL (`https://devflow-eight-umber.vercel.app`) and add these **Redirect URLs**: `https://devflow-eight-umber.vercel.app/accept-invitation`, `https://devflow-eight-umber.vercel.app/reset-password`, and (for local development only) `http://localhost:3000/accept-invitation` and `http://localhost:3000/reset-password`. Set `NEXT_PUBLIC_SITE_URL` to the production URL in Vercel (Production + Preview); leave it unset locally. Set Authentication → Email → "Email OTP expiration" to 86400 so invitation links last as long as the 24h app invitation. Preview deployment URLs are intentionally **not** allowlisted: invitations and password resets always point at the canonical production URL.
2. Apply the pending migrations under `supabase/migrations/` in chronological order via Supabase CLI (`npx supabase db push`) or once in Supabase SQL Editor:
   - [supabase/migrations/20261203051500_database_foundation_standardization.sql](supabase/migrations/20261203051500_database_foundation_standardization.sql) (baseline foundation standardization)
   - [supabase/migrations/20261203060000_complete_backend_integration.sql](supabase/migrations/20261203060000_complete_backend_integration.sql) (self-profile edits, settings editing, evidence attachments, task reassignment/lifecycle, timer discard, report item links, and audit triggers)
   ([supabase/schema.sql](supabase/schema.sql) remains the initial baseline reference.)
3. Create the initial Admin from your terminal with `npm.cmd run admin:bootstrap` (see [Initial Admin account](#initial-admin-account)). You do not need to create the user in the Supabase dashboard.
4. Invite developers from `/admin/developers/new`, after setting the server-only service role key. Their profile is created by the Auth trigger with the `DEVELOPER` role. The application does not expose public registration or a browser path to grant Admin.
5. Private Storage buckets (`work-attachments` and `workspace-assets`) are defined with `public = false` and path-scoped RLS policies so submitted evidence is never public.

## Database permission matrix

The application always queries PostgreSQL as the signed-in user's JWT (`authenticated` role) via `supabaseServer()` and never uses `SUPABASE_SERVICE_ROLE_KEY` to bypass user RLS. The `anon` role has **zero** privileges on all 15 tables and RPCs.

| Table | `authenticated` SQL grants | Admin access (RLS) | Developer access (RLS, requires `is_active()`) | Protected fields & notes |
| --- | --- | --- | --- | --- |
| `profiles` | `SELECT`, `UPDATE (full_name, phone, job_title, skills, avatar_path, joined_on, status)` | Read all; update `DEVELOPER` rows or own active profile | Read own profile; active developers update own `full_name`, `phone`, `job_title`, `skills`, `avatar_path` | `role`, `id`, `email`, `created_at` blocked by column grants + trigger; `status`/`joined_on` blocked for non-admins; Admin `status` protected by RLS & trigger |
| `clients` | `SELECT`, `INSERT`, `UPDATE` | Read, create, edit, archive (`status = ARCHIVED`) | Read only clients of assigned tasks | No `DELETE` |
| `projects` | `SELECT`, `INSERT`, `UPDATE` | Read, create, edit, archive (`status = CANCELLED`) | Read only projects with assigned tasks | No `DELETE` |
| `tasks` | `SELECT`, `UPDATE` | Read, edit, move statuses (`INSERT` revoked; uses `create_task` RPC) | Read assigned tasks; start via `developer_update_task_status` RPC | Creation via `create_task(jsonb)`; reassignment via `update_task_assignments(uuid, uuid[])` |
| `task_assignments` | `SELECT` | Read all | Read own assignments only | Written only inside `create_task` and `update_task_assignments` RPCs |
| `submissions` | `SELECT`, `INSERT`, `UPDATE` | Read and update review decision/feedback | Read own; insert `PENDING_VERIFICATION` for assigned task | Embed `profiles!submissions_developer_id_fkey`; review fields null on insert |
| `completed_work` | `SELECT`, `INSERT`, `UPDATE` | Read and update review decision/feedback | Read own; insert `PENDING_VERIFICATION` | Embed `profiles!completed_work_developer_id_fkey`; trigger validates project-client link |
| `time_entries` | `SELECT`, `INSERT` | Read all | Read own; insert `MANUAL` for assigned tasks | Immutable (`no_overlapping_time` exclusion constraint; no `UPDATE`/`DELETE`) |
| `active_timers` | `SELECT` | Denied | Read own active timer | State transitions (`START`/`PAUSE`/`RESUME`/`STOP`/`SAVE`/`DISCARD`) run only inside `timer_action` RPC |
| `notifications` | `SELECT`, `UPDATE (read_at)` | Read own; update `read_at` | Read own; update `read_at` | Column-level `UPDATE (read_at)` blocks altering content or `user_id` |
| `activity_logs` | `SELECT` | Read all | Denied | Written exclusively by `SECURITY DEFINER` triggers and RPCs |
| `reports` | `SELECT` | Read all (`INSERT` revoked) | Denied | Created exclusively via `generate_monthly_report` RPC |
| `report_items` | `SELECT` | Read all (`INSERT` revoked) | Denied | Populated automatically inside `generate_monthly_report` RPC |
| `attachments` | `SELECT`, `INSERT`, `DELETE` | Read and delete all | Read own; insert/delete own `PENDING_VERIFICATION` evidence under `<uid>/` | RLS enforces exclusive parent ownership, pending status on delete, and `<uid>/` storage prefix |
| `company_settings` | `SELECT`, `INSERT`, `UPDATE` | Read and manage singleton (`id = true`) configuration & branding | Read-only when active | Edits protected by `company_admin` RLS policy |

### RPCs and Storage buckets

- **`public.create_task(jsonb)`** (`SECURITY DEFINER`, `SET search_path = public`): `EXECUTE` for `authenticated` (`ADMIN` enforced inside function).
- **`public.update_task_assignments(uuid, uuid[])`** (`SECURITY DEFINER`, `SET search_path = public`): `EXECUTE` for `authenticated` (`ADMIN` enforced inside function).
- **`public.developer_update_task_status(uuid, text)`** (`SECURITY DEFINER`, `SET search_path = public`): `EXECUTE` for `authenticated` (active assigned `DEVELOPER` enforced inside function; `IN_PROGRESS` only).
- **`public.generate_monthly_report(uuid, text, text)`** (`SECURITY DEFINER`, `SET search_path = public`): `EXECUTE` for `authenticated` (`ADMIN` enforced inside function).
- **`public.timer_action(text, uuid, text)`** (`SECURITY DEFINER`, `SET search_path = public`): `EXECUTE` for `authenticated` (active `DEVELOPER` enforced inside function; supports `START`, `PAUSE`, `RESUME`, `STOP`, `SAVE`, `DISCARD`). On `SAVE`, `duration_minutes` records active working time only (excluding pauses), `paused_seconds` records paused intervals inside `[started_at, ended_at]`, and `ended_at` records the last active session boundary: the actual `STOP` timestamp for `RUNNING -> STOPPED`, or the previous `PAUSE` timestamp for `PAUSED -> STOPPED`.
- **Private buckets (`public = false`)**: `work-attachments` (10 MiB; evidence scoped to `<auth.uid()>/...` for developers, full read/delete for Admins) and `workspace-assets` (2 MiB; `branding/` managed by Admins, `avatars/<auth.uid()>/` managed by active users).

## Supabase CLI migration workflow

DevFlow uses timestamped migrations under `supabase/migrations/` configured by `supabase/config.toml`.

### Initial setup or linking an existing remote project

```powershell
npx supabase login
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase db push --dry-run
npx supabase db push
```

If your hosted SQL role lacks ownership on `storage.objects`, the consolidated migration logs a non-fatal `NOTICE` and commits all `public` schema, RLS, function, and privilege changes; you can then configure the `work-attachments` and `workspace-assets` policies in **Supabase Dashboard → Storage → Policies**.

### Adding a future feature migration

Every database change must ship with its schema, constraints/indexes, RLS policies, least-privilege `GRANT`/`REVOKE` statements, fixed `search_path` functions, and contract tests together:

1. Generate a timestamped migration from the template:
   ```powershell
   npm.cmd run db:new-migration -- add_feature_name
   ```
2. Fill in all four sections of the generated file under `supabase/migrations/`:
   - Tables, explicit FK constraint names (if multiple FKs point to the same target), and indexes.
   - Functions/triggers with `SET search_path = public` and explicit `REVOKE ALL` / `GRANT EXECUTE`.
   - `ENABLE ROW LEVEL SECURITY` and role-separated `ADMIN` / active `DEVELOPER` policies.
   - Explicit `REVOKE` + least-privilege table/column `GRANT`s (never `GRANT ALL` and never grant to `anon` or `PUBLIC`).
3. Update `src/lib/supabase/permissions-matrix.ts`, use explicit `!constraint_name` hints in `src/lib/repository.ts` for any multi-FK embeds, and update the matrix table above.
4. Validate locally before pushing:
   ```powershell
   npm.cmd run db:check
   npm.cmd run typecheck
   npm.cmd run lint
   npm.cmd test
   ```
5. Review with `npx supabase db push --dry-run` and apply via `npx supabase db push`.

## Initial Admin account

The first Admin is created once, from a terminal on a trusted machine. There is no public bootstrap endpoint, no registration route, and no "first user becomes Admin" trigger. Every new Auth user starts as `DEVELOPER` through the existing `on_auth_user_created` trigger, and only this script raises one account to `ADMIN`.

Requirements: Node 22.18 or newer, `supabase/schema.sql` applied (the `profiles` table and the trigger), and `.env.local` containing `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`. Disable public sign-ups in Supabase Auth before running it.

```powershell
npm.cmd run admin:bootstrap
```

The command asks for the full name, email, and a hidden password (12 to 72 characters, mixing at least three character types). Then it:

1. checks `public.profiles` and stops if an **active Admin already exists**;
2. stops if the email is already registered in Auth or in `profiles`; it never promotes an existing account;
3. creates the Auth user with the email confirmed, through the Supabase Admin API;
4. verifies that the trigger created the `profiles` row, and stops without promoting if it did not;
5. re-checks that no other Admin appeared, then updates only that user's profile to `ADMIN` and `ACTIVE`;
6. re-reads the profile and confirms exactly one active Admin, that user.

The Secret key is read only inside this script and is never printed. The password is typed with echo disabled and is not stored anywhere. The script does not change the database schema. If a required object is missing, it stops and says so. It never deletes users.

### Subsequent accounts

- **Developers**: an Admin invites them at `/admin/developers/new`. The server route uses the Secret key, creates a `DEVELOPER`, and sends the invitation email.
- **Deactivate or reactivate a developer**: use the status control on `/admin/developers/[id]`.
- **Additional Admins**: not supported by the application or by this script, by design. Adding one is a reviewed, manual database operation.
- **Forgotten Admin password**: use **Forgot password?** on `/login`.

### Recovering from a failed or partial bootstrap

The script prints the error code and the steps for that failure. In every case no account is deleted automatically.

- `ACTIVE_ADMIN_EXISTS`: sign in with that Admin. Do not run the script again.
- `EMAIL_EXISTS`: choose another email, or promote that account yourself as described below.
- `SCHEMA_MISSING`: nothing was created. Apply `supabase/schema.sql` through your approved migration process, then run the command again.
- `AUTH_CREATE_FAILED` with "Database error": a trigger on `auth.users` failed and Supabase rolled the user back. Confirm in **Authentication → Users** that no account exists, repair the trigger, and run the command again.
- `PROFILE_MISSING`: the Auth user exists (its ID is printed) but has no profile, so it cannot sign in. Repair the `on_auth_user_created` trigger, delete that unused user in **Authentication → Users**, and run the command again.
- `PROMOTION_FAILED` or `VERIFICATION_FAILED`: the user exists as a `DEVELOPER` or in an unverified state. Check the profile in the dashboard, then use the SQL below with that user's ID.

### Promoting an existing account

Use this only for an account you have checked yourself. Run it in the Supabase SQL Editor, replacing the placeholder with the verified user ID. The guard makes it a no-op when an active Admin already exists:

```sql
update public.profiles
set role = 'ADMIN', status = 'ACTIVE'
where id = 'REPLACE_WITH_VERIFIED_USER_UUID'
  and not exists (select 1 from public.profiles where role = 'ADMIN' and status = 'ACTIVE');
```

## Route inventory

Auth: `/login`, `/forgot-password`, `/reset-password`, `/unauthorized`, 404.

Admin: `/admin/dashboard`, `/admin/clients`, `/admin/clients/new`, `/admin/clients/[id]`, `/admin/projects`, `/admin/projects/new`, `/admin/projects/[id]`, `/admin/developers`, `/admin/developers/new`, `/admin/developers/[id]`, `/admin/tasks`, `/admin/tasks/new`, `/admin/tasks/[id]`, `/admin/task-board`, `/admin/verifications`, `/admin/verifications/[id]`, `/admin/work-history`, `/admin/reports`, `/admin/reports/new`, `/admin/reports/[id]`, `/admin/analytics`, `/admin/notifications`, `/admin/activity-logs`, `/admin/settings`, `/admin/settings/company`, `/admin/settings/profile`.

Developer: `/developer/dashboard`, `/developer/my-tasks`, `/developer/my-tasks/[id]`, `/developer/submit-work`, `/developer/add-completed-work`, `/developer/my-submissions`, `/developer/my-submissions/[id]`, `/developer/time-tracking`, `/developer/revisions`, `/developer/notifications`, `/developer/profile`.

Routes use catch-all App Router files under each role, with server-side role checks in their parent layouts. Database RLS further limits row access.

## Feature completion

- [x] Responsive shell, sidebar, breadcrumbs, unread notification badge, avatar header, loading and error states
- [x] Supabase SSR session integration; login, password reset, logout, protected role layouts
- [x] Explicit visual demo mode with separate sample repository
- [x] Admin and developer route rendering; listings, search, status filters, sorting, pagination, relational details
- [x] Dashboard metrics, Developer hours/notifications overview, and Admin analytics (completion rate, project progress, developer workload, overdue tasks)
- [x] Client, project, and task create/edit forms with Zod validation, project archiving, and project progress calculation
- [x] Admin developer invitation (duplicate check), activation/deactivation, and developer profile/skills editor
- [x] Full task lifecycle controls: interactive Kanban Task Board (drag-and-drop + dropdown), task reassignment RPC, developer "Start task" transition, and automatic submission/review task status updates
- [x] Work submission, self-reported work, revision resubmissions (preserving history), and private evidence attachment uploads/downloads/deletion
- [x] Admin verification center with evidence preview/download, review decisions, and duplicate review protection
- [x] Notification center with live unread count, read state, and database triggers
- [x] Comprehensive `activity_logs` triggers across clients, projects, tasks, profiles, reports, submissions, and company settings
- [x] Automatic server-persisted timer (`START`/`PAUSE`/`RESUME`/`STOP`/`SAVE`/`DISCARD`) and manual time tracking (`Asia/Dhaka` display, overlap constraint handling)
- [x] Monthly report snapshots (`report_items` linkage, project & developer summaries, company branding logo/title/signature/footer, and PDF export)
- [x] Admin company/branding settings editing, Admin & Developer self-profile editing with avatar upload and in-app password change
- [x] Automated unit, database contract/RBAC, storage validation, and mocked API integration tests
- [ ] Live Supabase execution of `20261203060000_complete_backend_integration.sql` and end-to-end live verification (pending user push/approval)

## Checks

```powershell
npm.cmd run db:check
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run build
npm.cmd test
```

On this Windows host the native Next.js SWC module could not load. The successful build used the installed WebAssembly fallback:

```powershell
$env:NEXT_TEST_WASM_DIR=(Resolve-Path 'node_modules/@next/swc-wasm-nodejs').Path
npm.cmd run build
```

`Asia/Dhaka` is the intended business timezone. Dates are currently passed through in ISO form; reporting and timer logic still need timezone-specific handling.
