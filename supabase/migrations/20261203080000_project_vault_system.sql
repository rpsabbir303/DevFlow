-- ============================================================================
-- DevFlow Project Vault & Resource Management Migration
-- ============================================================================
-- Additive, idempotent migration on top of:
--   - 20261203051500_database_foundation_standardization.sql
--   - 20261203060000_complete_backend_integration.sql
--   - 20261203070000_developer_invitations_lifecycle.sql
--
-- What this migration creates/hardens:
--   1. public.project_members (explicit project team membership + backfill from
--      task_assignments + sync trigger so active project members have access
--      even when they have zero tasks assigned).
--   2. public.can_access_project(uuid) helper explicitly gated on public.is_active()
--      (denying inactive Admins and inactive Developers while preserving active
--      Admin access to all projects and active project member access), plus
--      updated projects_dev_read / clients_dev_read policies.
--   3. Reusable public.set_updated_at() trigger function attached to all four
--      mutable vault resource tables.
--   4. Hardened public.protect_vault_resource_immutable_fields() trigger
--      blocking unauthorized modification of id, project_id, created_by,
--      uploaded_by, storage_path, created_at, and encryption metadata, while
--      validating AES-256-GCM envelope integrity inline.
--   5. Five normalized tables:
--        - public.project_credentials
--        - public.project_environment_variables
--        - public.project_documents
--        - public.project_links
--        - public.project_resource_activity (append-only)
--   6. Private Storage bucket 'project-vault-files' with fail-loud Storage RLS
--      policies (no silent exception swallowing) and uploader ownership checks
--      against public.project_documents on DELETE.
--   7. FORCE ROW LEVEL SECURITY and exact least-privilege grants (never GRANT ALL).
--
-- Rollback considerations:
--   - Drop triggers, Storage policies, table policies, tables
--     (project_resource_activity, project_links, project_documents,
--     project_environment_variables, project_credentials, project_members),
--     and helper functions; restore prior projects_dev_read and clients_dev_read.
-- ============================================================================

-- 1. Project team membership model -------------------------------------------
create table if not exists public.project_members (
  project_id uuid not null references public.projects(id) on delete cascade,
  developer_id uuid not null references public.profiles(id) on delete cascade,
  added_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (project_id, developer_id)
);

create index if not exists idx_project_members_developer_id
  on public.project_members (developer_id);

-- Idempotent backfill from existing task assignments so current project
-- contributors are automatically represented in public.project_members.
insert into public.project_members (project_id, developer_id)
select distinct t.project_id, ta.developer_id
from public.task_assignments ta
join public.tasks t on t.id = ta.task_id
on conflict (project_id, developer_id) do nothing;

-- Keep project_members synchronized when a developer is assigned a task.
create or replace function public.sync_task_assignment_to_project_member()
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

  if v_project_id is not null then
    insert into public.project_members (project_id, developer_id)
    values (v_project_id, new.developer_id)
    on conflict (project_id, developer_id) do nothing;
  end if;

  return new;
end
$$;

revoke all on function public.sync_task_assignment_to_project_member() from public, anon, authenticated;

drop trigger if exists trg_task_assignments_sync_project_member on public.task_assignments;
create trigger trg_task_assignments_sync_project_member
  after insert on public.task_assignments
  for each row execute procedure public.sync_task_assignment_to_project_member();

-- 2. Project access helper & project/client read policy alignment ------------
-- Explicitly requires public.is_active() at the top level so inactive Admins
-- and inactive Developers are always denied, while active Admins retain access
-- to all projects and active project team members gain access even without tasks.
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
      or exists (
        select 1
        from public.tasks t
        join public.task_assignments ta on ta.task_id = t.id
        where t.project_id = p_project_id
          and ta.developer_id = auth.uid()
      )
    );
$$;

revoke all on function public.can_access_project(uuid) from public, anon;
grant execute on function public.can_access_project(uuid) to authenticated;

-- Allow active project team members (even without tasks) to read their projects
-- and parent client metadata.
drop policy if exists projects_dev_read on public.projects;
create policy projects_dev_read on public.projects
  for select to authenticated
  using (public.can_access_project(id));

drop policy if exists clients_dev_read on public.clients;
create policy clients_dev_read on public.clients
  for select to authenticated
  using (
    public.is_active()
    and exists (
      select 1
      from public.projects p
      where p.client_id = clients.id
        and public.can_access_project(p.id)
    )
  );

