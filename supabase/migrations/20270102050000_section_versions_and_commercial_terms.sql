-- Allow confirmed payment schedules and proposal validity on the commercial
-- record, persist per-section conversation versions, and refresh canonical
-- timeline, investment and terms without a new generation call.

create or replace function private.is_valid_draft_payload(p_intake jsonb,p_commercial jsonb)
returns boolean language plpgsql stable set search_path = '' as $$
declare
  v_item jsonb; v_kind text; v_subtotal numeric:=0; v_discount numeric:=0; v_price numeric; v_quantity integer; v_tax integer; v_tax_amount numeric:=0; v_call_date date;
  v_milestone jsonb; v_percent_sum integer:=0; v_amount_sum numeric:=0; v_has_amounts boolean:=false;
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
  if exists(select 1 from jsonb_object_keys(p_commercial) as k where k not in ('kind','currency','items','minimum_minor','maximum_minor','discount_minor','tax_bps','subtotal_minor','tax_minor','total_minor','payment_schedule','validity_days')) then return false; end if;
  v_kind:=p_commercial->>'kind';
  if v_kind is null or v_kind not in ('tbd','fixed','range') or coalesce(p_commercial->>'currency','') !~ '^[A-Z]{3}$' then return false; end if;
  if p_commercial ? 'validity_days' then
    if jsonb_typeof(p_commercial->'validity_days') is distinct from 'number' or (p_commercial->>'validity_days') !~ '^\d{1,4}$' or (p_commercial->>'validity_days')::integer not between 1 and 3650 then return false; end if;
  end if;
  if p_commercial ? 'payment_schedule' then
    if jsonb_typeof(p_commercial->'payment_schedule') is distinct from 'array' or jsonb_array_length(p_commercial->'payment_schedule') not between 1 and 12 then return false; end if;
    for v_milestone in select value from jsonb_array_elements(p_commercial->'payment_schedule') loop
      if jsonb_typeof(v_milestone)<>'object' or exists(select 1 from jsonb_object_keys(v_milestone) as k where k not in ('percent','label','amount_minor'))
        or coalesce(v_milestone->>'percent','') !~ '^\d{1,3}$' or (v_milestone->>'percent')::integer not between 1 and 100
        or nullif(btrim(v_milestone->>'label'),'') is null or char_length(v_milestone->>'label')>160 then return false; end if;
      if v_milestone ? 'amount_minor' then
        if coalesce(v_milestone->>'amount_minor','') !~ '^\d{1,14}$' then return false; end if;
        v_has_amounts:=true; v_amount_sum:=v_amount_sum+(v_milestone->>'amount_minor')::numeric;
      elsif v_has_amounts then return false; end if;
      v_percent_sum:=v_percent_sum+(v_milestone->>'percent')::integer;
    end loop;
    if v_percent_sum<>100 then return false; end if;
  end if;
  if v_kind='range' then
    if exists(select 1 from jsonb_object_keys(p_commercial) as k where k not in ('kind','currency','minimum_minor','maximum_minor','payment_schedule','validity_days'))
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
  if v_kind='tbd' then return jsonb_array_length(p_commercial->'items')=0 and not (p_commercial ?| array['minimum_minor','maximum_minor','discount_minor','tax_bps','subtotal_minor','tax_minor','total_minor','payment_schedule','validity_days']); end if;
  if v_kind='fixed' then
    if exists(select 1 from jsonb_object_keys(p_commercial) as k where k not in ('kind','currency','items','discount_minor','tax_bps','subtotal_minor','tax_minor','total_minor','payment_schedule','validity_days')) then return false; end if;
    if coalesce(p_commercial->>'discount_minor','0') !~ '^\d{1,14}$' or coalesce(p_commercial->>'tax_bps','0') !~ '^\d{1,5}$' then return false; end if;
    v_discount:=coalesce(p_commercial->>'discount_minor','0')::numeric; v_tax:=(coalesce(p_commercial->>'tax_bps','0'))::integer;
    if v_discount>v_subtotal or v_tax not between 0 and 10000 then return false; end if;
    v_tax_amount:=trunc(((v_subtotal-v_discount)*v_tax+5000)/10000);
    if coalesce(p_commercial->>'subtotal_minor','') !~ '^\d{1,30}$' or coalesce(p_commercial->>'tax_minor','') !~ '^\d{1,30}$'
      or coalesce(p_commercial->>'total_minor','') !~ '^\d{1,30}$'
      or (p_commercial->>'subtotal_minor')::numeric<>v_subtotal or (p_commercial->>'tax_minor')::numeric<>v_tax_amount
      or (p_commercial->>'total_minor')::numeric<>(v_subtotal-v_discount+v_tax_amount) then return false; end if;
    if v_has_amounts and v_amount_sum<>(p_commercial->>'total_minor')::numeric then return false; end if;
  end if;
  return true;
