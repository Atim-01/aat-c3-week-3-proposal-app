-- Assign an existing workspace client to an active Sales Rep.
-- Existing client rows stay unassigned. Proposal history and tenant isolation are unchanged.

alter table public.clients
  add column assigned_to uuid;

alter table public.clients
  add constraint clients_assigned_membership_fk
  foreign key (org_id, assigned_to) references public.memberships(org_id, user_id) on delete restrict;

create index clients_org_assigned_idx
  on public.clients (org_id, assigned_to)
  where assigned_to is not null;

create function private.assert_active_sales_rep(p_org_id uuid, p_user_id uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if p_user_id is null then
    return;
  end if;
  if not exists (
    select 1 from public.memberships m
    where m.org_id = p_org_id
      and m.user_id = p_user_id
      and m.status = 'active'
      and m.role = 'sales_rep'
  ) then
    raise exception 'assigned sales rep must be an active sales representative in this workspace' using errcode = '22023';
  end if;
end $$;
revoke all on function private.assert_active_sales_rep(uuid, uuid) from public, anon, authenticated;

create function private.can_assign_clients(p_org_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(private.current_role(p_org_id) in ('owner', 'admin', 'manager'), false)
$$;
revoke all on function private.can_assign_clients(uuid) from public, anon;
grant execute on function private.can_assign_clients(uuid) to authenticated;

drop policy if exists clients_read_member on public.clients;
create policy clients_read_member on public.clients for select to authenticated
using (
  private.is_active_member(org_id)
  and (
    private.current_role(org_id) in ('owner', 'admin', 'manager')
    or created_by = (select auth.uid())
    or assigned_to = (select auth.uid())
    or exists (
      select 1 from public.proposals p
      where p.org_id = clients.org_id and p.client_id = clients.id and p.owner_id = (select auth.uid())
    )
  )
);

drop function if exists public.create_client(uuid, text, text, text, text);
create function public.create_client(
  p_org_id uuid,
  p_company_name text,
  p_contact_name text,
  p_contact_email text,
  p_industry text default '',
  p_assigned_to uuid default null
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := private.current_verified_user_id(); v_id uuid;
begin
  if v_actor is null or not private.is_active_member(p_org_id) then raise exception 'forbidden' using errcode='42501'; end if;
  if char_length(btrim(p_company_name)) not between 2 and 160 or char_length(btrim(p_contact_name)) not between 1 and 120
    or char_length(coalesce(p_industry,'')) > 120 or (coalesce(p_contact_email,'') <> '' and lower(btrim(p_contact_email)) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then
    raise exception 'invalid client details' using errcode='22023';
  end if;
  if p_assigned_to is not null then
    if not private.can_assign_clients(p_org_id) then raise exception 'forbidden' using errcode='42501'; end if;
    perform private.assert_active_sales_rep(p_org_id, p_assigned_to);
  end if;
  insert into public.clients(org_id,company_name,contact_name,contact_email,industry,created_by,assigned_to)
  values(p_org_id,btrim(p_company_name),btrim(p_contact_name),lower(btrim(coalesce(p_contact_email,''))),btrim(coalesce(p_industry,'')),v_actor,p_assigned_to)
  returning id into v_id;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id) values(p_org_id,v_actor,'CLIENT_CREATED','client',v_id);
  if p_assigned_to is not null then
    insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata)
    values(p_org_id,v_actor,'CLIENT_ASSIGNED','client',v_id,jsonb_build_object('assignedTo', p_assigned_to));
  end if;
  return v_id;
end $$;

drop function if exists public.update_client(uuid, uuid, text, text, text, text);
create function public.update_client(
  p_org_id uuid,
  p_client_id uuid,
  p_company_name text,
  p_contact_name text,
  p_contact_email text,
  p_industry text default '',
  p_assigned_to uuid default null,
  p_set_assignment boolean default false
)
returns void language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id(); v_previous uuid;
begin
  if v_actor is null or not private.is_active_member(p_org_id) or char_length(btrim(p_company_name)) not between 2 and 160
    or char_length(btrim(p_contact_name)) not between 1 and 120 or char_length(coalesce(p_industry,''))>120
    or (coalesce(p_contact_email,'')<>'' and lower(btrim(p_contact_email)) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then raise exception 'forbidden or invalid client details' using errcode='22023'; end if;
  if p_set_assignment then
    if not private.can_assign_clients(p_org_id) then raise exception 'forbidden' using errcode='42501'; end if;
    perform private.assert_active_sales_rep(p_org_id, p_assigned_to);
  end if;
  select c.assigned_to into v_previous
    from public.clients c
    where c.org_id=p_org_id and c.id=p_client_id and c.archived_at is null
      and (c.created_by=v_actor or private.current_role(p_org_id) in ('owner','admin','manager'))
    for update;
  if not found then raise exception 'client unavailable or not authorized' using errcode='42501'; end if;
  update public.clients c set
    company_name=btrim(p_company_name),
    contact_name=btrim(p_contact_name),
    contact_email=lower(btrim(coalesce(p_contact_email,''))),
    industry=btrim(coalesce(p_industry,'')),
    assigned_to=case when p_set_assignment then p_assigned_to else c.assigned_to end,
    updated_at=clock_timestamp()
    where c.org_id=p_org_id and c.id=p_client_id;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id) values(p_org_id,v_actor,'CLIENT_UPDATED','client',p_client_id);
  if p_set_assignment and v_previous is distinct from p_assigned_to then
    insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata)
    values(p_org_id,v_actor,'CLIENT_ASSIGNED','client',p_client_id,jsonb_build_object('assignedTo', p_assigned_to, 'previousAssignedTo', v_previous));
  end if;
end $$;

create function public.list_assignable_sales_reps(p_org_id uuid)
returns table(user_id uuid, full_name text, email text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if private.current_verified_user_id() is null or not private.is_active_member(p_org_id) or not private.can_assign_clients(p_org_id) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  return query
    select m.user_id, p.full_name, p.email
    from public.memberships m
    join public.profiles p on p.id = m.user_id
    where m.org_id = p_org_id and m.status = 'active' and m.role = 'sales_rep'
    order by p.full_name, p.email;
end $$;

create or replace function public.create_proposal(p_org_id uuid,p_client_id uuid,p_title text,p_intake jsonb,p_commercial jsonb)
returns table(proposal_id uuid,version_id uuid) language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id(); v_proposal uuid:=extensions.gen_random_uuid(); v_version uuid:=extensions.gen_random_uuid();
begin
  if v_actor is null or not private.is_active_member(p_org_id) then raise exception 'forbidden' using errcode='42501'; end if;
  if char_length(btrim(p_title)) not between 2 and 180 or not private.is_valid_draft_payload(p_intake,p_commercial) then raise exception 'invalid proposal details' using errcode='22023'; end if;
  if not exists(select 1 from public.clients c where c.org_id=p_org_id and c.id=p_client_id and c.archived_at is null
    and (private.current_role(p_org_id) in ('owner','admin','manager') or c.created_by=v_actor or c.assigned_to=v_actor or exists(
      select 1 from public.proposals prior where prior.org_id=c.org_id and prior.client_id=c.id and prior.owner_id=v_actor
    ))) then raise exception 'client unavailable' using errcode='P0002'; end if;
  insert into public.proposals(org_id,id,client_id,title,owner_id,created_by,current_version_id) values(p_org_id,v_proposal,p_client_id,btrim(p_title),v_actor,v_actor,v_version);
  insert into public.proposal_versions(org_id,proposal_id,id,version_no,revision,intake,commercial,created_by) values(p_org_id,v_proposal,v_version,1,0,p_intake,p_commercial,v_actor);
  insert into public.proposal_contributors(org_id,proposal_id,user_id) values(p_org_id,v_proposal,v_actor);
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id) values(p_org_id,v_actor,'PROPOSAL_CREATED','proposal',v_proposal);
  return query select v_proposal,v_version;
end $$;

create or replace function public.duplicate_proposal_intake(p_org_id uuid, p_source_proposal_id uuid, p_title text default null)
returns table(proposal_id uuid, version_id uuid)
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.current_verified_user_id();
  v_source public.proposals%rowtype;
  v_version public.proposal_versions%rowtype;
  v_title text;
  v_proposal uuid := extensions.gen_random_uuid();
  v_new_version uuid := extensions.gen_random_uuid();
begin
  if v_actor is null or not private.is_active_member(p_org_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select * into v_source
  from public.proposals
  where proposals.org_id = p_org_id and proposals.id = p_source_proposal_id
  for update;
  if not found
    or not (
      private.current_role(p_org_id) in ('owner', 'admin', 'manager')
      or v_source.owner_id = v_actor
      or v_source.created_by = v_actor
    ) then
    raise exception 'proposal unavailable' using errcode = 'P0002';
  end if;

  select * into v_version
  from public.proposal_versions
  where proposal_versions.org_id = p_org_id
    and proposal_versions.proposal_id = v_source.id
    and proposal_versions.id = v_source.current_version_id
  for update;
  if not found then
    raise exception 'proposal unavailable' using errcode = 'P0002';
  end if;

  if nullif(btrim(coalesce(p_title, '')), '') is null then
    if char_length(v_source.title || ' (copy)') <= 180 then
      v_title := v_source.title || ' (copy)';
    else
      v_title := btrim(left(v_source.title, 173)) || ' (copy)';
    end if;
  else
    v_title := btrim(p_title);
  end if;
  if char_length(v_title) not between 2 and 180
    or not private.is_valid_draft_payload(v_version.intake, v_version.commercial) then
    raise exception 'invalid proposal details' using errcode = '22023';
  end if;

  if not exists(
    select 1 from public.clients c
    where c.org_id = p_org_id and c.id = v_source.client_id and c.archived_at is null
      and (
        private.current_role(p_org_id) in ('owner', 'admin', 'manager')
        or c.created_by = v_actor
        or c.assigned_to = v_actor
        or exists(
          select 1 from public.proposals prior
          where prior.org_id = c.org_id and prior.client_id = c.id and prior.owner_id = v_actor
        )
      )
  ) then
    raise exception 'client unavailable' using errcode = 'P0002';
  end if;

  insert into public.proposals(org_id, id, client_id, title, owner_id, created_by, current_version_id)
  values (p_org_id, v_proposal, v_source.client_id, v_title, v_actor, v_actor, v_new_version);
  insert into public.proposal_versions(org_id, proposal_id, id, version_no, revision, intake, commercial, created_by)
  values (p_org_id, v_proposal, v_new_version, 1, 0, v_version.intake, v_version.commercial, v_actor);
  insert into public.proposal_contributors(org_id, proposal_id, user_id)
  values (p_org_id, v_proposal, v_actor);
  insert into public.audit_events(org_id, actor_id, action, resource_type, resource_id, metadata)
  values (
    p_org_id,
    v_actor,
    'PROPOSAL_INTAKE_DUPLICATED',
    'proposal',
    v_proposal,
    jsonb_build_object('sourceProposalId', v_source.id, 'sourceVersionId', v_version.id)
  );
  return query select v_proposal, v_new_version;
end $$;

revoke all on function public.create_client(uuid,text,text,text,text,uuid) from public,anon;
revoke all on function public.update_client(uuid,uuid,text,text,text,text,uuid,boolean) from public,anon;
revoke all on function public.list_assignable_sales_reps(uuid) from public,anon;
revoke all on function public.create_proposal(uuid,uuid,text,jsonb,jsonb) from public,anon;
revoke all on function public.duplicate_proposal_intake(uuid,uuid,text) from public,anon;
grant execute on function public.create_client(uuid,text,text,text,text,uuid) to authenticated;
grant execute on function public.update_client(uuid,uuid,text,text,text,text,uuid,boolean) to authenticated;
grant execute on function public.list_assignable_sales_reps(uuid) to authenticated;
grant execute on function public.create_proposal(uuid,uuid,text,jsonb,jsonb) to authenticated;
grant execute on function public.duplicate_proposal_intake(uuid,uuid,text) to authenticated;