-- 3. Reusable updated_at trigger & immutable/encryption protection trigger ---
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

revoke all on function public.set_updated_at() from public, anon, authenticated;

create or replace function public.protect_vault_resource_immutable_fields()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_payload jsonb;
  v_version integer;
  v_key_id text;
begin
  -- Validate AES-256-GCM envelope integrity inline on INSERT and UPDATE
  -- (inline avoids calling an extra helper function under SECURITY INVOKER).
  if tg_table_name = 'project_credentials' then
    v_payload := new.encrypted_payload;
    v_version := new.encryption_version;
    v_key_id := new.encryption_key_id;
    if v_payload is null
      or jsonb_typeof(v_payload) <> 'object'
      or v_payload->>'alg' <> 'aes-256-gcm'
      or coalesce(v_payload->>'v', '') !~ '^[0-9]+$'
      or (v_payload->>'v')::integer <> v_version
      or coalesce(v_payload->>'kid', '') = ''
      or v_payload->>'kid' <> v_key_id
      or coalesce(v_payload->>'iv', '') = ''
      or coalesce(v_payload->>'tag', '') = ''
      or coalesce(v_payload->>'ct', '') = '' then
      raise exception 'Invalid AES-256-GCM encrypted credential payload or mismatched encryption metadata';
    end if;
  elsif tg_table_name = 'project_environment_variables' then
    if new.is_secret then
      v_payload := new.encrypted_value;
      v_version := new.encryption_version;
      v_key_id := new.encryption_key_id;
      if v_payload is null
        or jsonb_typeof(v_payload) <> 'object'
        or v_payload->>'alg' <> 'aes-256-gcm'
        or coalesce(v_payload->>'v', '') !~ '^[0-9]+$'
        or (v_payload->>'v')::integer <> v_version
        or coalesce(v_payload->>'kid', '') = ''
        or v_payload->>'kid' <> v_key_id
        or coalesce(v_payload->>'iv', '') = ''
        or coalesce(v_payload->>'tag', '') = ''
        or coalesce(v_payload->>'ct', '') = '' then
        raise exception 'Invalid AES-256-GCM encrypted environment variable payload or mismatched encryption metadata';
      end if;
    else
      if new.encryption_version is not null or new.encryption_key_id is not null then
        raise exception 'Non-secret environment variables must not carry encryption metadata';
      end if;
    end if;
  end if;

  if tg_op = 'UPDATE' then
    if new.id is distinct from old.id
      or new.project_id is distinct from old.project_id
      or new.created_at is distinct from old.created_at then
      raise exception 'Immutable vault resource identity fields (id, project_id, created_at) cannot be modified';
    end if;

    if tg_table_name in ('project_credentials', 'project_environment_variables', 'project_links') then
      if new.created_by is distinct from old.created_by then
        raise exception 'Resource ownership field created_by cannot be modified';
      end if;
    end if;

    if tg_table_name = 'project_documents' then
      if new.uploaded_by is distinct from old.uploaded_by
        or new.storage_path is distinct from old.storage_path
        or new.file_name is distinct from old.file_name
        or new.size_bytes is distinct from old.size_bytes
        or new.content_type is distinct from old.content_type then
        raise exception 'Document ownership and storage metadata (uploaded_by, storage_path, file_name, size_bytes, content_type) cannot be modified';
      end if;
    end if;

    if tg_table_name = 'project_credentials' then
      if new.encrypted_payload is not distinct from old.encrypted_payload
        and (
          new.encryption_version is distinct from old.encryption_version
          or new.encryption_key_id is distinct from old.encryption_key_id
        ) then
        raise exception 'Encryption metadata cannot be modified without re-encrypting the credential payload';
      end if;
    end if;

    if tg_table_name = 'project_environment_variables' then
      if new.encrypted_value is not distinct from old.encrypted_value
        and (
          new.encryption_version is distinct from old.encryption_version
          or new.encryption_key_id is distinct from old.encryption_key_id
        ) then
        raise exception 'Encryption metadata cannot be modified without re-encrypting the variable value';
      end if;
    end if;
  end if;

  return new;
end
$$;

revoke all on function public.protect_vault_resource_immutable_fields() from public, anon, authenticated;

