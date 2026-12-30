-- Phase 2: tenant-scoped clients, proposals, draft revisions, fenced edit leases,
-- and private supporting files. Additive to the approved Phase 1 identity schema.
create type public.proposal_status as enum ('draft', 'archived');
revoke all on type public.proposal_status from public, anon, authenticated, service_role;
grant usage on type public.proposal_status to authenticated;

create table public.clients (
  org_id uuid not null references public.organizations(id) on delete restrict,
  id uuid not null default extensions.gen_random_uuid(),
  company_name text not null,
  contact_name text not null,
  contact_email text not null default '',
  industry text not null default '',
  created_by uuid not null references auth.users(id) on delete restrict,
  archived_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (org_id, id),
  constraint clients_company_name_length check (char_length(btrim(company_name)) between 2 and 160),
  constraint clients_contact_name_length check (char_length(btrim(contact_name)) between 1 and 120),
  constraint clients_contact_email check (contact_email = '' or (contact_email = lower(btrim(contact_email)) and contact_email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')),
  constraint clients_industry_length check (char_length(industry) <= 120)
);
create index clients_org_company_idx on public.clients (org_id, lower(company_name)) where archived_at is null;

create table public.proposals (
  org_id uuid not null references public.organizations(id) on delete restrict,
  id uuid not null default extensions.gen_random_uuid(),
  client_id uuid not null,
  title text not null,
  status public.proposal_status not null default 'draft',
  owner_id uuid not null references auth.users(id) on delete restrict,
  created_by uuid not null references auth.users(id) on delete restrict,
  owner_epoch bigint not null default 1 check (owner_epoch > 0),
  current_version_id uuid not null,
  archived_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (org_id, id),
  foreign key (org_id, client_id) references public.clients(org_id, id) on delete restrict,
  foreign key (org_id, owner_id) references public.memberships(org_id, user_id) on delete restrict,
  constraint proposals_title_length check (char_length(btrim(title)) between 2 and 180),
  constraint proposals_owner_membership_check check (owner_id is not null)
);
create index proposals_org_updated_idx on public.proposals (org_id, updated_at desc, id desc) where archived_at is null;
create index proposals_org_owner_idx on public.proposals (org_id, owner_id, updated_at desc) where archived_at is null;
create index proposals_org_client_idx on public.proposals (org_id, client_id, updated_at desc);

create table public.proposal_versions (
  org_id uuid not null,
  proposal_id uuid not null,
  id uuid not null default extensions.gen_random_uuid(),
  version_no integer not null check (version_no > 0),
  revision bigint not null default 0 check (revision >= 0),
  intake jsonb not null default '{}'::jsonb,
  commercial jsonb not null default '{"kind":"tbd","currency":"USD","items":[]}'::jsonb,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (org_id, proposal_id, id),
  unique (org_id, proposal_id, version_no),
  foreign key (org_id, proposal_id) references public.proposals(org_id, id) on delete restrict,
  constraint proposal_intake_object check (jsonb_typeof(intake) = 'object' and pg_column_size(intake) <= 262144),
  constraint proposal_commercial_object check (jsonb_typeof(commercial) = 'object' and pg_column_size(commercial) <= 32768)
);
alter table public.proposals add constraint proposals_current_version_fk
  foreign key (org_id, id, current_version_id)
  references public.proposal_versions(org_id, proposal_id, id)
  deferrable initially deferred;

create table public.proposal_contributors (
  org_id uuid not null,
  proposal_id uuid not null,
  user_id uuid not null references auth.users(id) on delete restrict,
  first_contributed_at timestamptz not null default clock_timestamp(),
  last_contributed_at timestamptz not null default clock_timestamp(),
  primary key (org_id, proposal_id, user_id),
  foreign key (org_id, proposal_id) references public.proposals(org_id, id) on delete restrict,
  foreign key (org_id, user_id) references public.memberships(org_id, user_id) on delete restrict
);

create table public.draft_edit_leases (
  org_id uuid not null,
  proposal_id uuid not null,
  version_id uuid not null,
  holder_id uuid not null references auth.users(id) on delete restrict,
  client_instance_id uuid not null,
  token_hash bytea not null,
  fence bigint not null check (fence > 0),
  owner_epoch bigint not null check (owner_epoch > 0),
  acquired_at timestamptz not null,
  renewed_at timestamptz not null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  primary key (org_id, proposal_id, version_id),
  foreign key (org_id, proposal_id, version_id) references public.proposal_versions(org_id, proposal_id, id) on delete restrict,
  foreign key (org_id, proposal_id) references public.proposals(org_id, id) on delete restrict,
  constraint draft_lease_expiry check (expires_at > acquired_at),
  constraint draft_lease_token_hash check (octet_length(token_hash) = 32)
);
create index draft_edit_leases_expiry_idx on public.draft_edit_leases (expires_at) where revoked_at is null;

create table public.supporting_files (
  org_id uuid not null,
  proposal_id uuid not null,
  version_id uuid not null,
  id uuid not null default extensions.gen_random_uuid(),
  object_path text not null unique,
  original_name text not null,
  mime_type text not null,
  byte_size bigint not null check (byte_size between 1 and 10485760),
  sha256 bytea not null check (octet_length(sha256) = 32),
  state text not null default 'reserved' check (state in ('reserved', 'ready', 'failed', 'removing')),
  extracted_text text,
  extraction_error text,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (org_id, proposal_id, version_id, id),
  foreign key (org_id, proposal_id, version_id) references public.proposal_versions(org_id, proposal_id, id) on delete restrict,
  constraint supporting_files_name_length check (char_length(original_name) between 1 and 255),
  constraint supporting_files_mime check (mime_type in ('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document','text/plain','text/markdown')),
  constraint supporting_files_extraction_bound check (extracted_text is null or octet_length(extracted_text) <= 262144)
);
create index supporting_files_proposal_idx on public.supporting_files (org_id, proposal_id, created_at desc);

alter table public.clients enable row level security;
alter table public.proposals enable row level security;
alter table public.proposal_versions enable row level security;
alter table public.proposal_contributors enable row level security;
alter table public.draft_edit_leases enable row level security;
alter table public.supporting_files enable row level security;
revoke all on public.clients, public.proposals, public.proposal_versions,
  public.proposal_contributors, public.draft_edit_leases, public.supporting_files
  from public, anon, authenticated;
grant select on public.clients, public.proposals, public.proposal_versions,
  public.proposal_contributors, public.supporting_files to authenticated;

create policy clients_read_member on public.clients for select to authenticated
using (private.is_active_member(org_id) and (private.current_role(org_id) in ('owner','admin','manager') or exists (
  select 1 from public.proposals p where p.org_id = clients.org_id and p.client_id = clients.id and p.owner_id = (select auth.uid())
)));
create policy proposals_read_member on public.proposals for select to authenticated
using (private.is_active_member(org_id) and (private.current_role(org_id) in ('owner','admin','manager') or owner_id = (select auth.uid()) or created_by = (select auth.uid())));
create policy proposal_versions_read_member on public.proposal_versions for select to authenticated
using (private.is_active_member(org_id) and exists (
  select 1 from public.proposals p where p.org_id = proposal_versions.org_id and p.id = proposal_versions.proposal_id
    and (private.current_role(p.org_id) in ('owner','admin','manager') or p.owner_id = (select auth.uid()) or p.created_by = (select auth.uid()))
));
create policy contributors_read_member on public.proposal_contributors for select to authenticated
using (private.is_active_member(org_id) and exists (
  select 1 from public.proposals p where p.org_id = proposal_contributors.org_id and p.id = proposal_contributors.proposal_id
    and (private.current_role(p.org_id) in ('owner','admin','manager') or p.owner_id = (select auth.uid()) or p.created_by = (select auth.uid()))
));
create policy supporting_files_read_member on public.supporting_files for select to authenticated
using (private.is_active_member(org_id) and exists (
  select 1 from public.proposals p where p.org_id = supporting_files.org_id and p.id = supporting_files.proposal_id
    and (private.current_role(p.org_id) in ('owner','admin','manager') or p.owner_id = (select auth.uid()) or p.created_by = (select auth.uid()))
));
-- No policy is created for leases: all lease state is private and exposed as a guarded DTO.

create or replace function private.can_edit_draft(p_org_id uuid, p_proposal_id uuid, p_version_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.proposals p
    join public.proposal_versions v on v.org_id = p.org_id and v.proposal_id = p.id and v.id = p.current_version_id
    where p.org_id = p_org_id and p.id = p_proposal_id and v.id = p_version_id
      and p.status = 'draft' and p.archived_at is null and p.owner_id = (select auth.uid())
      and private.is_active_member(p.org_id) and private.current_verified_user_id() = (select auth.uid())
  )
$$;
revoke all on function private.can_edit_draft(uuid,uuid,uuid) from public, anon;
grant execute on function private.can_edit_draft(uuid,uuid,uuid) to authenticated;
grant execute on function private.current_role(uuid) to authenticated;

create function public.create_client(p_org_id uuid, p_company_name text, p_contact_name text, p_contact_email text, p_industry text default '')
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := private.current_verified_user_id(); v_id uuid;
begin
  if v_actor is null or not private.is_active_member(p_org_id) then raise exception 'forbidden' using errcode='42501'; end if;
  if char_length(btrim(p_company_name)) not between 2 and 160 or char_length(btrim(p_contact_name)) not between 1 and 120
    or char_length(coalesce(p_industry,'')) > 120 or (coalesce(p_contact_email,'') <> '' and lower(btrim(p_contact_email)) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then
    raise exception 'invalid client details' using errcode='22023';
  end if;
  insert into public.clients(org_id,company_name,contact_name,contact_email,industry,created_by)
  values(p_org_id,btrim(p_company_name),btrim(p_contact_name),lower(btrim(coalesce(p_contact_email,''))),btrim(coalesce(p_industry,'')),v_actor)
  returning id into v_id;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id) values(p_org_id,v_actor,'CLIENT_CREATED','client',v_id);
  return v_id;
end $$;

create function public.create_proposal(p_org_id uuid, p_client_id uuid, p_title text, p_intake jsonb, p_commercial jsonb)
returns table(proposal_id uuid, version_id uuid) language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := private.current_verified_user_id(); v_proposal uuid := extensions.gen_random_uuid(); v_version uuid := extensions.gen_random_uuid();
begin
  if v_actor is null or not private.is_active_member(p_org_id) then raise exception 'forbidden' using errcode='42501'; end if;
  if char_length(btrim(p_title)) not between 2 and 180 or jsonb_typeof(p_intake) <> 'object' or pg_column_size(p_intake)>262144
     or jsonb_typeof(p_commercial) <> 'object' or pg_column_size(p_commercial)>32768 then raise exception 'invalid proposal details' using errcode='22023'; end if;
  if not exists(select 1 from public.clients c where c.org_id=p_org_id and c.id=p_client_id and c.archived_at is null
    and (private.current_role(p_org_id) in ('owner','admin','manager') or c.created_by=v_actor or exists(select 1 from public.proposals prior where prior.org_id=c.org_id and prior.client_id=c.id and prior.owner_id=v_actor))) then raise exception 'client unavailable' using errcode='P0002'; end if;
  insert into public.proposals(org_id,id,client_id,title,owner_id,created_by,current_version_id) values(p_org_id,v_proposal,p_client_id,btrim(p_title),v_actor,v_actor,v_version);
  insert into public.proposal_versions(org_id,proposal_id,id,version_no,revision,intake,commercial,created_by) values(p_org_id,v_proposal,v_version,1,0,p_intake,p_commercial,v_actor);
  insert into public.proposal_contributors(org_id,proposal_id,user_id) values(p_org_id,v_proposal,v_actor);
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id) values(p_org_id,v_actor,'PROPOSAL_CREATED','proposal',v_proposal);
  return query select v_proposal,v_version;
end $$;

create function public.acquire_draft_lease(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_client_instance_id uuid,p_token_hash_hex text,p_takeover boolean default false)
returns table(acquired boolean, fence bigint, owner_epoch bigint, revision bigint, expires_at timestamptz, read_only_reason text)
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id(); v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype; v_l public.draft_edit_leases%rowtype; v_now timestamptz:=clock_timestamp(); v_fence bigint;
begin
  if v_actor is null or not private.is_active_member(p_org_id) then raise exception 'forbidden' using errcode='42501'; end if;
  if p_token_hash_hex !~ '^[0-9a-f]{64}$' then raise exception 'invalid lock token' using errcode='22023'; end if;
  select * into v_p from public.proposals where org_id=p_org_id and id=p_proposal_id for update;
  if not found then raise exception 'proposal unavailable' using errcode='P0002'; end if;
  select * into v_v from public.proposal_versions where org_id=p_org_id and proposal_id=p_proposal_id and id=p_version_id for update;
  if v_p.owner_id<>v_actor or v_p.status<>'draft' or v_p.archived_at is not null or v_p.current_version_id<>p_version_id then
    return query select false,null::bigint,v_p.owner_epoch,v_v.revision,null::timestamptz,'not-assigned-owner-or-not-current-draft'; return;
  end if;
  select * into v_l from public.draft_edit_leases where org_id=p_org_id and proposal_id=p_proposal_id and version_id=p_version_id for update;
  if found and v_l.revoked_at is null and v_l.expires_at>v_now and (v_l.holder_id<>v_actor or v_l.client_instance_id<>p_client_instance_id) and not p_takeover then
    return query select false,null::bigint,v_p.owner_epoch,v_v.revision,v_l.expires_at,'locked-by-another-session'; return;
  end if;
  if found and v_l.revoked_at is null and v_l.expires_at>v_now and v_l.holder_id=v_actor and v_l.client_instance_id=p_client_instance_id and not p_takeover then
    if encode(v_l.token_hash,'hex')<>p_token_hash_hex then raise exception 'invalid lock credential' using errcode='42501'; end if;
    return query select true,v_l.fence,v_l.owner_epoch,v_v.revision,v_l.expires_at,null::text; return;
  end if;
  v_fence:=coalesce(v_l.fence,0)+1;
  insert into public.draft_edit_leases(org_id,proposal_id,version_id,holder_id,client_instance_id,token_hash,fence,owner_epoch,acquired_at,renewed_at,expires_at,revoked_at)
  values(p_org_id,p_proposal_id,p_version_id,v_actor,p_client_instance_id,decode(p_token_hash_hex,'hex'),v_fence,v_p.owner_epoch,v_now,v_now,v_now+interval '120 seconds',null)
  on conflict(org_id,proposal_id,version_id) do update set holder_id=excluded.holder_id,client_instance_id=excluded.client_instance_id,token_hash=excluded.token_hash,
    fence=excluded.fence,owner_epoch=excluded.owner_epoch,acquired_at=excluded.acquired_at,renewed_at=excluded.renewed_at,expires_at=excluded.expires_at,revoked_at=null;
  return query select true,v_fence,v_p.owner_epoch,v_v.revision,v_now+interval '120 seconds',null::text;
end $$;

create function public.heartbeat_draft_lease(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_client_instance_id uuid,p_token_hash_hex text,p_fence bigint,p_owner_epoch bigint,p_idle_seconds integer)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz:=clock_timestamp(); v_expires timestamptz;
begin
  if p_idle_seconds<0 or p_idle_seconds>=300 then raise exception 'inactive editor must stop renewing' using errcode='42501'; end if;
  perform 1 from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id and p.owner_id=(select auth.uid()) and p.owner_epoch=p_owner_epoch and p.current_version_id=p_version_id and p.status='draft' and p.archived_at is null and private.is_active_member(p.org_id) and private.current_verified_user_id()=(select auth.uid()) for update;
  if not found then raise exception 'draft is no longer editable' using errcode='42501'; end if;
  update public.draft_edit_leases l set renewed_at=v_now,expires_at=v_now+interval '120 seconds'
    where l.org_id=p_org_id and l.proposal_id=p_proposal_id and l.version_id=p_version_id and l.holder_id=(select auth.uid()) and l.client_instance_id=p_client_instance_id
      and l.token_hash=decode(p_token_hash_hex,'hex') and l.fence=p_fence and l.owner_epoch=p_owner_epoch and l.revoked_at is null and l.expires_at>v_now
    returning l.expires_at into v_expires;
  if v_expires is null then raise exception 'editing lease expired or replaced' using errcode='40001'; end if;
  return v_expires;
end $$;

create function public.release_draft_lease(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_client_instance_id uuid,p_token_hash_hex text,p_fence bigint)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  update public.draft_edit_leases set revoked_at=clock_timestamp(),expires_at=clock_timestamp()
   where org_id=p_org_id and proposal_id=p_proposal_id and version_id=p_version_id and holder_id=(select auth.uid()) and client_instance_id=p_client_instance_id
     and token_hash=decode(p_token_hash_hex,'hex') and fence=p_fence and revoked_at is null;
  get diagnostics v_count=row_count; return v_count=1;
end $$;

create function public.save_draft(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_client_instance_id uuid,p_token_hash_hex text,p_fence bigint,p_owner_epoch bigint,p_expected_revision bigint,p_intake jsonb,p_commercial jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz:=clock_timestamp(); v_revision bigint; v_actor uuid:=private.current_verified_user_id();
begin
  if v_actor is null or not private.is_active_member(p_org_id) or jsonb_typeof(p_intake)<>'object' or jsonb_typeof(p_commercial)<>'object' or pg_column_size(p_intake)>262144 or pg_column_size(p_commercial)>32768 then raise exception 'invalid draft or actor' using errcode='22023'; end if;
  perform 1 from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id and p.owner_id=v_actor and p.owner_epoch=p_owner_epoch and p.current_version_id=p_version_id and p.status='draft' and p.archived_at is null for update;
  if not found then raise exception 'draft is no longer editable' using errcode='42501'; end if;
  update public.proposal_versions v set intake=p_intake,commercial=p_commercial,revision=v.revision+1,updated_at=v_now
    where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id and v.revision=p_expected_revision
      and exists(select 1 from public.draft_edit_leases l where l.org_id=p_org_id and l.proposal_id=p_proposal_id and l.version_id=p_version_id and l.holder_id=v_actor
        and l.client_instance_id=p_client_instance_id and l.token_hash=decode(p_token_hash_hex,'hex') and l.fence=p_fence and l.owner_epoch=p_owner_epoch and l.revoked_at is null and l.expires_at>v_now)
    returning v.revision into v_revision;
  if v_revision is null then raise exception 'stale revision or editing lease' using errcode='40001'; end if;
  insert into public.proposal_contributors(org_id,proposal_id,user_id) values(p_org_id,p_proposal_id,v_actor)
    on conflict(org_id,proposal_id,user_id) do update set last_contributed_at=v_now;
  update public.proposals set updated_at=v_now where org_id=p_org_id and id=p_proposal_id;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata) values(p_org_id,v_actor,'DRAFT_SAVED','proposal',p_proposal_id,jsonb_build_object('revision',v_revision));
  return v_revision;
end $$;

create function public.reassign_draft_owner(p_org_id uuid,p_proposal_id uuid,p_new_owner_id uuid,p_reason text)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id(); v_epoch bigint;
begin
  if v_actor is null or not private.can_manage_org(p_org_id) or char_length(btrim(p_reason)) not between 8 and 500 then raise exception 'forbidden or invalid reason' using errcode='42501'; end if;
  perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=p_new_owner_id and m.status='active' for update;
  if not found then raise exception 'new owner must be an active workspace member' using errcode='22023'; end if;
  update public.proposals p set owner_id=p_new_owner_id,owner_epoch=p.owner_epoch+1,updated_at=clock_timestamp()
    where p.org_id=p_org_id and p.id=p_proposal_id and p.status='draft' and p.archived_at is null returning p.owner_epoch into v_epoch;
  if v_epoch is null then raise exception 'draft unavailable' using errcode='P0002'; end if;
  update public.draft_edit_leases set revoked_at=clock_timestamp(),expires_at=clock_timestamp()
    where org_id=p_org_id and proposal_id=p_proposal_id and revoked_at is null;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata)
    values(p_org_id,v_actor,'DRAFT_OWNER_REASSIGNED','proposal',p_proposal_id,jsonb_build_object('new_owner_id',p_new_owner_id,'reason',btrim(p_reason),'owner_epoch',v_epoch));
  return v_epoch;
