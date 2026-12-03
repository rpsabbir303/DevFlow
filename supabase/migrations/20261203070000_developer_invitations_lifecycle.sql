-- ============================================================================
-- DevFlow Developer Invitation & Account Lifecycle Migration
-- ============================================================================
-- Additive, idempotent migration on top of:
--   - 20261203051500_database_foundation_standardization.sql
--   - 20261203060000_complete_backend_integration.sql
--
-- What this migration does:
--   1. Expands public.profiles.status to ('PENDING', 'ACTIVE', 'INACTIVE', 'CANCELLED')
--      so invited developers remain PENDING until password setup & activation succeed,
--      and cancelled invitations are blocked from all workspace access by is_active() / RLS.
--   2. Updates public.create_profile() so users created via Supabase Auth invite
--      (new.invited_at IS NOT NULL or raw_user_meta_data->>'invited' = 'true')
--      start in 'PENDING' status rather than 'ACTIVE'.
--   3. Hardens public.protect_profile_sensitive_fields() so non-admin clients cannot
--      modify status or joined_on.
--   4. Creates public.developer_invitations for full invitation lifecycle tracking
--      (PENDING, ACCEPTED, EXPIRED, CANCELLED, SUPERSEDED), history, expiry timestamps,
--      and a partial unique index preventing simultaneous PENDING invitations per email.
--   5. Applies RLS and exact least-privilege grants (never GRANT ALL).
--
-- Rollback considerations:
--   - Before rolling back, ensure no profiles have status in ('PENDING', 'CANCELLED').
--   - Drop table public.developer_invitations, restore profiles_status_check to
--     ('ACTIVE', 'INACTIVE'), and restore create_profile() to default 'ACTIVE'.
-- ============================================================================

-- 1. Expand public.profiles.status check constraint safely -------------------
do $$
declare
  constraint_rec record;
begin
  for constraint_rec in
    select conname
    from pg_constraint
    where conrelid = 'public.profiles'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%status%'
  loop
    execute format('alter table public.profiles drop constraint if exists %I', constraint_rec.conname);
  end loop;
end $$;

alter table public.profiles
  add constraint profiles_status_check
  check (status in ('PENDING', 'ACTIVE', 'INACTIVE', 'CANCELLED'));

-- 2. Update public.create_profile() for PENDING invited users ----------------
create or replace function public.create_profile()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  initial_status text;
begin
  if new.invited_at is not null
     or lower(coalesce(new.raw_user_meta_data->>'invited', 'false')) = 'true' then
    initial_status := 'PENDING';
  else
    initial_status := 'ACTIVE';
  end if;

  insert into public.profiles (id, email, full_name, status)
  values (
    new.id,
    lower(coalesce(new.email, '')),
    coalesce(new.raw_user_meta_data->>'full_name', ''),
    initial_status
  )
  on conflict (id) do nothing;
  return new;
end
$$;

revoke all on function public.create_profile() from public, anon, authenticated;

-- 3. Harden public.protect_profile_sensitive_fields() ------------------------
create or replace function public.protect_profile_sensitive_fields()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if new.id is distinct from old.id
      or new.email is distinct from old.email
      or new.created_at is distinct from old.created_at then
      raise exception 'Protected profile identity fields cannot be modified';
    end if;
    if new.role is distinct from old.role then
      raise exception 'Profile role cannot be modified via client API';
    end if;
    if old.role = 'ADMIN' and new.status is distinct from old.status then
      raise exception 'Admin account status cannot be modified via client API';
    end if;
    if not public.is_admin() and (
      new.status is distinct from old.status
      or new.joined_on is distinct from old.joined_on
    ) then
      raise exception 'Only administrators can modify profile status or join date';
    end if;
  end if;
  return new;
end
$$;

revoke all on function public.protect_profile_sensitive_fields() from public, anon, authenticated;

-- 4. Create public.developer_invitations table -------------------------------
create table if not exists public.developer_invitations (
  id uuid primary key default gen_random_uuid(),
  developer_id uuid not null references public.profiles(id) on delete cascade,
  email text not null check (email = lower(email)),
  full_name text not null default '',
  status text not null default 'PENDING'
    check (status in ('PENDING', 'ACCEPTED', 'EXPIRED', 'CANCELLED', 'SUPERSEDED')),
  invited_by uuid references public.profiles(id) on delete set null,
  invited_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours'),
  accepted_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by uuid references public.profiles(id) on delete set null,
  superseded_at timestamptz,
  superseded_by_invitation_id uuid references public.developer_invitations(id) on delete set null,
  created_at timestamptz not null default now(),
  check (expires_at > invited_at)
);

create unique index if not exists idx_developer_invitations_one_pending_per_email
  on public.developer_invitations (lower(email))
  where status = 'PENDING';

create index if not exists idx_developer_invitations_developer_id
  on public.developer_invitations (developer_id, created_at desc);

create index if not exists idx_developer_invitations_status_expires
  on public.developer_invitations (status, expires_at);

-- 5. RLS & least-privilege grants for public.developer_invitations -----------
alter table public.developer_invitations enable row level security;
alter table public.developer_invitations force row level security;

drop policy if exists developer_invitations_admin_select on public.developer_invitations;
create policy developer_invitations_admin_select
  on public.developer_invitations
  for select
  to authenticated
  using (public.is_admin());

revoke all on table public.developer_invitations from public, anon, authenticated;
grant select on table public.developer_invitations to authenticated;

-- Service-role server endpoints orchestrate invitation writes, activation,
-- activity logs, and admin notifications securely on the server.
grant select, insert, update on table public.developer_invitations to service_role;
grant select, update on table public.profiles to service_role;
grant select, insert on table public.activity_logs to service_role;
grant select, insert on table public.notifications to service_role;