-- 4. public.project_credentials ----------------------------------------------
create table if not exists public.project_credentials (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null,
  category text not null,
  account_url text check (account_url is null or account_url ~* '^https?://'),
  notes text,
  tags text[] not null default '{}',
  encrypted_payload jsonb not null,
  secret_field_names text[] not null default '{}',
  encryption_version integer not null default 1 check (encryption_version >= 1),
  encryption_key_id text not null default 'v1',
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_project_credentials_project_updated
  on public.project_credentials (project_id, updated_at desc);
create index if not exists idx_project_credentials_project_category
  on public.project_credentials (project_id, category);

-- 5. public.project_environment_variables ------------------------------------
create table if not exists public.project_environment_variables (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  environment text not null,
  env_key text not null check (env_key ~ '^[A-Za-z_][A-Za-z0-9_]*$'),
  plain_value text,
  encrypted_value jsonb,
  is_secret boolean not null default true,
  description text,
  encryption_version integer check (encryption_version is null or encryption_version >= 1),
  encryption_key_id text,
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, environment, env_key),
  constraint project_env_vars_secret_storage_check check (
    (is_secret = true and plain_value is null and encrypted_value is not null)
    or (is_secret = false and encrypted_value is null)
  )
);

create index if not exists idx_project_env_vars_project_env
  on public.project_environment_variables (project_id, environment, updated_at desc);

-- 6. public.project_documents ------------------------------------------------
create table if not exists public.project_documents (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null,
  category text not null,
  description text,
  tags text[] not null default '{}',
  storage_path text not null unique,
  file_name text not null,
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 26214400),
  content_type text not null,
  uploaded_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_project_documents_project_updated
  on public.project_documents (project_id, updated_at desc);
create index if not exists idx_project_documents_project_category
  on public.project_documents (project_id, category);

