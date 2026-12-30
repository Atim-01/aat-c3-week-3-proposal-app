-- Validate intake and exact minor-unit commercial data inside Postgres as well
-- as at the HTTP boundary, so direct authenticated RPC calls cannot bypass it.
create function private.is_valid_draft_payload(p_intake jsonb,p_commercial jsonb)
returns boolean language plpgsql stable set search_path = '' as $$
declare v_item jsonb; v_kind text; v_subtotal numeric:=0; v_discount numeric:=0; v_price numeric; v_quantity integer; v_tax integer; v_tax_amount numeric:=0; v_call_date date;
begin
  if jsonb_typeof(p_intake)<>'object' or pg_column_size(p_intake)>262144 then return false; end if;
  if exists(select 1 from jsonb_object_keys(p_intake) as k where k not in ('client_name','client_email','company_name','date_of_call','salesperson_name','client_needs_summary','project_scope','goals_and_objectives','recommended_services','proposed_timeline','estimated_pricing')) then return false; end if;
  if exists(select 1 from unnest(array['client_name','client_email','company_name','date_of_call','salesperson_name','client_needs_summary','project_scope','goals_and_objectives','recommended_services','proposed_timeline','estimated_pricing']) as key where not (p_intake ? key) or jsonb_typeof(p_intake->key) is distinct from 'string') then return false; end if;
  if char_length(btrim(p_intake->>'company_name')) not between 2 and 160 or char_length(p_intake->>'client_name')>120 or char_length(p_intake->>'client_email')>320
    or char_length(p_intake->>'salesperson_name')>120 or char_length(p_intake->>'client_needs_summary')>16000 or char_length(p_intake->>'project_scope')>16000
    or char_length(p_intake->>'goals_and_objectives')>12000 or char_length(p_intake->>'recommended_services')>12000 or char_length(p_intake->>'proposed_timeline')>4000 or char_length(p_intake->>'estimated_pricing')>3000 then return false; end if;
  if p_intake->>'client_email'<>'' and lower(btrim(p_intake->>'client_email')) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then return false; end if;
  if p_intake->>'date_of_call'<>'' then
    if p_intake->>'date_of_call' !~ '^\d{4}-\d{2}-\d{2}$' then return false; end if;
    begin v_call_date:=to_date(p_intake->>'date_of_call','YYYY-MM-DD'); exception when others then return false; end;
    if to_char(v_call_date,'YYYY-MM-DD')<>p_intake->>'date_of_call' or v_call_date>current_date then return false; end if;
  end if;
  if jsonb_typeof(p_commercial)<>'object' or pg_column_size(p_commercial)>32768 then return false; end if;
  if exists(select 1 from jsonb_object_keys(p_commercial) as k where k not in ('kind','currency','items','minimum_minor','maximum_minor','discount_minor','tax_bps','subtotal_minor','tax_minor','total_minor')) then return false; end if;
  v_kind:=p_commercial->>'kind';
  if v_kind is null or v_kind not in ('tbd','fixed','range') or coalesce(p_commercial->>'currency','') !~ '^[A-Z]{3}$' then return false; end if;
  if v_kind='range' then
    if exists(select 1 from jsonb_object_keys(p_commercial) as k where k not in ('kind','currency','minimum_minor','maximum_minor'))
      or coalesce(p_commercial->>'minimum_minor','') !~ '^\d{1,14}$' or coalesce(p_commercial->>'maximum_minor','') !~ '^\d{1,14}$' then return false; end if;
    return (p_commercial->>'minimum_minor')::numeric <= (p_commercial->>'maximum_minor')::numeric;
  end if;
  if jsonb_typeof(p_commercial->'items') is distinct from 'array' or jsonb_array_length(p_commercial->'items')>50 or (v_kind='fixed' and jsonb_array_length(p_commercial->'items')=0) then return false; end if;
  for v_item in select value from jsonb_array_elements(p_commercial->'items') loop
    if jsonb_typeof(v_item)<>'object' or exists(select 1 from jsonb_object_keys(v_item) as k where k not in ('description','quantity','unit_price_minor'))
      or coalesce(v_item->>'description','')='' or char_length(v_item->>'description')>160 or coalesce(v_item->>'quantity','') !~ '^\d{1,6}$'
      or (v_item->>'quantity')::integer not between 1 and 100000 or coalesce(v_item->>'unit_price_minor','') !~ '^\d{1,14}$' then return false; end if;
    v_price:=(v_item->>'unit_price_minor')::numeric; v_quantity:=(v_item->>'quantity')::integer; v_subtotal:=v_subtotal+v_price*v_quantity;
    if v_subtotal>99999999999999999999999999999999999999::numeric then return false; end if;
  end loop;
  if v_kind='tbd' then return jsonb_array_length(p_commercial->'items')=0 and not (p_commercial ?| array['minimum_minor','maximum_minor','discount_minor','tax_bps','subtotal_minor','tax_minor','total_minor']); end if;
  if v_kind='fixed' then
    if exists(select 1 from jsonb_object_keys(p_commercial) as k where k not in ('kind','currency','items','discount_minor','tax_bps','subtotal_minor','tax_minor','total_minor')) then return false; end if;
    if coalesce(p_commercial->>'discount_minor','0') !~ '^\d{1,14}$' or coalesce(p_commercial->>'tax_bps','0') !~ '^\d{1,5}$' then return false; end if;
    v_discount:=coalesce(p_commercial->>'discount_minor','0')::numeric; v_tax:=(coalesce(p_commercial->>'tax_bps','0'))::integer;
    if v_discount>v_subtotal or v_tax not between 0 and 10000 then return false; end if;
    v_tax_amount:=trunc(((v_subtotal-v_discount)*v_tax+5000)/10000);
    if coalesce(p_commercial->>'subtotal_minor','') !~ '^\d{1,30}$' or coalesce(p_commercial->>'tax_minor','') !~ '^\d{1,30}$'
      or coalesce(p_commercial->>'total_minor','') !~ '^\d{1,30}$'
      or (p_commercial->>'subtotal_minor')::numeric<>v_subtotal or (p_commercial->>'tax_minor')::numeric<>v_tax_amount
      or (p_commercial->>'total_minor')::numeric<>(v_subtotal-v_discount+v_tax_amount) then return false; end if;
  end if;
  return true;
