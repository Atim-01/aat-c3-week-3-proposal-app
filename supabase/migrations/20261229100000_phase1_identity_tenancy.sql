-- Phase 1: identity, workspace membership, invitations, and tenant isolation.
-- Apply to a reviewed local/isolated database first. Do not push to hosted Supabase
-- until the owner has reviewed and explicitly approved the migration.

create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

create type public.membership_role as enum ('owner', 'admin', 'manager', 'sales_rep');
create type public.membership_status as enum ('active', 'deactivated');
revoke all on type public.membership_role, public.membership_status from public, anon, authenticated, service_role;
grant usage on type public.membership_role, public.membership_status to authenticated, service_role;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profiles_email_normalized check (email = lower(btrim(email))),
  constraint profiles_full_name_length check (char_length(full_name) <= 120)
);

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  display_name text not null,
  slug text not null unique,
  state text not null default 'active' check (state in ('active', 'archived')),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint organizations_name_length check (char_length(btrim(display_name)) between 2 and 100),
  constraint organizations_slug_format check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);

create table public.memberships (
  org_id uuid not null references public.organizations(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  role public.membership_role not null,
  status public.membership_status not null default 'active',
  joined_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index memberships_user_status_idx on public.memberships (user_id, status, org_id);

create table public.organization_settings (
  org_id uuid primary key references public.organizations(id) on delete restrict,
  currency_default text not null default 'USD' check (currency_default ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete restrict,
  email_normalized text not null,
  requested_role public.membership_role not null check (requested_role <> 'owner'),
  token_hash bytea not null unique,
  invited_by uuid not null references auth.users(id) on delete restrict,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  constraint invitations_email_normalized check (email_normalized = lower(btrim(email_normalized))),
  constraint invitations_lifecycle check (not (accepted_at is not null and revoked_at is not null))
);
create unique index invitations_one_open_per_email
  on public.invitations (org_id, email_normalized)
  where accepted_at is null and revoked_at is null;
create index invitations_org_created_idx on public.invitations (org_id, created_at desc);

create table public.audit_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete restrict,
  actor_id uuid references auth.users(id) on delete set null,
  action text not null,
  resource_type text not null,
  resource_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint audit_events_action_length check (char_length(action) between 1 and 80),
  constraint audit_events_metadata_size check (pg_column_size(metadata) <= 4096)
);
create index audit_events_org_created_idx on public.audit_events (org_id, created_at desc, id desc);

-- Supabase Auth is the sole identity source. Do not trust editable user metadata
-- for role or verification decisions.
create function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    lower(btrim(coalesce(new.email, ''))),
    left(btrim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), 120)
  )
  on conflict (id) do update
    set email = excluded.email,
        full_name = case when public.profiles.full_name = '' then excluded.full_name else public.profiles.full_name end,
        updated_at = now();
  return new;
end;
$$;
revoke all on function public.handle_new_auth_user() from public, anon, authenticated;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_auth_user();
create trigger on_auth_user_email_updated after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function public.handle_new_auth_user();

-- A dedicated project can already have Auth users before this migration.
insert into public.profiles (id, email, full_name)
select u.id, lower(btrim(coalesce(u.email, ''))),
       left(btrim(coalesce(u.raw_user_meta_data ->> 'full_name', '')), 120)
from auth.users as u
on conflict (id) do update
  set email = excluded.email,
      full_name = case when public.profiles.full_name = '' then excluded.full_name else public.profiles.full_name end,
      updated_at = now();

create function private.current_verified_user_id()
returns uuid language sql stable security definer set search_path = ''
as $$
  select u.id from auth.users as u
  where u.id = (select auth.uid()) and u.email_confirmed_at is not null and u.deleted_at is null
$$;

create function private.is_active_member(p_org_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.memberships as m
    where m.org_id = p_org_id and m.user_id = (select auth.uid()) and m.status = 'active'
  )
$$;

create function private.current_role(p_org_id uuid)
returns public.membership_role language sql stable security definer set search_path = ''
as $$
  select m.role from public.memberships as m
  where m.org_id = p_org_id and m.user_id = (select auth.uid()) and m.status = 'active'