-- 7. public.project_links ----------------------------------------------------
create table if not exists public.project_links (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null,
  url text not null check (url ~* '^https?://'),
  category text not null,
  description text,
  tags text[] not null default '{}',
  created_by uuid references public.profiles(id) on delete set null,
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_project_links_project_updated
  on public.project_links (project_id, updated_at desc);
create index if not exists idx_project_links_project_category
  on public.project_links (project_id, category);

-- 8. public.project_resource_activity ----------------------------------------
create table if not exists public.project_resource_activity (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  actor_id uuid references public.profiles(id) on delete set null,
  resource_type text not null check (resource_type in ('CREDENTIAL', 'ENV_VAR', 'DOCUMENT', 'LINK')),
  resource_id uuid,
  action text not null,
  metadata jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_project_resource_activity_project_created
  on public.project_resource_activity (project_id, created_at desc);

-- 9. Attach immutability and updated_at triggers to all 4 mutable tables -----
drop trigger if exists trg_a_project_credentials_protect on public.project_credentials;
create trigger trg_a_project_credentials_protect
  before insert or update on public.project_credentials
  for each row execute procedure public.protect_vault_resource_immutable_fields();

drop trigger if exists trg_z_project_credentials_set_updated_at on public.project_credentials;
create trigger trg_z_project_credentials_set_updated_at
  before update on public.project_credentials
  for each row execute procedure public.set_updated_at();

drop trigger if exists trg_a_project_env_vars_protect on public.project_environment_variables;
create trigger trg_a_project_env_vars_protect
  before insert or update on public.project_environment_variables
  for each row execute procedure public.protect_vault_resource_immutable_fields();

drop trigger if exists trg_z_project_env_vars_set_updated_at on public.project_environment_variables;
create trigger trg_z_project_env_vars_set_updated_at
  before update on public.project_environment_variables
  for each row execute procedure public.set_updated_at();

drop trigger if exists trg_a_project_documents_protect on public.project_documents;
create trigger trg_a_project_documents_protect
  before insert or update on public.project_documents
  for each row execute procedure public.protect_vault_resource_immutable_fields();

drop trigger if exists trg_z_project_documents_set_updated_at on public.project_documents;
create trigger trg_z_project_documents_set_updated_at
  before update on public.project_documents
  for each row execute procedure public.set_updated_at();

drop trigger if exists trg_a_project_links_protect on public.project_links;
create trigger trg_a_project_links_protect
  before insert or update on public.project_links
  for each row execute procedure public.protect_vault_resource_immutable_fields();

drop trigger if exists trg_z_project_links_set_updated_at on public.project_links;
create trigger trg_z_project_links_set_updated_at
  before update on public.project_links
  for each row execute procedure public.set_updated_at();

-- 10. Row Level Security policies (ENABLE + FORCE on every table) ------------
alter table public.project_members enable row level security;
alter table public.project_members force row level security;

alter table public.project_credentials enable row level security;
alter table public.project_credentials force row level security;

alter table public.project_environment_variables enable row level security;
alter table public.project_environment_variables force row level security;

alter table public.project_documents enable row level security;
alter table public.project_documents force row level security;

alter table public.project_links enable row level security;
alter table public.project_links force row level security;

alter table public.project_resource_activity enable row level security;
alter table public.project_resource_activity force row level security;

-- project_members policies
drop policy if exists project_members_admin on public.project_members;
create policy project_members_admin on public.project_members
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists project_members_dev_read on public.project_members;
create policy project_members_dev_read on public.project_members
  for select to authenticated
  using (public.is_active() and developer_id = auth.uid());

-- project_credentials policies
drop policy if exists project_credentials_select on public.project_credentials;
create policy project_credentials_select on public.project_credentials
  for select to authenticated
  using (public.can_access_project(project_id));

drop policy if exists project_credentials_insert on public.project_credentials;
create policy project_credentials_insert on public.project_credentials
  for insert to authenticated
  with check (
    public.can_access_project(project_id)
    and created_by = auth.uid()
    and updated_by = auth.uid()
  );

drop policy if exists project_credentials_update on public.project_credentials;
create policy project_credentials_update on public.project_credentials
  for update to authenticated
  using (public.can_access_project(project_id))
  with check (
    public.can_access_project(project_id)
    and updated_by = auth.uid()
  );

drop policy if exists project_credentials_delete on public.project_credentials;
create policy project_credentials_delete on public.project_credentials
  for delete to authenticated
  using (
    public.is_active()
    and (
      public.is_admin()
      or (public.can_access_project(project_id) and created_by = auth.uid())
    )
  );

-- project_environment_variables policies (with DB-level Production secret guard)
drop policy if exists project_env_vars_select on public.project_environment_variables;
create policy project_env_vars_select on public.project_environment_variables
  for select to authenticated
  using (public.can_access_project(project_id));

drop policy if exists project_env_vars_insert on public.project_environment_variables;
create policy project_env_vars_insert on public.project_environment_variables
  for insert to authenticated
  with check (
    public.can_access_project(project_id)
    and created_by = auth.uid()
    and updated_by = auth.uid()
    and (
      public.is_admin()
      or not (is_secret and lower(trim(environment)) in ('production', 'prod'))
    )
  );

drop policy if exists project_env_vars_update on public.project_environment_variables;
create policy project_env_vars_update on public.project_environment_variables
  for update to authenticated
  using (
    public.can_access_project(project_id)
    and (
      public.is_admin()
      or not (is_secret and lower(trim(environment)) in ('production', 'prod'))
    )
  )
  with check (
    public.can_access_project(project_id)
    and updated_by = auth.uid()
    and (
      public.is_admin()
      or not (is_secret and lower(trim(environment)) in ('production', 'prod'))
    )
  );

drop policy if exists project_env_vars_delete on public.project_environment_variables;
create policy project_env_vars_delete on public.project_environment_variables
  for delete to authenticated
  using (
    public.is_active()
    and (
      public.is_admin()
      or (
        public.can_access_project(project_id)
        and created_by = auth.uid()
        and not (is_secret and lower(trim(environment)) in ('production', 'prod'))
      )
    )
  );

-- project_documents policies
drop policy if exists project_documents_select on public.project_documents;
create policy project_documents_select on public.project_documents
  for select to authenticated
  using (public.can_access_project(project_id));

drop policy if exists project_documents_insert on public.project_documents;
create policy project_documents_insert on public.project_documents
  for insert to authenticated
  with check (
    public.can_access_project(project_id)
    and uploaded_by = auth.uid()
    and updated_by = auth.uid()
  );

drop policy if exists project_documents_update on public.project_documents;
create policy project_documents_update on public.project_documents
  for update to authenticated
  using (public.can_access_project(project_id))
  with check (
    public.can_access_project(project_id)
    and updated_by = auth.uid()
  );

drop policy if exists project_documents_delete on public.project_documents;
create policy project_documents_delete on public.project_documents
  for delete to authenticated
  using (
    public.is_active()
    and (
      public.is_admin()
      or (public.can_access_project(project_id) and uploaded_by = auth.uid())
    )
  );

-- project_links policies
drop policy if exists project_links_select on public.project_links;
create policy project_links_select on public.project_links
  for select to authenticated
  using (public.can_access_project(project_id));

drop policy if exists project_links_insert on public.project_links;
create policy project_links_insert on public.project_links
  for insert to authenticated
  with check (
    public.can_access_project(project_id)
    and created_by = auth.uid()
    and updated_by = auth.uid()
  );

drop policy if exists project_links_update on public.project_links;
create policy project_links_update on public.project_links
  for update to authenticated
  using (public.can_access_project(project_id))
  with check (
    public.can_access_project(project_id)
    and updated_by = auth.uid()
  );

drop policy if exists project_links_delete on public.project_links;
create policy project_links_delete on public.project_links
  for delete to authenticated
  using (
    public.is_active()
    and (
      public.is_admin()
      or (public.can_access_project(project_id) and created_by = auth.uid())
    )
  );

-- project_resource_activity policies (append-only; no UPDATE or DELETE)
drop policy if exists project_resource_activity_select on public.project_resource_activity;
create policy project_resource_activity_select on public.project_resource_activity
  for select to authenticated
  using (public.can_access_project(project_id));

drop policy if exists project_resource_activity_insert on public.project_resource_activity;
create policy project_resource_activity_insert on public.project_resource_activity
  for insert to authenticated
  with check (public.can_access_project(project_id) and actor_id = auth.uid());

-- 11. Exact least-privilege grants (never GRANT ALL) -------------------------
revoke all on table public.project_members from public, anon, authenticated;
revoke all on table public.project_credentials from public, anon, authenticated;
revoke all on table public.project_environment_variables from public, anon, authenticated;
revoke all on table public.project_documents from public, anon, authenticated;
revoke all on table public.project_links from public, anon, authenticated;
revoke all on table public.project_resource_activity from public, anon, authenticated;

grant select, insert, delete on table public.project_members to authenticated;
grant select, insert, update, delete on table public.project_credentials to authenticated;
grant select, insert, update, delete on table public.project_environment_variables to authenticated;
grant select, insert, update, delete on table public.project_documents to authenticated;
grant select, insert, update, delete on table public.project_links to authenticated;
grant select, insert on table public.project_resource_activity to authenticated;

grant select on table public.project_members to service_role;
grant select on table public.project_credentials to service_role;
grant select on table public.project_environment_variables to service_role;
grant select on table public.project_documents to service_role;
grant select on table public.project_links to service_role;
grant select, insert on table public.project_resource_activity to service_role;

-- 12. Private Supabase Storage bucket & fail-loud RLS policies ---------------
-- NOTE: Storage policies are intentionally NOT wrapped in an exception handler.
-- If the executing SQL role lacks privilege on storage.objects, the migration
-- must fail loudly so a partially secured bucket is never marked successful.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'project-vault-files',
  'project-vault-files',
  false,
  26214400,
  array[
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/csv',
    'text/plain',
    'text/markdown',
    'application/json',
    'application/zip',
    'image/png',
    'image/jpeg',
    'image/svg+xml'
  ]
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists project_vault_files_select on storage.objects;
create policy project_vault_files_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'project-vault-files'
    and (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    and public.can_access_project(((storage.foldername(name))[1])::uuid)
  );

drop policy if exists project_vault_files_insert on storage.objects;
create policy project_vault_files_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'project-vault-files'
    and (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    and public.can_access_project(((storage.foldername(name))[1])::uuid)
  );

-- Active Admin can delete any project file; active Developers can delete ONLY
-- files they uploaded, verified against public.project_documents(project_id, storage_path, uploaded_by).
drop policy if exists project_vault_files_delete on storage.objects;
create policy project_vault_files_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'project-vault-files'
    and (storage.foldername(name))[1] ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    and public.is_active()
    and (
      public.is_admin()
      or (
        public.can_access_project(((storage.foldername(name))[1])::uuid)
        and exists (
          select 1
          from public.project_documents d
          where d.project_id = ((storage.foldername(name))[1])::uuid
            and d.storage_path = name
            and d.uploaded_by = auth.uid()
        )
      )
    )
  );