end $$;

create function public.archive_proposal(p_org_id uuid,p_proposal_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();
begin
  update public.proposals p set status='archived',archived_at=clock_timestamp(),updated_at=clock_timestamp()
    where p.org_id=p_org_id and p.id=p_proposal_id and p.status='draft' and p.archived_at is null and private.is_active_member(p_org_id)
      and (p.owner_id=v_actor or private.can_manage_org(p_org_id));
  if not found then raise exception 'draft unavailable' using errcode='42501'; end if;
  update public.draft_edit_leases set revoked_at=clock_timestamp(),expires_at=clock_timestamp() where org_id=p_org_id and proposal_id=p_proposal_id and revoked_at is null;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id) values(p_org_id,v_actor,'PROPOSAL_ARCHIVED','proposal',p_proposal_id);
end $$;

create function public.reserve_supporting_file(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_client_instance_id uuid,p_token_hash_hex text,p_fence bigint,p_owner_epoch bigint,p_original_name text,p_mime_type text,p_byte_size bigint,p_sha256_hex text)
returns table(file_id uuid,object_path text) language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id(); v_id uuid:=extensions.gen_random_uuid(); v_path text;
begin
  if not private.can_edit_draft(p_org_id,p_proposal_id,p_version_id) or p_byte_size not between 1 and 10485760 or p_mime_type not in ('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document','text/plain','text/markdown')
    or p_sha256_hex !~ '^[0-9a-f]{64}$' or char_length(p_original_name) not between 1 and 255 then raise exception 'invalid upload or editor lease' using errcode='22023'; end if;
  if not exists(select 1 from public.draft_edit_leases l where l.org_id=p_org_id and l.proposal_id=p_proposal_id and l.version_id=p_version_id and l.holder_id=v_actor and l.client_instance_id=p_client_instance_id and l.token_hash=decode(p_token_hash_hex,'hex') and l.fence=p_fence and l.owner_epoch=p_owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp()) then raise exception 'editing lease required' using errcode='42501'; end if;
  v_path:=p_org_id::text||'/'||p_proposal_id::text||'/'||p_version_id::text||'/'||v_id::text;
  insert into public.supporting_files(org_id,proposal_id,version_id,id,object_path,original_name,mime_type,byte_size,sha256,state,created_by)
    values(p_org_id,p_proposal_id,p_version_id,v_id,v_path,p_original_name,p_mime_type,p_byte_size,decode(p_sha256_hex,'hex'),'reserved',v_actor);
  return query select v_id,v_path;