$$;

create function private.can_manage_org(p_org_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$ select coalesce(private.current_role(p_org_id) in ('owner', 'admin'), false) $$;

create function private.can_read_profile(p_user_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select (select auth.uid()) = p_user_id or exists (
    select 1 from public.memberships as mine
    join public.memberships as theirs on theirs.org_id = mine.org_id
    where mine.user_id = (select auth.uid()) and mine.status = 'active'
      and theirs.user_id = p_user_id and theirs.status = 'active'
  )
$$;

revoke all on function private.current_verified_user_id() from public, anon, authenticated;
revoke all on function private.is_active_member(uuid) from public, anon;
revoke all on function private.current_role(uuid) from public, anon, authenticated;
revoke all on function private.can_manage_org(uuid) from public, anon;
revoke all on function private.can_read_profile(uuid) from public, anon;
grant execute on function private.is_active_member(uuid) to authenticated;
grant execute on function private.can_manage_org(uuid) to authenticated;
grant execute on function private.can_read_profile(uuid) to authenticated;

create function public.create_organization(p_display_name text)
returns table (organization_id uuid, slug text)
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := private.current_verified_user_id();
  v_name text := btrim(coalesce(p_display_name, ''));
  v_base text;
  v_slug text;
  v_org_id uuid;
begin
  if v_actor is null then raise exception using errcode = '42501', message = 'VERIFIED_EMAIL_REQUIRED'; end if;
  if char_length(v_name) not between 2 and 100 then raise exception using errcode = '22023', message = 'INVALID_ORGANIZATION_NAME'; end if;
  v_base := trim(both '-' from regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'));
  if v_base = '' then v_base := 'workspace'; end if;
  v_slug := left(v_base, 48) || '-' || substr(encode(extensions.gen_random_bytes(6), 'hex'), 1, 12);

  insert into public.organizations (display_name, slug, created_by)
    values (v_name, v_slug, v_actor) returning id into v_org_id;
  insert into public.memberships (org_id, user_id, role, status) values (v_org_id, v_actor, 'owner', 'active');
  insert into public.organization_settings (org_id) values (v_org_id);
  insert into public.audit_events (org_id, actor_id, action, resource_type, resource_id)
    values (v_org_id, v_actor, 'ORGANIZATION_CREATED', 'organization', v_org_id);
  return query select v_org_id, v_slug;
end;
$$;

create function public.create_invitation(p_org_id uuid, p_email text, p_role public.membership_role, p_token_hash text)
returns table (invitation_id uuid, expires_at timestamptz)
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := private.current_verified_user_id();
  v_actor_role public.membership_role;
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_id uuid;
  v_expiry timestamptz := now() + interval '7 days';
begin
  if v_actor is null then raise exception using errcode = '42501', message = 'VERIFIED_EMAIL_REQUIRED'; end if;
  perform 1 from public.organizations as o where o.id = p_org_id and o.state = 'active' for update;
  if not found then raise exception using errcode = '42501', message = 'WORKSPACE_UNAVAILABLE'; end if;
  v_actor_role := private.current_role(p_org_id);
  if v_actor_role not in ('owner', 'admin') then raise exception using errcode = '42501', message = 'FORBIDDEN'; end if;
  if p_role = 'owner' then raise exception using errcode = '42501', message = 'OWNER_INVITATION_NOT_ALLOWED'; end if;
  if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' or char_length(v_email) > 320 then
    raise exception using errcode = '22023', message = 'INVALID_EMAIL';
  end if;
  if exists (
    select 1 from public.memberships as m
    join auth.users as u on u.id = m.user_id
    where m.org_id = p_org_id and m.status = 'active' and lower(u.email) = v_email
  ) then raise exception using errcode = 'P0001', message = 'MEMBER_ALREADY_ACTIVE'; end if;
  if p_token_hash !~ '^[a-f0-9]{64}$' then raise exception using errcode = '22023', message = 'INVALID_INVITATION_TOKEN'; end if;
  update public.invitations as i set revoked_at = now()
    where i.org_id = p_org_id and i.email_normalized = v_email
      and i.accepted_at is null and i.revoked_at is null and i.expires_at <= now();
  insert into public.invitations (org_id, email_normalized, requested_role, token_hash, invited_by, expires_at)
    values (p_org_id, v_email, p_role, decode(p_token_hash, 'hex'), v_actor, v_expiry)
    returning id into v_id;
  insert into public.audit_events (org_id, actor_id, action, resource_type, resource_id, metadata)
    values (p_org_id, v_actor, 'INVITATION_CREATED', 'invitation', v_id, jsonb_build_object('role', p_role));
  return query select v_id, v_expiry;
end;
$$;

create function public.list_team_members(p_org_id uuid)
returns table (user_id uuid, email text, full_name text, role public.membership_role,
               status public.membership_status, joined_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if private.current_verified_user_id() is null or not private.can_manage_org(p_org_id) then
    raise exception using errcode = '42501', message = 'FORBIDDEN';
  end if;
  return query select m.user_id, p.email, p.full_name, m.role, m.status, m.joined_at
    from public.memberships as m join public.profiles as p on p.id = m.user_id
    where m.org_id = p_org_id
    order by case m.role when 'owner' then 0 when 'admin' then 1 when 'manager' then 2 else 3 end, p.full_name, p.email;
end;
$$;

create function public.list_open_invitations(p_org_id uuid)
returns table (invitation_id uuid, email text, role public.membership_role,
               invited_by uuid, expires_at timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if private.current_verified_user_id() is null or not private.can_manage_org(p_org_id) then
    raise exception using errcode = '42501', message = 'FORBIDDEN';
  end if;
  return query select i.id, i.email_normalized, i.requested_role, i.invited_by, i.expires_at, i.created_at
    from public.invitations as i
    where i.org_id = p_org_id and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
    order by i.created_at desc;
end;
$$;

create function public.revoke_invitation(p_org_id uuid, p_invitation_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare v_actor uuid := private.current_verified_user_id();
begin
  if v_actor is null then raise exception using errcode = '42501', message = 'FORBIDDEN'; end if;
  perform 1 from public.organizations as o where o.id = p_org_id and o.state = 'active' for update;
  if not found then raise exception using errcode = '42501', message = 'WORKSPACE_UNAVAILABLE'; end if;
  if not private.can_manage_org(p_org_id) then raise exception using errcode = '42501', message = 'FORBIDDEN'; end if;
  update public.invitations as i set revoked_at = now()
    where i.id = p_invitation_id and i.org_id = p_org_id and i.accepted_at is null and i.revoked_at is null;
  if not found then raise exception using errcode = 'P0001', message = 'INVITATION_UNAVAILABLE'; end if;
  insert into public.audit_events (org_id, actor_id, action, resource_type, resource_id)
    values (p_org_id, v_actor, 'INVITATION_REVOKED', 'invitation', p_invitation_id);
end;
$$;

create function public.accept_invitation(p_token text)
returns table (organization_id uuid, slug text, display_name text)
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := private.current_verified_user_id();
  v_email text;
  v_org_id uuid;
  v_inv public.invitations%rowtype;
  v_org public.organizations%rowtype;
begin
  if v_actor is null then raise exception using errcode = '42501', message = 'VERIFIED_EMAIL_REQUIRED'; end if;
  if p_token is null or char_length(p_token) < 32 or char_length(p_token) > 128 then
    raise exception using errcode = '42501', message = 'INVITATION_UNAVAILABLE';
  end if;
  select lower(u.email) into v_email from auth.users as u
    where u.id = v_actor and u.email_confirmed_at is not null and u.deleted_at is null;
  select i.org_id into v_org_id from public.invitations as i
    where i.token_hash = extensions.digest(convert_to(p_token, 'UTF8'), 'sha256');
  if not found then raise exception using errcode = '42501', message = 'INVITATION_UNAVAILABLE'; end if;
  -- All lifecycle operations lock the organization before invitation rows.
  select o.* into v_org from public.organizations as o where o.id = v_org_id and o.state = 'active' for update;
  if not found then raise exception using errcode = '42501', message = 'INVITATION_UNAVAILABLE'; end if;
  select i.* into v_inv from public.invitations as i
    where i.org_id = v_org_id
      and i.token_hash = extensions.digest(convert_to(p_token, 'UTF8'), 'sha256') for update;
  if not found or v_inv.accepted_at is not null or v_inv.revoked_at is not null or v_inv.expires_at <= now()
      or v_inv.email_normalized <> v_email then
    raise exception using errcode = '42501', message = 'INVITATION_UNAVAILABLE';
  end if;
  if exists (select 1 from public.memberships as m where m.org_id = v_inv.org_id and m.user_id = v_actor) then
    raise exception using errcode = 'P0001', message = 'MEMBERSHIP_ALREADY_EXISTS';
  end if;
  insert into public.memberships (org_id, user_id, role, status)
    values (v_inv.org_id, v_actor, v_inv.requested_role, 'active');
  update public.invitations set accepted_at = now() where id = v_inv.id;
  insert into public.audit_events (org_id, actor_id, action, resource_type, resource_id, metadata)
    values (v_inv.org_id, v_actor, 'INVITATION_ACCEPTED', 'invitation', v_inv.id,
            jsonb_build_object('role', v_inv.requested_role));
  return query select v_org.id, v_org.slug, v_org.display_name;
end;
$$;

create function public.update_member_access(
  p_org_id uuid,
  p_user_id uuid,
  p_new_role public.membership_role,
  p_new_status public.membership_status
)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := private.current_verified_user_id();
  v_actor_role public.membership_role;
  v_target public.memberships%rowtype;
  v_owner_count integer;
begin
  if v_actor is null then raise exception using errcode = '42501', message = 'VERIFIED_EMAIL_REQUIRED'; end if;
  if p_new_role is null and p_new_status is null then
    raise exception using errcode = '22023', message = 'MEMBERSHIP_CHANGE_REQUIRED';
  end if;
  perform 1 from public.organizations as o where o.id = p_org_id and o.state = 'active' for update;
  if not found then raise exception using errcode = '42501', message = 'WORKSPACE_UNAVAILABLE'; end if;
  v_actor_role := private.current_role(p_org_id);
  if v_actor_role not in ('owner', 'admin') then raise exception using errcode = '42501', message = 'FORBIDDEN'; end if;
  select m.* into v_target from public.memberships as m
    where m.org_id = p_org_id and m.user_id = p_user_id for update;
  if not found then raise exception using errcode = 'P0001', message = 'MEMBER_UNAVAILABLE'; end if;
  if v_actor = p_user_id and p_new_role is distinct from v_target.role then
    raise exception using errcode = '42501', message = 'SELF_ROLE_CHANGE_NOT_ALLOWED';
  end if;
  if v_target.role = 'owner' and v_actor_role <> 'owner' then
    raise exception using errcode = '42501', message = 'OWNER_MANAGEMENT_REQUIRES_OWNER';
  end if;
  if p_new_role = 'owner' then
    raise exception using errcode = '42501', message = 'USE_OWNERSHIP_TRANSFER';
  end if;
  if v_target.role = 'owner' and p_new_status = 'deactivated' and v_target.status = 'active' then
    select count(*) into v_owner_count from public.memberships as m
      where m.org_id = p_org_id and m.role = 'owner' and m.status = 'active';
    if v_owner_count <= 1 then raise exception using errcode = 'P0001', message = 'LAST_OWNER_PROTECTED'; end if;
  end if;
  update public.memberships as m
    set role = coalesce(p_new_role, m.role), status = coalesce(p_new_status, m.status), updated_at = now()
    where m.org_id = p_org_id and m.user_id = p_user_id;
  insert into public.audit_events (org_id, actor_id, action, resource_type, resource_id, metadata)
    values (p_org_id, v_actor, 'MEMBER_ACCESS_CHANGED', 'membership', p_user_id,
      jsonb_build_object('old_role', v_target.role, 'new_role', coalesce(p_new_role, v_target.role),
                         'old_status', v_target.status, 'new_status', coalesce(p_new_status, v_target.status)));
end;
$$;

create function public.transfer_ownership(p_org_id uuid, p_new_owner_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := private.current_verified_user_id();
  v_target public.memberships%rowtype;
begin
  if v_actor is null then raise exception using errcode = '42501', message = 'VERIFIED_EMAIL_REQUIRED'; end if;
  perform 1 from public.organizations as o where o.id = p_org_id and o.state = 'active' for update;
  if not found or private.current_role(p_org_id) <> 'owner' then
    raise exception using errcode = '42501', message = 'OWNER_REQUIRED';
  end if;
  select m.* into v_target from public.memberships as m
    where m.org_id = p_org_id and m.user_id = p_new_owner_id and m.status = 'active' for update;
  if not found then raise exception using errcode = 'P0001', message = 'ACTIVE_MEMBER_REQUIRED'; end if;
  if p_new_owner_id = v_actor then return; end if;
  update public.memberships set role = 'admin', updated_at = now()
    where org_id = p_org_id and user_id = v_actor and role = 'owner' and status = 'active';
  update public.memberships set role = 'owner', updated_at = now()
    where org_id = p_org_id and user_id = p_new_owner_id and status = 'active';
  insert into public.audit_events (org_id, actor_id, action, resource_type, resource_id, metadata)
    values (p_org_id, v_actor, 'OWNERSHIP_TRANSFERRED', 'membership', p_new_owner_id,
            jsonb_build_object('previous_owner', v_actor, 'new_owner', p_new_owner_id));
end;
$$;

-- Public RPCs are narrow, actor-bound, and guarded in the database.
revoke all on function public.create_organization(text) from public, anon;
revoke all on function public.create_invitation(uuid, text, public.membership_role, text) from public, anon;
revoke all on function public.list_team_members(uuid) from public, anon;
revoke all on function public.list_open_invitations(uuid) from public, anon;
revoke all on function public.revoke_invitation(uuid, uuid) from public, anon;
revoke all on function public.accept_invitation(text) from public, anon;
revoke all on function public.update_member_access(uuid, uuid, public.membership_role, public.membership_status) from public, anon;
revoke all on function public.transfer_ownership(uuid, uuid) from public, anon;
grant execute on function public.create_organization(text) to authenticated;
grant execute on function public.create_invitation(uuid, text, public.membership_role, text) to authenticated;
grant execute on function public.list_team_members(uuid) to authenticated;
grant execute on function public.list_open_invitations(uuid) to authenticated;
grant execute on function public.revoke_invitation(uuid, uuid) to authenticated;
grant execute on function public.accept_invitation(text) to authenticated;
grant execute on function public.update_member_access(uuid, uuid, public.membership_role, public.membership_status) to authenticated;
grant execute on function public.transfer_ownership(uuid, uuid) to authenticated;

alter table public.profiles enable row level security;
alter table public.organizations enable row level security;
alter table public.memberships enable row level security;
alter table public.organization_settings enable row level security;
alter table public.invitations enable row level security;
alter table public.audit_events enable row level security;

revoke all on table public.profiles, public.organizations, public.memberships,
  public.organization_settings, public.invitations, public.audit_events from anon, authenticated;
grant select on table public.profiles, public.organizations, public.memberships,
  public.organization_settings, public.audit_events to authenticated;

create policy profiles_read_authorized on public.profiles
  for select to authenticated using (private.can_read_profile(id));
create policy organizations_read_member on public.organizations
  for select to authenticated using (state = 'active' and private.is_active_member(id));
create policy memberships_read_self_or_manager on public.memberships
  for select to authenticated
  using (private.is_active_member(org_id) and (user_id = (select auth.uid()) or private.can_manage_org(org_id)));
create policy organization_settings_read_member on public.organization_settings
  for select to authenticated using (private.is_active_member(org_id));
create policy audit_events_read_owner_admin on public.audit_events
  for select to authenticated using (private.can_manage_org(org_id));

-- Invitations have no direct table access. Hashes and lifecycle are exposed only
-- through guarded RPCs, and raw invite tokens are never stored or logged.

alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public;