exception when others then return false;
end $$;
revoke all on function private.is_valid_draft_payload(jsonb,jsonb) from public,anon,authenticated;

create or replace function public.create_proposal(p_org_id uuid, p_client_id uuid, p_title text, p_intake jsonb, p_commercial jsonb)
returns table(proposal_id uuid, version_id uuid) language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := private.current_verified_user_id(); v_proposal uuid := extensions.gen_random_uuid(); v_version uuid := extensions.gen_random_uuid();
begin
  if v_actor is null or not private.is_active_member(p_org_id) then raise exception 'forbidden' using errcode='42501'; end if;
  if char_length(btrim(p_title)) not between 2 and 180 or not private.is_valid_draft_payload(p_intake,p_commercial) then raise exception 'invalid proposal details' using errcode='22023'; end if;
  if not exists(select 1 from public.clients c where c.org_id=p_org_id and c.id=p_client_id and c.archived_at is null
    and (private.current_role(p_org_id) in ('owner','admin','manager') or c.created_by=v_actor or exists(select 1 from public.proposals prior where prior.org_id=c.org_id and prior.client_id=c.id and prior.owner_id=v_actor))) then raise exception 'client unavailable' using errcode='P0002'; end if;
  insert into public.proposals(org_id,id,client_id,title,owner_id,created_by,current_version_id) values(p_org_id,v_proposal,p_client_id,btrim(p_title),v_actor,v_actor,v_version);
  insert into public.proposal_versions(org_id,proposal_id,id,version_no,revision,intake,commercial,created_by) values(p_org_id,v_proposal,v_version,1,0,p_intake,p_commercial,v_actor);
  insert into public.proposal_contributors(org_id,proposal_id,user_id) values(p_org_id,v_proposal,v_actor);
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id) values(p_org_id,v_actor,'PROPOSAL_CREATED','proposal',v_proposal);
  return query select v_proposal,v_version;
end $$;

create or replace function public.save_draft(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_client_instance_id uuid,p_token_hash_hex text,p_fence bigint,p_owner_epoch bigint,p_expected_revision bigint,p_intake jsonb,p_commercial jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz:=clock_timestamp(); v_revision bigint; v_actor uuid:=private.current_verified_user_id();
begin
  if v_actor is null or not private.is_active_member(p_org_id) or not private.is_valid_draft_payload(p_intake,p_commercial) then raise exception 'invalid draft or actor' using errcode='22023'; end if;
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
revoke all on function public.create_proposal(uuid,uuid,text,jsonb,jsonb),public.save_draft(uuid,uuid,uuid,uuid,text,bigint,bigint,bigint,jsonb,jsonb) from public,anon;
grant execute on function public.create_proposal(uuid,uuid,text,jsonb,jsonb),public.save_draft(uuid,uuid,uuid,uuid,text,bigint,bigint,bigint,jsonb,jsonb) to authenticated;