exception when others then return false;
end $$;

create or replace function private.is_canonical_submission_commercial(p_value jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare v_kind text; v_currency text; v_item jsonb; v_subtotal numeric := 0; v_discount numeric; v_tax_bps integer; v_tax numeric; v_total numeric; v_min numeric; v_max numeric;
begin
  if not private.is_valid_draft_payload(
    '{"client_name":"","client_email":"","company_name":"OK","date_of_call":"","salesperson_name":"","client_needs_summary":"","project_scope":"","goals_and_objectives":"","recommended_services":"","proposed_timeline":"","estimated_pricing":""}'::jsonb,
    p_value
  ) then return false; end if;
  v_kind := p_value->>'kind'; v_currency := p_value->>'currency';
  if v_currency !~ '^[A-Z]{3}$' then return false; end if;
  if v_kind = 'tbd' then return jsonb_typeof(p_value->'items') = 'array' and jsonb_array_length(p_value->'items') <= 50; end if;
  if v_kind = 'range' then
    if coalesce(p_value->>'minimum_minor','') !~ '^\d{1,14}$' or coalesce(p_value->>'maximum_minor','') !~ '^\d{1,14}$' then return false; end if;
    return (p_value->>'minimum_minor')::numeric <= (p_value->>'maximum_minor')::numeric;
  end if;
  if v_kind <> 'fixed' or jsonb_typeof(p_value->'items') <> 'array' or jsonb_array_length(p_value->'items') not between 1 and 50
     or coalesce(p_value->>'discount_minor','') !~ '^\d{1,14}$' or coalesce(p_value->>'tax_bps','') !~ '^\d{1,5}$'
     or coalesce(p_value->>'subtotal_minor','') !~ '^\d{1,18}$' or coalesce(p_value->>'tax_minor','') !~ '^\d{1,18}$'
     or coalesce(p_value->>'total_minor','') !~ '^\d{1,18}$' then return false; end if;
  v_discount := (p_value->>'discount_minor')::numeric; v_tax_bps := (p_value->>'tax_bps')::integer;
  if v_tax_bps not between 0 and 10000 then return false; end if;
  for v_item in select value from jsonb_array_elements(p_value->'items') loop
    if jsonb_typeof(v_item) <> 'object' or coalesce(v_item->>'unit_price_minor','') !~ '^\d{1,14}$'
      or coalesce(v_item->>'quantity','') !~ '^\d{1,6}$' or (v_item->>'quantity')::integer not between 1 and 100000
      or nullif(btrim(v_item->>'description'),'') is null or char_length(v_item->>'description') > 160 then return false; end if;
    v_subtotal := v_subtotal + (v_item->>'unit_price_minor')::numeric * (v_item->>'quantity')::numeric;
  end loop;
  if v_discount > v_subtotal then return false; end if;
  v_tax := trunc(((v_subtotal - v_discount) * v_tax_bps + 5000) / 10000);
  v_total := v_subtotal - v_discount + v_tax;
  return (p_value->>'subtotal_minor')::numeric = v_subtotal
    and (p_value->>'tax_minor')::numeric = v_tax and (p_value->>'total_minor')::numeric = v_total;
end $$;

create or replace function private.valid_proposal_source_ref(p_org_id uuid, p_proposal_id uuid, p_version_id uuid, p_ref text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare v_id uuid;
begin
  if p_ref in ('client:company_name','client:contact_name','client:industry','organization:name','organization:currency_default','template:proposal-v1') then return true; end if;
  if p_ref ~ '^intake:(client_name|client_email|company_name|date_of_call|salesperson_name|client_needs_summary|project_scope|goals_and_objectives|recommended_services|proposed_timeline|estimated_pricing)$' then return true; end if;
  if p_ref ~ '^commercial:(kind|currency|items|discount_minor|tax_bps|subtotal_minor|tax_minor|total_minor|minimum_minor|maximum_minor|payment_schedule|validity_days)$' then return true; end if;
  if p_ref ~ '^evidence:[0-9a-fA-F-]{36}$' then
    v_id := substring(p_ref from 10)::uuid;
    return exists(select 1 from public.supporting_files f where f.org_id=p_org_id and f.proposal_id=p_proposal_id and f.version_id=p_version_id and f.id=v_id and f.state='ready');
  end if;
  return false;
exception when invalid_text_representation then return false;
end $$;

create table public.proposal_section_versions (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null,
  proposal_id uuid not null,
  version_id uuid not null,
  section_key text not null check (section_key in ('executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps')),
  version_no integer not null check (version_no between 1 and 100),
  body text not null check (char_length(body) between 1 and 8000),
  origin text not null check (origin in ('initial','revision','confirmed','manual')),
  candidate_id uuid,
  instruction text not null default '' check (char_length(instruction) <= 2000),
  created_by uuid references public.profiles(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  constraint proposal_section_versions_proposal_fk foreign key (org_id, proposal_id) references public.proposals(org_id, id) on delete restrict,
  constraint proposal_section_versions_version_fk foreign key (org_id, proposal_id, version_id) references public.proposal_versions(org_id, proposal_id, id) on delete restrict,
  constraint proposal_section_versions_uq unique (org_id, version_id, section_key, version_no)
);

create table public.proposal_section_messages (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null,
  proposal_id uuid not null,
  version_id uuid not null,
  section_key text not null check (section_key in ('executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps')),
  role text not null check (role in ('user','assistant')),
  body text not null check (char_length(body) between 1 and 8000),
  section_version_no integer,
  created_by uuid references public.profiles(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  constraint proposal_section_messages_proposal_fk foreign key (org_id, proposal_id) references public.proposals(org_id, id) on delete restrict,
  constraint proposal_section_messages_version_fk foreign key (org_id, proposal_id, version_id) references public.proposal_versions(org_id, proposal_id, id) on delete restrict
);

create table public.proposal_section_selections (
  org_id uuid not null,
  proposal_id uuid not null,
  version_id uuid not null,
  section_key text not null check (section_key in ('executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps')),
  selected_version_no integer not null check (selected_version_no between 1 and 100),
  selected_by uuid not null references public.profiles(id) on delete restrict,
  selected_at timestamptz not null default clock_timestamp(),
  primary key (org_id, version_id, section_key),
  constraint proposal_section_selections_proposal_fk foreign key (org_id, proposal_id) references public.proposals(org_id, id) on delete restrict,
  constraint proposal_section_selections_version_fk foreign key (org_id, proposal_id, version_id) references public.proposal_versions(org_id, proposal_id, id) on delete restrict
);

create index proposal_section_versions_lookup_idx on public.proposal_section_versions (org_id, version_id, section_key, version_no);
create index proposal_section_messages_lookup_idx on public.proposal_section_messages (org_id, version_id, section_key, created_at);

alter table public.proposal_section_versions enable row level security;
alter table public.proposal_section_messages enable row level security;
alter table public.proposal_section_selections enable row level security;
revoke all on public.proposal_section_versions, public.proposal_section_messages, public.proposal_section_selections from public, anon, authenticated;
grant select on public.proposal_section_versions, public.proposal_section_messages, public.proposal_section_selections to authenticated;

create policy proposal_section_versions_read on public.proposal_section_versions for select to authenticated
using (private.can_read_proposal(org_id, proposal_id));
create policy proposal_section_messages_read on public.proposal_section_messages for select to authenticated
using (private.can_read_proposal(org_id, proposal_id));
create policy proposal_section_selections_read on public.proposal_section_selections for select to authenticated
using (private.can_read_proposal(org_id, proposal_id));

create function private.require_draft_lease(
  p_org_id uuid, p_proposal_id uuid, p_version_id uuid, p_client_instance_id uuid, p_token_hash_hex text, p_fence bigint, p_owner_epoch bigint
) returns void language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := private.current_verified_user_id(); v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype;
begin
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
  if not found or v_actor is null or v_p.owner_id<>v_actor or v_p.owner_epoch<>p_owner_epoch or v_p.status<>'draft' or v_p.archived_at is not null or v_p.current_version_id<>p_version_id then
    raise exception 'draft editing denied' using errcode='42501';
  end if;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
  if not found or v_v.submitted_at is not null then raise exception 'draft revision changed' using errcode='40001'; end if;
  perform 1 from public.draft_edit_leases l where l.org_id=p_org_id and l.proposal_id=p_proposal_id and l.version_id=p_version_id
    and l.holder_id=v_actor and l.client_instance_id=p_client_instance_id and l.token_hash=decode(p_token_hash_hex,'hex')
    and l.fence=p_fence and l.owner_epoch=p_owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp() for update;
  if not found then raise exception 'editing lease required' using errcode='42501'; end if;
end $$;

create function private.upsert_canonical_section(p_document jsonb, p_key text, p_body text)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare v_sections jsonb;
begin
  v_sections := coalesce(p_document->'sections','[]'::jsonb);
  if exists(select 1 from jsonb_array_elements(v_sections) e where e->>'key'=p_key) then
    v_sections := (select coalesce(jsonb_agg(case when e->>'key'=p_key then jsonb_build_object('key',p_key,'body',p_body,'sourceRefs',coalesce(e->'sourceRefs','[]'::jsonb)) else e end),'[]'::jsonb) from jsonb_array_elements(v_sections) e);
  else
    v_sections := v_sections || jsonb_build_array(jsonb_build_object('key',p_key,'body',p_body,'sourceRefs','[]'::jsonb));
  end if;
  return jsonb_set(coalesce(p_document,'{"schemaVersion":"proposal-v1","sections":[]}'::jsonb), '{sections}', v_sections, true);
end $$;

create function public.ensure_proposal_section_versions(p_org_id uuid, p_proposal_id uuid, p_version_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.current_verified_user_id();
  v_p public.proposals%rowtype;
  v_v public.proposal_versions%rowtype;
  v_key text;
  v_body text;
  v_candidate public.generation_candidates%rowtype;
  v_keys text[] := array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps'];
begin
  if v_actor is null or not private.can_read_proposal(p_org_id, p_proposal_id) then raise exception 'proposal unavailable' using errcode='42501'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id;
  if v_p.id is null or v_v.id is null or v_p.current_version_id<>p_version_id then raise exception 'proposal unavailable' using errcode='42501'; end if;
  select * into v_candidate from public.generation_candidates c
    where c.org_id=p_org_id and c.proposal_id=p_proposal_id and c.version_id=p_version_id and c.kind='generate_full' and c.state in ('pending','accepted')
    order by c.created_at desc limit 1;
  foreach v_key in array v_keys loop
    select e->>'body' into v_body from jsonb_array_elements(coalesce(v_v.proposal_document->'sections','[]'::jsonb)) e where e->>'key'=v_key;
    if nullif(btrim(coalesce(v_body,'')),'') is null and v_candidate.id is not null then
      select e->>'body' into v_body from jsonb_array_elements(coalesce(v_candidate.document->'sections','[]'::jsonb)) e where e->>'key'=v_key;
    end if;
    if nullif(btrim(coalesce(v_body,'')),'') is not null then
      insert into public.proposal_section_versions(org_id,proposal_id,version_id,section_key,version_no,body,origin,candidate_id,created_by)
      values (p_org_id,p_proposal_id,p_version_id,v_key,1,left(v_body,8000),'initial',v_candidate.id,v_actor)
      on conflict (org_id, version_id, section_key, version_no) do nothing;
      if exists(select 1 from jsonb_array_elements(coalesce(v_v.proposal_document->'sections','[]'::jsonb)) e where e->>'key'=v_key and nullif(btrim(e->>'body'),'') is not null)
        and not exists(select 1 from public.proposal_section_selections s where s.org_id=p_org_id and s.version_id=p_version_id and s.section_key=v_key) then
        insert into public.proposal_section_selections(org_id,proposal_id,version_id,section_key,selected_version_no,selected_by)
        values (p_org_id,p_proposal_id,p_version_id,v_key,1,v_actor)
        on conflict do nothing;
      end if;
    end if;
  end loop;
  return jsonb_build_object(
    'versions', coalesce((select jsonb_agg(jsonb_build_object('sectionKey',section_key,'versionNo',version_no,'body',body,'origin',origin,'candidateId',candidate_id,'instruction',instruction,'createdAt',created_at) order by section_key, version_no) from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id), '[]'::jsonb),
    'messages', coalesce((select jsonb_agg(jsonb_build_object('id',id,'sectionKey',section_key,'role',role,'body',body,'sectionVersionNo',section_version_no,'createdAt',created_at) order by created_at) from public.proposal_section_messages where org_id=p_org_id and version_id=p_version_id), '[]'::jsonb),
    'selections', coalesce((select jsonb_agg(jsonb_build_object('sectionKey',section_key,'selectedVersionNo',selected_version_no) order by section_key) from public.proposal_section_selections where org_id=p_org_id and version_id=p_version_id), '[]'::jsonb)
  );
end $$;

create function public.record_proposal_section_message(
  p_org_id uuid, p_proposal_id uuid, p_version_id uuid, p_client_instance_id uuid, p_token_hash_hex text, p_fence bigint, p_owner_epoch bigint,
  p_section_key text, p_role text, p_body text, p_section_version_no integer default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := private.current_verified_user_id(); v_id uuid;
begin
  perform private.require_draft_lease(p_org_id,p_proposal_id,p_version_id,p_client_instance_id,p_token_hash_hex,p_fence,p_owner_epoch);
  if p_section_key not in ('executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps')
    or p_role not in ('user','assistant') or nullif(btrim(p_body),'') is null or char_length(p_body)>8000 then
    raise exception 'invalid section message' using errcode='22023';
  end if;
  insert into public.proposal_section_messages(org_id,proposal_id,version_id,section_key,role,body,section_version_no,created_by)
  values (p_org_id,p_proposal_id,p_version_id,p_section_key,p_role,p_body,p_section_version_no,v_actor)
  returning id into v_id;
  return v_id;
end $$;

create function public.record_proposal_section_revision(
  p_org_id uuid, p_proposal_id uuid, p_version_id uuid, p_client_instance_id uuid, p_token_hash_hex text, p_fence bigint, p_owner_epoch bigint,
  p_section_key text, p_body text, p_instruction text, p_candidate_id uuid
) returns integer language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := private.current_verified_user_id(); v_next integer;
begin
  perform private.require_draft_lease(p_org_id,p_proposal_id,p_version_id,p_client_instance_id,p_token_hash_hex,p_fence,p_owner_epoch);
  if p_section_key not in ('executive_summary','objectives','solution','scope','deliverables','assumptions','next_steps')
    or nullif(btrim(p_body),'') is null or char_length(p_body)>8000 or char_length(coalesce(p_instruction,''))>2000 then
    raise exception 'invalid section revision' using errcode='22023';
  end if;
  if p_candidate_id is not null and not exists(select 1 from public.generation_candidates c where c.org_id=p_org_id and c.proposal_id=p_proposal_id and c.version_id=p_version_id and c.id=p_candidate_id) then
    raise exception 'section revision candidate unavailable' using errcode='42501';
  end if;
  select coalesce(max(version_no),0)+1 into v_next from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key=p_section_key;
  insert into public.proposal_section_versions(org_id,proposal_id,version_id,section_key,version_no,body,origin,candidate_id,instruction,created_by)
  values (p_org_id,p_proposal_id,p_version_id,p_section_key,v_next,p_body,'revision',p_candidate_id,coalesce(p_instruction,''),v_actor);
  insert into public.proposal_section_messages(org_id,proposal_id,version_id,section_key,role,body,section_version_no,created_by)
  values (p_org_id,p_proposal_id,p_version_id,p_section_key,'assistant',p_body,v_next,v_actor);
  return v_next;
end $$;

create function public.select_proposal_section_version(
  p_org_id uuid, p_proposal_id uuid, p_version_id uuid, p_client_instance_id uuid, p_token_hash_hex text, p_fence bigint, p_owner_epoch bigint, p_expected_revision bigint,
  p_section_key text, p_section_version_no integer
) returns bigint language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.current_verified_user_id();
  v_v public.proposal_versions%rowtype;
  v_body text;
  v_revision bigint;
begin
  perform private.require_draft_lease(p_org_id,p_proposal_id,p_version_id,p_client_instance_id,p_token_hash_hex,p_fence,p_owner_epoch);
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
  if v_v.revision<>p_expected_revision then raise exception 'draft revision changed' using errcode='40001'; end if;
  select body into v_body from public.proposal_section_versions
    where org_id=p_org_id and version_id=p_version_id and section_key=p_section_key and version_no=p_section_version_no;
  if v_body is null then raise exception 'section version unavailable' using errcode='22023'; end if;
  update public.proposal_versions set
    proposal_document = private.upsert_canonical_section(coalesce(proposal_document,'{"schemaVersion":"proposal-v1","sections":[]}'::jsonb), p_section_key, v_body),
    revision = revision+1, updated_at=clock_timestamp()
  where org_id=p_org_id and proposal_id=p_proposal_id and id=p_version_id
  returning revision into v_revision;
  insert into public.proposal_section_selections(org_id,proposal_id,version_id,section_key,selected_version_no,selected_by,selected_at)
  values (p_org_id,p_proposal_id,p_version_id,p_section_key,p_section_version_no,v_actor,clock_timestamp())
  on conflict (org_id, version_id, section_key) do update set selected_version_no=excluded.selected_version_no, selected_by=excluded.selected_by, selected_at=excluded.selected_at;
  insert into public.proposal_contributors(org_id,proposal_id,user_id,first_contributed_at,last_contributed_at)
    values (p_org_id,p_proposal_id,v_actor,clock_timestamp(),clock_timestamp())
    on conflict (org_id,proposal_id,user_id) do update set last_contributed_at=excluded.last_contributed_at;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id)
    values (p_org_id,v_actor,'proposal.section_version_selected','proposal_version',p_version_id,jsonb_build_object('section_key',p_section_key,'section_version_no',p_section_version_no,'revision',v_revision),p_proposal_id,p_version_id);
  if not exists (
    select 1 from unnest(array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps']) as needed(section_key)
    where not exists (select 1 from public.proposal_section_selections s where s.org_id=p_org_id and s.version_id=p_version_id and s.section_key=needed.section_key)
  ) then
    update public.generation_candidates set state='accepted', resolved_at=clock_timestamp()
      where org_id=p_org_id and proposal_id=p_proposal_id and version_id=p_version_id and kind='generate_full' and state='pending';
    update public.generation_operations set status='accepted', updated_at=clock_timestamp()
      where org_id=p_org_id and proposal_id=p_proposal_id and version_id=p_version_id and kind='generate_full' and status='succeeded';
  end if;
  return v_revision;
end $$;

create function public.refresh_canonical_proposal_sections(
  p_org_id uuid, p_proposal_id uuid, p_version_id uuid, p_client_instance_id uuid, p_token_hash_hex text, p_fence bigint, p_owner_epoch bigint, p_expected_revision bigint,
  p_timeline text, p_investment text, p_terms text
) returns bigint language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := private.current_verified_user_id(); v_v public.proposal_versions%rowtype; v_doc jsonb; v_revision bigint; v_next integer;
begin
  perform private.require_draft_lease(p_org_id,p_proposal_id,p_version_id,p_client_instance_id,p_token_hash_hex,p_fence,p_owner_epoch);
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
  if v_v.revision<>p_expected_revision then raise exception 'draft revision changed' using errcode='40001'; end if;
  if char_length(coalesce(p_timeline,''))>8000 or char_length(coalesce(p_investment,''))>8000 or char_length(coalesce(p_terms,''))>8000 then
    raise exception 'canonical section text is too long' using errcode='22023';
  end if;
  if v_v.commercial->>'kind' in ('fixed','range') and position(coalesce(v_v.commercial->>'currency','') in coalesce(p_investment,'')) = 0 then
    raise exception 'canonical investment text does not match the saved currency' using errcode='22023';
  end if;
  v_doc := coalesce(v_v.proposal_document,'{"schemaVersion":"proposal-v1","sections":[]}'::jsonb);
  if nullif(btrim(p_timeline),'') is not null then v_doc := private.upsert_canonical_section(v_doc,'timeline',p_timeline); end if;
  if nullif(btrim(p_investment),'') is not null then v_doc := private.upsert_canonical_section(v_doc,'investment',p_investment); end if;
  if nullif(btrim(p_terms),'') is not null then v_doc := private.upsert_canonical_section(v_doc,'terms',p_terms); end if;
  update public.proposal_versions set proposal_document=v_doc, revision=revision+1, updated_at=clock_timestamp()
    where org_id=p_org_id and proposal_id=p_proposal_id and id=p_version_id returning revision into v_revision;
  if nullif(btrim(p_timeline),'') is not null and not exists(select 1 from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='timeline' and body=p_timeline) then
    select coalesce(max(version_no),0)+1 into v_next from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='timeline';
    insert into public.proposal_section_versions(org_id,proposal_id,version_id,section_key,version_no,body,origin,created_by)
      values (p_org_id,p_proposal_id,p_version_id,'timeline', case when exists(select 1 from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='timeline' and version_no=1) then v_next else 1 end, p_timeline, 'confirmed', v_actor);
  end if;
  if nullif(btrim(p_investment),'') is not null and not exists(select 1 from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='investment' and body=p_investment) then
    select coalesce(max(version_no),0)+1 into v_next from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='investment';
    insert into public.proposal_section_versions(org_id,proposal_id,version_id,section_key,version_no,body,origin,created_by)
      values (p_org_id,p_proposal_id,p_version_id,'investment', case when exists(select 1 from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='investment' and version_no=1) then v_next else 1 end, p_investment, 'confirmed', v_actor);
  end if;
  if nullif(btrim(p_terms),'') is not null and not exists(select 1 from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='terms' and body=p_terms) then
    select coalesce(max(version_no),0)+1 into v_next from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='terms';
    insert into public.proposal_section_versions(org_id,proposal_id,version_id,section_key,version_no,body,origin,created_by)
      values (p_org_id,p_proposal_id,p_version_id,'terms', case when exists(select 1 from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='terms' and version_no=1) then v_next else 1 end, p_terms, 'confirmed', v_actor);
  end if;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id)
    values (p_org_id,v_actor,'proposal.canonical_sections_refreshed','proposal_version',p_version_id,jsonb_build_object('revision',v_revision),p_proposal_id,p_version_id);
  return v_revision;
end $$;

revoke all on function private.require_draft_lease(uuid,uuid,uuid,uuid,text,bigint,bigint), private.upsert_canonical_section(jsonb,text,text) from public, anon, authenticated;
revoke all on function public.ensure_proposal_section_versions(uuid,uuid,uuid),
  public.record_proposal_section_message(uuid,uuid,uuid,uuid,text,bigint,bigint,text,text,text,integer),
  public.record_proposal_section_revision(uuid,uuid,uuid,uuid,text,bigint,bigint,text,text,text,uuid),
  public.select_proposal_section_version(uuid,uuid,uuid,uuid,text,bigint,bigint,bigint,text,integer),
  public.refresh_canonical_proposal_sections(uuid,uuid,uuid,uuid,text,bigint,bigint,bigint,text,text,text)
  from public, anon;
grant execute on function public.ensure_proposal_section_versions(uuid,uuid,uuid),
  public.record_proposal_section_message(uuid,uuid,uuid,uuid,text,bigint,bigint,text,text,text,integer),
  public.record_proposal_section_revision(uuid,uuid,uuid,uuid,text,bigint,bigint,text,text,text,uuid),
  public.select_proposal_section_version(uuid,uuid,uuid,uuid,text,bigint,bigint,bigint,text,integer),
  public.refresh_canonical_proposal_sections(uuid,uuid,uuid,uuid,text,bigint,bigint,bigint,text,text,text)
  to authenticated;