end $$;

create function public.finalize_supporting_file(p_org_id uuid,p_file_id uuid,p_state text,p_extracted_text text,p_error text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_object_exists boolean:=false;
begin
  if p_state not in ('ready','failed') or (p_extracted_text is not null and octet_length(p_extracted_text)>262144) or char_length(coalesce(p_error,''))>300 then raise exception 'invalid extraction result' using errcode='22023'; end if;
  if p_state='ready' and to_regclass('storage.objects') is not null then
    execute 'select exists(select 1 from storage.objects o join public.supporting_files f on f.object_path=o.name where o.bucket_id=$1 and f.org_id=$2 and f.id=$3)'
      into v_object_exists using 'proposal-evidence',p_org_id,p_file_id;
    if not v_object_exists then raise exception 'uploaded object is unavailable' using errcode='P0002'; end if;
  elsif p_state='ready' then
    raise exception 'private storage is unavailable' using errcode='55000';
  end if;
  update public.supporting_files f set state=p_state,extracted_text=case when p_state='ready' then p_extracted_text else null end,extraction_error=case when p_state='failed' then p_error else null end,updated_at=clock_timestamp()
    where f.org_id=p_org_id and f.id=p_file_id and f.created_by=(select auth.uid()) and f.state='reserved' and private.is_active_member(p_org_id)
      and exists(select 1 from public.proposals p where p.org_id=f.org_id and p.id=f.proposal_id and p.owner_id=(select auth.uid()) and p.status='draft' and p.current_version_id=f.version_id);
  if not found then raise exception 'file reservation unavailable' using errcode='42501'; end if;
end $$;

create function public.delete_supporting_file(p_org_id uuid,p_file_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_exists boolean;
begin
  if to_regclass('storage.objects') is not null then
    execute 'select exists(select 1 from storage.objects o join public.supporting_files f on f.object_path=o.name where o.bucket_id=$1 and f.org_id=$2 and f.id=$3)'
      into v_exists using 'proposal-evidence',p_org_id,p_file_id;
    if v_exists then raise exception 'remove private object before deleting its record' using errcode='55000'; end if;
  end if;
  delete from public.supporting_files f using public.proposals p
    where f.org_id=p_org_id and f.id=p_file_id and p.org_id=f.org_id and p.id=f.proposal_id and p.owner_id=(select auth.uid())
      and p.current_version_id=f.version_id and p.status='draft' and p.archived_at is null and private.is_active_member(p_org_id);
  if not found then raise exception 'file unavailable or not owned by current editor' using errcode='42501'; end if;
end $$;

-- Membership deactivation revokes all held leases in the same transaction.
create function private.revoke_deactivated_member_leases()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.status='active' and new.status='deactivated' then
    update public.draft_edit_leases l set revoked_at=clock_timestamp(),expires_at=clock_timestamp()
    from public.proposals p where p.org_id=l.org_id and p.id=l.proposal_id and l.org_id=new.org_id and p.owner_id=new.user_id and l.revoked_at is null;
    update public.proposals p set owner_epoch=owner_epoch+1,updated_at=clock_timestamp()
    where p.org_id=new.org_id and p.owner_id=new.user_id and p.status='draft' and p.archived_at is null;
  end if;
  return new;
end $$;
revoke all on function private.revoke_deactivated_member_leases() from public, anon, authenticated;
create trigger revoke_member_draft_leases after update of status on public.memberships for each row execute function private.revoke_deactivated_member_leases();

-- All public write paths are narrow, actor-derived RPCs. No client can read or write lease rows.
revoke all on function public.create_client(uuid,text,text,text,text) from public,anon;
revoke all on function public.create_proposal(uuid,uuid,text,jsonb,jsonb) from public,anon;
revoke all on function public.acquire_draft_lease(uuid,uuid,uuid,uuid,text,boolean) from public,anon;
revoke all on function public.heartbeat_draft_lease(uuid,uuid,uuid,uuid,text,bigint,bigint,integer) from public,anon;
revoke all on function public.release_draft_lease(uuid,uuid,uuid,uuid,text,bigint) from public,anon;
revoke all on function public.save_draft(uuid,uuid,uuid,uuid,text,bigint,bigint,bigint,jsonb,jsonb) from public,anon;
revoke all on function public.reassign_draft_owner(uuid,uuid,uuid,text) from public,anon;
revoke all on function public.archive_proposal(uuid,uuid) from public,anon;
revoke all on function public.reserve_supporting_file(uuid,uuid,uuid,uuid,text,bigint,bigint,text,text,bigint,text) from public,anon;
revoke all on function public.finalize_supporting_file(uuid,uuid,text,text,text) from public,anon;
revoke all on function public.delete_supporting_file(uuid,uuid) from public,anon;
grant execute on function public.create_client(uuid,text,text,text,text), public.create_proposal(uuid,uuid,text,jsonb,jsonb),
  public.acquire_draft_lease(uuid,uuid,uuid,uuid,text,boolean), public.heartbeat_draft_lease(uuid,uuid,uuid,uuid,text,bigint,bigint,integer),
  public.release_draft_lease(uuid,uuid,uuid,uuid,text,bigint), public.save_draft(uuid,uuid,uuid,uuid,text,bigint,bigint,bigint,jsonb,jsonb),
  public.reassign_draft_owner(uuid,uuid,uuid,text), public.archive_proposal(uuid,uuid),
  public.reserve_supporting_file(uuid,uuid,uuid,uuid,text,bigint,bigint,text,text,bigint,text), public.finalize_supporting_file(uuid,uuid,text,text,text)
  , public.delete_supporting_file(uuid,uuid)
to authenticated;

do $$
begin
  -- Storage is optional in some isolated local Phase 1 stacks. Do not fabricate its system schema.
  -- When present (hosted or local with Storage enabled), create the private bucket and policies.
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
    values('proposal-evidence','proposal-evidence',false,10485760,array['application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document','text/plain','text/markdown'])
    on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
  end if;
  if to_regclass('storage.objects') is not null then
    execute $policy$create policy proposal_evidence_select on storage.objects for select to authenticated
      using (bucket_id='proposal-evidence' and exists(
        select 1 from public.supporting_files f join public.proposals p on p.org_id=f.org_id and p.id=f.proposal_id
        where f.object_path=name and f.state='ready' and private.is_active_member(f.org_id)
          and (private.current_role(f.org_id) in ('owner','admin','manager') or p.owner_id=(select auth.uid()) or p.created_by=(select auth.uid()))
      ))$policy$;
    execute $policy$create policy proposal_evidence_insert on storage.objects for insert to authenticated
      with check (bucket_id='proposal-evidence' and exists(
        select 1 from public.supporting_files f join public.proposals p on p.org_id=f.org_id and p.id=f.proposal_id
        join public.draft_edit_leases l on l.org_id=f.org_id and l.proposal_id=f.proposal_id and l.version_id=f.version_id
        where f.object_path=name and f.state='reserved' and f.created_by=(select auth.uid()) and p.owner_id=(select auth.uid())
          and p.status='draft' and p.current_version_id=f.version_id and p.archived_at is null
          and l.holder_id=(select auth.uid()) and l.owner_epoch=p.owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp() and private.is_active_member(f.org_id)
      ))$policy$;
    execute $policy$create policy proposal_evidence_delete on storage.objects for delete to authenticated
      using (bucket_id='proposal-evidence' and exists(
        select 1 from public.supporting_files f join public.proposals p on p.org_id=f.org_id and p.id=f.proposal_id
        where f.object_path=name and f.created_by=(select auth.uid()) and p.owner_id=(select auth.uid()) and p.status='draft' and private.is_active_member(f.org_id)
      ))$policy$;
  end if;
end $$;
