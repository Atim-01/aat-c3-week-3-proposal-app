-- Phase 4 immutable submission, independent decisions, and revision lineage.
-- The proposal status enum was extended in the preceding migration so these
-- functions can use new values safely on PostgreSQL versions requiring commit.

alter table public.proposal_versions
  add column client_snapshot jsonb not null default '{}'::jsonb,
  add column document_gaps jsonb not null default '[]'::jsonb,
  add column document_warnings jsonb not null default '[]'::jsonb,
  add column required_source_digests jsonb not null default '[]'::jsonb,
  add column branding_snapshot jsonb,
  add column submitted_at timestamptz,
  add column submitted_by uuid,
  add column submission_request_id uuid,
  add column frozen_snapshot jsonb,
  add column snapshot_hash bytea,
  add constraint proposal_versions_client_snapshot_object check (jsonb_typeof(client_snapshot) = 'object'),
  add constraint proposal_versions_document_gaps_array check (jsonb_typeof(document_gaps) = 'array' and pg_column_size(document_gaps) <= 65536),
  add constraint proposal_versions_document_warnings_array check (jsonb_typeof(document_warnings) = 'array' and pg_column_size(document_warnings) <= 65536),
  add constraint proposal_versions_required_sources_array check (jsonb_typeof(required_source_digests) = 'array' and pg_column_size(required_source_digests) <= 65536),
  add constraint proposal_versions_branding_snapshot_object check (branding_snapshot is null or jsonb_typeof(branding_snapshot) = 'object'),
  add constraint proposal_versions_frozen_pair check (
    (submitted_at is null and submitted_by is null and submission_request_id is null and frozen_snapshot is null and snapshot_hash is null)
    or (submitted_at is not null and submitted_by is not null and submission_request_id is not null and jsonb_typeof(frozen_snapshot) = 'object' and snapshot_hash is not null and octet_length(snapshot_hash) = 32)
  ),
  add constraint proposal_versions_submitted_by_member_fk foreign key (org_id, submitted_by)
    references public.memberships(org_id, user_id) on delete restrict;

update public.proposal_versions v
set client_snapshot = jsonb_build_object(
  'companyName', coalesce(nullif(btrim(v.intake->>'company_name'), ''), c.company_name),
  'contactName', coalesce(nullif(btrim(v.intake->>'client_name'), ''), c.contact_name),
  'contactEmail', coalesce(nullif(lower(btrim(v.intake->>'client_email')), ''), c.contact_email),
  'industry', c.industry
)
from public.proposals p
join public.clients c on c.org_id = p.org_id and c.id = p.client_id
where p.org_id = v.org_id and p.id = v.proposal_id;

create or replace function private.canonical_jsonb(p_value jsonb)
returns text language plpgsql immutable set search_path = '' as $$
declare v_type text; v_result text;
begin
  if p_value is null then return 'null'; end if;
  v_type := jsonb_typeof(p_value);
  if v_type = 'object' then
    select '{' || coalesce(string_agg(to_json(e.key)::text || ':' || private.canonical_jsonb(e.value), ',' order by e.key collate "C"), '') || '}'
      into v_result from jsonb_each(p_value) e;
    return v_result;
  elsif v_type = 'array' then
    select '[' || coalesce(string_agg(private.canonical_jsonb(e.value), ',' order by e.ordinality), '') || ']'
      into v_result from jsonb_array_elements(p_value) with ordinality e(value, ordinality);
    return v_result;
  end if;
  return p_value::text;
end $$;

create function private.proposal_snapshot_hash(p_snapshot jsonb)
returns bytea language sql immutable set search_path = '' as $$
  select extensions.digest(convert_to(private.canonical_jsonb(p_snapshot), 'UTF8'), 'sha256')
$$;

create function private.can_read_proposal(p_org_id uuid, p_proposal_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.proposals p
    where p.org_id = p_org_id and p.id = p_proposal_id
      and private.is_active_member(p_org_id)
      and (private.current_role(p_org_id) in ('owner','admin','manager') or p.owner_id = (select auth.uid()) or p.created_by = (select auth.uid()))
  )
$$;

create function private.is_canonical_submission_commercial(p_value jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare v_kind text; v_currency text; v_item jsonb; v_subtotal numeric := 0; v_discount numeric; v_tax_bps integer; v_tax numeric; v_total numeric; v_min numeric; v_max numeric;
begin
  if jsonb_typeof(p_value) <> 'object' then return false; end if;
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

create function private.valid_proposal_source_ref(p_org_id uuid, p_proposal_id uuid, p_version_id uuid, p_ref text)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare v_id uuid;
begin
  if p_ref in ('client:company_name','client:contact_name','client:industry','organization:name','organization:currency_default','template:proposal-v1') then return true; end if;
  if p_ref ~ '^intake:(client_name|client_email|company_name|date_of_call|salesperson_name|client_needs_summary|project_scope|goals_and_objectives|recommended_services|proposed_timeline|estimated_pricing)$' then return true; end if;
  if p_ref ~ '^commercial:(kind|currency|items|discount_minor|tax_bps|subtotal_minor|tax_minor|total_minor|minimum_minor|maximum_minor)$' then return true; end if;
  if p_ref ~ '^evidence:[0-9a-fA-F-]{36}$' then
    v_id := substring(p_ref from 10)::uuid;
    return exists(select 1 from public.supporting_files f where f.org_id=p_org_id and f.proposal_id=p_proposal_id and f.version_id=p_version_id and f.id=v_id and f.state='ready');
  end if;
  return false;
exception when invalid_text_representation then return false;
end $$;

create table public.proposal_review_assignments (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null,
  proposal_id uuid not null,
  version_id uuid not null,
  assignment_no integer not null check (assignment_no > 0),
  reviewer_id uuid not null,
  assigned_by uuid not null,
  reason text not null check (char_length(btrim(reason)) between 8 and 500),
  assigned_at timestamptz not null default clock_timestamp(),
  unique (org_id, proposal_id, version_id, assignment_no),
  unique (org_id, proposal_id, version_id, id),
  foreign key (org_id, proposal_id, version_id) references public.proposal_versions(org_id, proposal_id, id) on delete restrict,
  foreign key (org_id, reviewer_id) references public.memberships(org_id, user_id) on delete restrict,
  foreign key (org_id, assigned_by) references public.memberships(org_id, user_id) on delete restrict
);
create index proposal_review_assignments_reviewer_idx on public.proposal_review_assignments(org_id, reviewer_id, assigned_at desc);

create table public.approval_decisions (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null,
  proposal_id uuid not null,
  version_id uuid not null,
  assignment_id uuid not null,
  actor_id uuid not null,
  decision text not null check (decision in ('approved','changes_requested','rejected')),
  content_hash bytea not null check (octet_length(content_hash)=32),
  request_key uuid not null,
  reason text not null default '' check (char_length(reason) <= 2000),
  approval_note text not null default '' check (char_length(approval_note) <= 1000),
  created_at timestamptz not null default clock_timestamp(),
  unique (org_id, proposal_id, version_id),
  unique (org_id, actor_id, request_key),
  foreign key (org_id, proposal_id, version_id) references public.proposal_versions(org_id, proposal_id, id) on delete restrict,
  foreign key (org_id, proposal_id, version_id, assignment_id) references public.proposal_review_assignments(org_id, proposal_id, version_id, id) on delete restrict,
  foreign key (org_id, actor_id) references public.memberships(org_id, user_id) on delete restrict,
  constraint approval_reason_required check (decision='approved' or char_length(btrim(reason)) between 8 and 2000),
  constraint approval_note_only check (decision='approved' or approval_note='')
);
create index approval_decisions_proposal_history_idx on public.approval_decisions(org_id, proposal_id, created_at desc);

create table public.proposal_revision_requests (
  org_id uuid not null,
  proposal_id uuid not null,
  request_key uuid not null,
  requested_by uuid not null,
  source_version_id uuid not null,
  source_content_hash bytea not null check (octet_length(source_content_hash)=32),
  new_version_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (org_id, proposal_id, request_key),
  unique (org_id, proposal_id, new_version_id),
  foreign key (org_id, proposal_id, source_version_id) references public.proposal_versions(org_id, proposal_id, id) on delete restrict,
  foreign key (org_id, proposal_id, new_version_id) references public.proposal_versions(org_id, proposal_id, id) on delete restrict,
  foreign key (org_id, requested_by) references public.memberships(org_id, user_id) on delete restrict
);

alter table public.proposal_review_assignments enable row level security;
alter table public.approval_decisions enable row level security;
alter table public.proposal_revision_requests enable row level security;
revoke all on public.proposal_review_assignments, public.approval_decisions, public.proposal_revision_requests from public, anon, authenticated, service_role;
grant select on public.proposal_review_assignments, public.approval_decisions to authenticated;
create policy proposal_review_assignments_read_authorized on public.proposal_review_assignments for select to authenticated using (private.can_read_proposal(org_id, proposal_id));
create policy approval_decisions_read_authorized on public.approval_decisions for select to authenticated using (private.can_read_proposal(org_id, proposal_id));
revoke all on function private.canonical_jsonb(jsonb), private.proposal_snapshot_hash(jsonb), private.is_canonical_submission_commercial(jsonb), private.valid_proposal_source_ref(uuid,uuid,uuid,text), private.can_read_proposal(uuid,uuid) from public, anon;
grant execute on function private.can_read_proposal(uuid,uuid) to authenticated;

create function private.sync_draft_client_snapshot()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_client public.clients%rowtype; v_industry text;
begin
  if tg_op='INSERT' and new.client_snapshot is distinct from '{}'::jsonb then return new; end if;
  if new.submitted_at is not null then return new; end if;
  select c.* into v_client from public.proposals p join public.clients c on c.org_id=p.org_id and c.id=p.client_id where p.org_id=new.org_id and p.id=new.proposal_id;
  v_industry := coalesce(nullif(new.client_snapshot->>'industry',''), v_client.industry, '');
  new.client_snapshot := jsonb_build_object(
    'companyName', coalesce(nullif(btrim(new.intake->>'company_name'),''), v_client.company_name, ''),
    'contactName', coalesce(nullif(btrim(new.intake->>'client_name'),''), v_client.contact_name, ''),
    'contactEmail', coalesce(nullif(lower(btrim(new.intake->>'client_email')),''), v_client.contact_email, ''),
    'industry', v_industry
  );
  return new;
end $$;
create trigger proposal_versions_sync_client_snapshot before insert or update of intake,client_snapshot on public.proposal_versions for each row execute function private.sync_draft_client_snapshot();

create function private.guard_frozen_proposal_version()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op='DELETE' then
    if old.submitted_at is not null then raise exception 'submitted proposal version is immutable' using errcode='42501'; end if;
    return old;
  end if;
  if old.version_no is distinct from new.version_no then raise exception 'proposal version number is immutable' using errcode='42501'; end if;
  if old.submitted_at is not null and (
    old.revision is distinct from new.revision or old.intake is distinct from new.intake or old.commercial is distinct from new.commercial
    or old.proposal_document is distinct from new.proposal_document or old.client_snapshot is distinct from new.client_snapshot
    or old.document_gaps is distinct from new.document_gaps or old.document_warnings is distinct from new.document_warnings
    or old.required_source_digests is distinct from new.required_source_digests or old.branding_snapshot is distinct from new.branding_snapshot
    or old.submitted_at is distinct from new.submitted_at or old.submitted_by is distinct from new.submitted_by
    or old.submission_request_id is distinct from new.submission_request_id or old.frozen_snapshot is distinct from new.frozen_snapshot
    or old.snapshot_hash is distinct from new.snapshot_hash
  ) then raise exception 'submitted proposal version is immutable' using errcode='42501'; end if;
  if old.submitted_at is null and new.submitted_at is not null then
    if coalesce(current_setting('proposal.phase4_transition',true),'') <> 'submit'
      or new.frozen_snapshot is null or new.snapshot_hash is null
      or new.snapshot_hash is distinct from private.proposal_snapshot_hash(new.frozen_snapshot) then
      raise exception 'invalid proposal freeze' using errcode='42501';
    end if;
  end if;
  return new;
end $$;
create trigger proposal_versions_frozen_guard before update or delete on public.proposal_versions for each row execute function private.guard_frozen_proposal_version();

create function private.guard_proposal_lifecycle_transition()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_transition text;
begin
  v_transition := coalesce(current_setting('proposal.lifecycle_transition',true),'');
  if new.status is distinct from old.status then
    if old.status='draft' and new.status='archived' and new.archived_at is not null then return new; end if;
    if old.status='draft' and new.status='in_review' and v_transition='submit'
      and new.current_version_id=old.current_version_id and exists(select 1 from public.proposal_versions v where v.org_id=new.org_id and v.proposal_id=new.id and v.id=new.current_version_id and v.submitted_at is not null and v.snapshot_hash is not null) then return new; end if;
    if old.status='in_review' and new.status in ('approved','changes_requested','rejected') and v_transition='decision'
      and new.current_version_id=old.current_version_id and exists(select 1 from public.approval_decisions d where d.org_id=new.org_id and d.proposal_id=new.id and d.version_id=new.current_version_id and d.decision=new.status::text) then return new; end if;
    if old.status in ('approved','changes_requested','rejected') and new.status='draft' and v_transition='new_revision'
      and new.current_version_id is distinct from old.current_version_id and exists(select 1 from public.proposal_versions v where v.org_id=new.org_id and v.proposal_id=new.id and v.id=new.current_version_id and v.submitted_at is null) then return new; end if;
    raise exception 'invalid proposal lifecycle transition' using errcode='42501';
  elsif new.current_version_id is distinct from old.current_version_id then
    if v_transition<>'new_revision' or old.status not in ('approved','changes_requested','rejected') or new.status<>'draft' then raise exception 'invalid current proposal version change' using errcode='42501'; end if;
  end if;
  if old.archived_at is not null and new.archived_at is distinct from old.archived_at then raise exception 'archived proposal is immutable' using errcode='42501'; end if;
  return new;
end $$;
create trigger proposals_lifecycle_guard before update on public.proposals for each row execute function private.guard_proposal_lifecycle_transition();

create function private.guard_frozen_supporting_file()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_submitted timestamptz;
begin
  select v.submitted_at into v_submitted from public.proposal_versions v where v.org_id=old.org_id and v.proposal_id=old.proposal_id and v.id=old.version_id;
  if v_submitted is not null then raise exception 'source reference on submitted proposal is immutable' using errcode='42501'; end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
create trigger supporting_files_frozen_guard before update or delete on public.supporting_files for each row execute function private.guard_frozen_supporting_file();

create function private.guard_append_only_review_record()
returns trigger language plpgsql security definer set search_path = '' as $$
begin raise exception 'review history is append-only' using errcode='42501'; end $$;
create trigger approval_decisions_append_only before update or delete on public.approval_decisions for each row execute function private.guard_append_only_review_record();
create trigger proposal_review_assignments_append_only before update or delete on public.proposal_review_assignments for each row execute function private.guard_append_only_review_record();

create function private.proposal_submission_blockers(p_org_id uuid,p_proposal_id uuid,p_version_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype; v_client public.clients%rowtype; v_blockers jsonb := '[]'::jsonb; v_section jsonb; v_ref text; v_gap jsonb; v_field text; v_body text; v_count integer; v_required text[] := array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps'];
begin
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id;
  if v_p.id is null or v_v.id is null or v_p.current_version_id<>p_version_id or v_p.archived_at is not null or v_p.status<>'draft' or v_v.submitted_at is not null then
    return jsonb_build_array(jsonb_build_object('code','proposal_not_mutable','message','Only the current unarchived draft can be submitted.'));
  end if;
  select * into v_client from public.clients c where c.org_id=p_org_id and c.id=v_p.client_id and c.archived_at is null;
  if not found then v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','client_unavailable','message','The proposal client is archived or unavailable.')); end if;
  if nullif(btrim(v_v.client_snapshot->>'companyName'),'') is null or nullif(btrim(v_v.client_snapshot->>'contactName'),'') is null then
    v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','client_identity_missing','message','Confirm the client company and contact name before submission.'));
  end if;
  if nullif(btrim(v_v.intake->>'client_needs_summary'),'') is null then v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','needs_missing','message','Add a client needs summary.')); end if;
  if nullif(btrim(v_v.intake->>'project_scope'),'') is null then v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','scope_missing','message','Add a project scope.')); end if;
  if nullif(btrim(v_v.intake->>'goals_and_objectives'),'') is null then v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','objectives_missing','message','Add project objectives.')); end if;
  if nullif(btrim(v_v.intake->>'recommended_services'),'') is null then v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','deliverables_missing','message','Add recommended services or deliverables.')); end if;
  if nullif(btrim(v_v.intake->>'proposed_timeline'),'') is null or nullif(btrim(v_v.intake->>'proposed_timeline'),'') !~* '^(tbd|to be confirmed|not confirmed)$' and nullif(btrim(v_v.intake->>'proposed_timeline'),'') ~* '^(unknown|n/a)$' then
    v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','timeline_missing','message','Enter a proposed timeline or explicitly mark it TBD.'));
  end if;
  if not private.is_canonical_submission_commercial(v_v.commercial) then v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','commercial_invalid','message','Canonical pricing is invalid. Save corrected fixed, range or TBD pricing before submission.')); end if;
  if jsonb_typeof(v_v.proposal_document->'sections')<>'array' or jsonb_array_length(coalesce(v_v.proposal_document->'sections','[]'::jsonb))<>10 then
    v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','sections_incomplete','message','All ten required proposal sections must be present exactly once.'));
  else
    foreach v_field in array v_required loop
      select count(*), max(s->>'body') into v_count,v_body from jsonb_array_elements(v_v.proposal_document->'sections') s where s->>'key'=v_field;
      if v_count<>1 or nullif(btrim(coalesce(v_body,'')),'') is null then v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','section_incomplete','section',v_field,'message','Complete the '||replace(v_field,'_',' ')||' section.')); end if;
    end loop;
    if exists(select 1 from jsonb_array_elements(v_v.proposal_document->'sections') s where coalesce(s->>'key','')<>all(v_required)) then v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','section_unknown','message','Remove unsupported proposal section keys before submission.')); end if;
    for v_section in select value from jsonb_array_elements(v_v.proposal_document->'sections') loop
      if jsonb_typeof(v_section->'sourceRefs')<>'array' then v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','source_refs_invalid','message','A proposal section has invalid source references.'));
      else
        for v_ref in select jsonb_array_elements_text(v_section->'sourceRefs') loop
          if not private.valid_proposal_source_ref(p_org_id,p_proposal_id,p_version_id,v_ref) then v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','source_not_ready','message','A proposal citation is unavailable or is not authorized for this version.')); exit; end if;
        end loop;
      end if;
    end loop;
  end if;
  if exists(select 1 from public.supporting_files f where f.org_id=p_org_id and f.proposal_id=p_proposal_id and f.version_id=p_version_id and f.state<>'ready') then
    v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','source_processing','message','Wait for every current-version supporting file to finish processing or remove the failed reservation.'));
  end if;
  if jsonb_typeof(v_v.required_source_digests)<>'array' then
    v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','source_recheck_invalid','message','Source reattachment requirements could not be verified.'));
  elsif exists(
    select 1 from jsonb_array_elements(v_v.required_source_digests) r
    where not exists(select 1 from public.supporting_files f where f.org_id=p_org_id and f.proposal_id=p_proposal_id and f.version_id=p_version_id and f.state='ready' and encode(f.sha256,'hex')=r->>'sha256')
  ) then v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','source_reattachment_required','message','Reattach and verify every source file from the previous approved version.'));
  end if;
  for v_gap in select value from jsonb_array_elements(coalesce(v_v.document_gaps,'[]'::jsonb)) where value->>'severity'='blocking' loop
    v_field:=v_gap->>'field';
    if v_field like 'section:%' then
      select max(s->>'body') into v_body from jsonb_array_elements(coalesce(v_v.proposal_document->'sections','[]'::jsonb)) s where s->>'key'=substring(v_field from 9);
    elsif v_field in ('client_needs_summary','project_scope','goals_and_objectives','recommended_services','proposed_timeline','estimated_pricing') then v_body:=v_v.intake->>v_field;
    elsif v_field='commercial' then v_body:=v_v.commercial->>'kind';
    else v_body:=null;
    end if;
    if nullif(btrim(coalesce(v_body,'')),'') is null then v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','blocking_gap','field',v_field,'message',left(coalesce(v_gap->>'message','Resolve a blocking information gap.'),500))); end if;
  end loop;
  return v_blockers;
end $$;

create function private.proposal_submission_warnings(p_org_id uuid,p_proposal_id uuid,p_version_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_v public.proposal_versions%rowtype; v_result jsonb := '[]'::jsonb; v_item jsonb;
begin
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id;
  for v_item in select value from jsonb_array_elements(coalesce(v_v.document_warnings,'[]'::jsonb)) loop v_result:=v_result||jsonb_build_array(left(coalesce(v_item#>>'{}','Review this warning.'),500)); end loop;
  for v_item in select value from jsonb_array_elements(coalesce(v_v.document_gaps,'[]'::jsonb)) where value->>'severity'<>'blocking' loop
    v_result:=v_result||jsonb_build_array(left(coalesce(v_item->>'message','Review this information gap.'),500));
  end loop;
  if exists(select 1 from public.generation_candidates c where c.org_id=p_org_id and c.proposal_id=p_proposal_id and c.version_id=p_version_id and c.state='pending')
    or exists(select 1 from public.generation_operations g where g.org_id=p_org_id and g.proposal_id=p_proposal_id and g.version_id=p_version_id and g.status in ('queued','running','unknown')) then
    v_result:=v_result||jsonb_build_array('Pending or uncertain generation work will be marked stale when this exact version is frozen. Its result will not be applied to the submitted proposal.');
  end if;
  if coalesce(v_v.intake->>'proposed_timeline','') ~* '^(tbd|to be confirmed|not confirmed)$' then v_result:=v_result||jsonb_build_array('The timeline is explicitly unconfirmed and is labelled TBD in the frozen proposal.'); end if;
  if v_v.commercial->>'kind'='fixed' and coalesce((v_v.commercial->>'tax_bps')::integer,0)=0 then v_result:=v_result||jsonb_build_array('No tax amount is configured. Tax treatment remains unconfirmed; no rate is inferred.'); end if;
  v_result:=v_result||jsonb_build_array('No managed organization terms are configured. The terms section remains subject to human review and does not create a contractual commitment.');
  return v_result;
end $$;

create function private.build_proposal_approval_snapshot(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_reviewer_id uuid,p_submitted_at timestamptz)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype; v_c public.clients%rowtype; v_o public.organizations%rowtype; v_profile public.profiles%rowtype; v_org_settings public.organization_settings%rowtype; v_branding jsonb; v_sections jsonb; v_sources jsonb; v_facts jsonb; v_review_warnings jsonb;
begin
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id;
  select * into v_c from public.clients c where c.org_id=p_org_id and c.id=v_p.client_id;
  select * into v_o from public.organizations o where o.id=p_org_id;
  select * into v_profile from public.profiles pr where pr.id=v_p.owner_id;
  select * into v_org_settings from public.organization_settings s where s.org_id=p_org_id;
  v_branding:=coalesce(v_v.branding_snapshot,jsonb_build_object('organizationName',v_o.display_name,'logoPath',null,'templateVersion','proposal-template-v1','primaryColor','#14324a','accentColor','#187e83'));
  select coalesce(jsonb_agg(jsonb_build_object('key',s->>'key','body',s->>'body') order by array_position(array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps'],s->>'key')),'[]'::jsonb)
    into v_sections from jsonb_array_elements(v_v.proposal_document->'sections') s;
  select coalesce(jsonb_agg(jsonb_build_object('fileName',f.original_name,'mimeType',f.mime_type,'sha256',encode(f.sha256,'hex')) order by f.original_name,encode(f.sha256,'hex')),'[]'::jsonb)
    into v_sources from public.supporting_files f where f.org_id=p_org_id and f.proposal_id=p_proposal_id and f.version_id=p_version_id and f.state='ready';
  v_facts:=jsonb_build_object('dateOfCall',nullif(v_v.intake->>'date_of_call',''),'clientNeedsSummary',v_v.intake->>'client_needs_summary','projectScope',v_v.intake->>'project_scope','goalsAndObjectives',v_v.intake->>'goals_and_objectives','recommendedServices',v_v.intake->>'recommended_services','proposedTimeline',v_v.intake->>'proposed_timeline','timelineConfirmed',not (coalesce(v_v.intake->>'proposed_timeline','') ~* '^(tbd|to be confirmed|not confirmed)$'));
  v_review_warnings:=private.proposal_submission_warnings(p_org_id,p_proposal_id,p_version_id);
  return jsonb_build_object(
    'schemaVersion','proposal-approval-v1',
    'organization',jsonb_build_object('id',p_org_id,'displayName',v_branding->>'organizationName','branding',v_branding,'defaultCurrency',coalesce(v_org_settings.currency_default,v_v.commercial->>'currency')),
    'proposal',jsonb_build_object('id',v_p.id,'title',v_p.title,'versionId',v_v.id,'versionNo',v_v.version_no,'revision',v_v.revision),
    'client',jsonb_build_object('companyName',v_v.client_snapshot->>'companyName','contactName',v_v.client_snapshot->>'contactName','industry',coalesce(v_v.client_snapshot->>'industry','')),
    'recipient',jsonb_build_object('deliveryMode','export_only','email',null,'emailConfirmed',false),
    'salesperson',jsonb_build_object('userId',v_p.owner_id,'displayName',coalesce(nullif(v_profile.full_name,''),v_v.intake->>'salesperson_name','Sales representative')),
    'facts',v_facts,'commercial',v_v.commercial,'sections',v_sections,'sources',v_sources,
    'documentGaps',coalesce(v_v.document_gaps,'[]'::jsonb),'documentWarnings',coalesce(v_v.document_warnings,'[]'::jsonb),
    'template',jsonb_build_object('id','proposal-template-v1','schemaVersion','proposal-v1','sectionOrder',jsonb_build_array('executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps')),
    'reviewWarnings',v_review_warnings,
    'submittedAtUtc',to_char(p_submitted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
end $$;

create function public.list_eligible_proposal_reviewers(p_org_id uuid,p_proposal_id uuid)
returns table(user_id uuid,full_name text,role public.membership_role)
language sql stable security definer set search_path = '' as $$
  select m.user_id,coalesce(nullif(pr.full_name,''),'Workspace reviewer') as full_name,m.role
  from public.proposals p join public.memberships m on m.org_id=p.org_id and m.status='active' and m.role in ('owner','manager')
  join public.profiles pr on pr.id=m.user_id
  where p.org_id=p_org_id and p.id=p_proposal_id and p.status='draft' and p.archived_at is null
    and private.is_active_member(p_org_id) and (m.user_id<>p.owner_id) and m.user_id<>p.created_by
    and not exists(select 1 from public.proposal_contributors c where c.org_id=p.org_id and c.proposal_id=p.id and c.user_id=m.user_id)
  order by case when m.role='owner' then 0 else 1 end,coalesce(nullif(pr.full_name,''),'Workspace reviewer'),m.user_id
$$;

create function public.get_proposal_submission_readiness(p_org_id uuid,p_proposal_id uuid,p_version_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_blockers jsonb;v_warnings jsonb;v_reviewers jsonb;
begin
  if v_actor is null or not private.is_active_member(p_org_id) then raise exception 'proposal unavailable' using errcode='42501'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id;
  if not found or v_p.owner_id<>v_actor or v_p.current_version_id<>p_version_id then raise exception 'proposal unavailable' using errcode='42501'; end if;
  v_blockers:=private.proposal_submission_blockers(p_org_id,p_proposal_id,p_version_id);
  v_warnings:=private.proposal_submission_warnings(p_org_id,p_proposal_id,p_version_id);
  select coalesce(jsonb_agg(jsonb_build_object('userId',r.user_id,'fullName',r.full_name,'role',r.role) order by r.full_name),'[]'::jsonb) into v_reviewers from public.list_eligible_proposal_reviewers(p_org_id,p_proposal_id) r;
  if jsonb_array_length(v_reviewers)=0 then v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','reviewer_unavailable','message','No active independent owner or manager is eligible to review this version.'));
  end if;
  return jsonb_build_object('ready',jsonb_array_length(v_blockers)=0,'blockers',v_blockers,'warnings',v_warnings,'eligibleReviewers',v_reviewers,'revision', (select revision from public.proposal_versions where org_id=p_org_id and proposal_id=p_proposal_id and id=p_version_id));
end $$;

create function public.submit_proposal_for_review(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_expected_revision bigint,p_owner_epoch bigint,p_client_instance_id uuid,p_token_hash_hex text,p_fence bigint,p_reviewer_id uuid,p_request_key uuid)
returns table(status public.proposal_status,snapshot_hash text,assignment_id uuid,version_no integer)
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_assignment uuid;v_no integer;v_snapshot jsonb;v_hash bytea;v_at timestamptz:=clock_timestamp();v_blockers jsonb;v_op public.generation_operations%rowtype;v_project public.project_ai_budget%rowtype;v_budget public.organization_ai_budgets%rowtype;
begin
  if v_actor is null then raise exception 'submission denied' using errcode='42501'; end if;
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
  if not found or v_p.owner_id<>v_actor or v_p.owner_epoch<>p_owner_epoch or v_p.current_version_id<>p_version_id or v_p.archived_at is not null then raise exception 'submission denied or proposal changed' using errcode='42501'; end if;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
  if not found or v_v.revision<>p_expected_revision then raise exception 'proposal revision changed' using errcode='40001'; end if;
  if v_p.status='in_review' and v_v.submission_request_id=p_request_key and v_v.submitted_by=v_actor then
    select a.id,a.assignment_no into v_assignment,v_no from public.proposal_review_assignments a where a.org_id=p_org_id and a.proposal_id=p_proposal_id and a.version_id=p_version_id order by a.assignment_no desc limit 1;
    return query select v_p.status,encode(v_v.snapshot_hash,'hex'),v_assignment,v_v.version_no; return;
  end if;
  if v_p.status<>'draft' or v_v.submitted_at is not null then raise exception 'proposal is no longer an editable draft' using errcode='40001'; end if;
  perform 1 from public.draft_edit_leases l where l.org_id=p_org_id and l.proposal_id=p_proposal_id and l.version_id=p_version_id and l.holder_id=v_actor and l.client_instance_id=p_client_instance_id and l.token_hash=decode(p_token_hash_hex,'hex') and l.fence=p_fence and l.owner_epoch=p_owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp() for update;
  if not found then raise exception 'active editing lease required' using errcode='42501'; end if;
  v_blockers:=private.proposal_submission_blockers(p_org_id,p_proposal_id,p_version_id);
  if jsonb_array_length(v_blockers)>0 then raise exception 'proposal submission readiness failed' using errcode='P0001', detail=v_blockers::text; end if;
  if not exists(select 1 from public.memberships m where m.org_id=p_org_id and m.user_id=p_reviewer_id and m.status='active' and m.role in ('owner','manager') and m.user_id<>v_p.created_by and m.user_id<>v_p.owner_id and not exists(select 1 from public.proposal_contributors c where c.org_id=p_org_id and c.proposal_id=p_proposal_id and c.user_id=m.user_id)) then raise exception 'independent reviewer is unavailable' using errcode='42501'; end if;
  v_snapshot:=private.build_proposal_approval_snapshot(p_org_id,p_proposal_id,p_version_id,p_reviewer_id,v_at);
  if octet_length(private.canonical_jsonb(v_snapshot))>524288 then raise exception 'approved proposal snapshot exceeds the configured limit' using errcode='22001'; end if;
  v_hash:=private.proposal_snapshot_hash(v_snapshot);
  perform set_config('proposal.phase4_transition','submit',true);
  update public.proposal_versions set submitted_at=v_at,submitted_by=v_actor,submission_request_id=p_request_key,frozen_snapshot=v_snapshot,snapshot_hash=v_hash,branding_snapshot=v_snapshot->'organization'->'branding',updated_at=v_at where org_id=p_org_id and proposal_id=p_proposal_id and id=p_version_id;
  select coalesce(max(a.assignment_no),0)+1 into v_no from public.proposal_review_assignments a where a.org_id=p_org_id and a.proposal_id=p_proposal_id and a.version_id=p_version_id;
  insert into public.proposal_review_assignments(org_id,proposal_id,version_id,assignment_no,reviewer_id,assigned_by,reason) values(p_org_id,p_proposal_id,p_version_id,v_no,p_reviewer_id,v_actor,'Initial independent review assignment') returning id into v_assignment;
  perform set_config('proposal.lifecycle_transition','submit',true);
  update public.proposals set status='in_review',updated_at=v_at where org_id=p_org_id and id=p_proposal_id;
  update public.draft_edit_leases set revoked_at=v_at where org_id=p_org_id and proposal_id=p_proposal_id and version_id=p_version_id and revoked_at is null;
  for v_op in select g.* from public.generation_operations g where g.org_id=p_org_id and g.proposal_id=p_proposal_id and g.version_id=p_version_id and g.status in ('queued','running','unknown') order by g.id for update loop
    if v_op.provider_started_at is null then
      if v_op.provider_mode='anthropic' then
        select * into v_project from public.project_ai_budget b where b.singleton for update;
        select * into v_budget from public.organization_ai_budgets b where b.org_id=p_org_id for update;
        update public.project_ai_budget set reserved_micros=greatest(0,reserved_micros-v_op.reserved_micros),updated_at=v_at where singleton;
        update public.organization_ai_budgets set reserved_micros=greatest(0,reserved_micros-v_op.reserved_micros),updated_at=v_at where org_id=p_org_id;
      end if;
      update public.generation_usage_ledger set state=case when provider_mode='mock' then 'synthetic' else 'released' end,settled_at=v_at where operation_id=v_op.id and state in ('reserved','in_flight');
    else
      update public.generation_usage_ledger set state='unknown' where operation_id=v_op.id and state in ('reserved','in_flight');
    end if;
    update public.generation_operations set status='stale',retryable=false,last_error_code='proposal_submitted',completed_at=v_at,updated_at=v_at where id=v_op.id;
  end loop;
  update public.generation_candidates set state='stale',resolved_at=v_at where org_id=p_org_id and proposal_id=p_proposal_id and version_id=p_version_id and state='pending';
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id)
    values(p_org_id,v_actor,'proposal.submitted','proposal_version',p_version_id,jsonb_build_object('version_no',v_v.version_no,'revision',v_v.revision,'snapshot_hash',encode(v_hash,'hex'),'reviewer_id',p_reviewer_id,'request_key',p_request_key),p_proposal_id,p_version_id,p_request_key);
  return query select 'in_review'::public.proposal_status,encode(v_hash,'hex'),v_assignment,v_v.version_no;
end $$;

create function public.list_assigned_proposal_reviews(p_org_id uuid,p_limit integer default 50,p_before timestamptz default null)
returns table(proposal_id uuid,title text,version_id uuid,version_no integer,revision bigint,snapshot_hash text,submitted_at timestamptz,client_name text,company_name text)
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();
begin
  if v_actor is null or p_limit not between 1 and 100 or not private.is_active_member(p_org_id) or private.current_role(p_org_id) not in ('owner','manager') then raise exception 'review queue unavailable' using errcode='42501'; end if;
  return query
  select p.id,p.title,v.id,v.version_no,v.revision,encode(v.snapshot_hash,'hex'),v.submitted_at,v.frozen_snapshot#>>'{client,contactName}',v.frozen_snapshot#>>'{client,companyName}'
  from public.proposals p join public.proposal_versions v on v.org_id=p.org_id and v.proposal_id=p.id and v.id=p.current_version_id
  join lateral (select a.reviewer_id from public.proposal_review_assignments a where a.org_id=p.org_id and a.proposal_id=p.id and a.version_id=v.id order by a.assignment_no desc limit 1) assignment on assignment.reviewer_id=v_actor
  where p.org_id=p_org_id and p.status='in_review' and p.archived_at is null and v.snapshot_hash=private.proposal_snapshot_hash(v.frozen_snapshot)
    and (p_before is null or v.submitted_at<p_before) order by v.submitted_at desc,p.id limit p_limit;
end $$;

create function public.get_proposal_review_detail(p_org_id uuid,p_proposal_id uuid,p_version_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_assignment public.proposal_review_assignments%rowtype;v_decision public.approval_decisions%rowtype;v_actor_role public.membership_role;v_can_decide boolean;
begin
  if v_actor is null or not private.is_active_member(p_org_id) then raise exception 'review detail unavailable' using errcode='42501'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id;
  if v_p.id is null or v_v.id is null or not private.can_read_proposal(p_org_id,p_proposal_id) or v_v.submitted_at is null or v_v.frozen_snapshot is null or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot) then raise exception 'review detail unavailable' using errcode='42501'; end if;
  select * into v_assignment from public.proposal_review_assignments a where a.org_id=p_org_id and a.proposal_id=p_proposal_id and a.version_id=p_version_id order by a.assignment_no desc limit 1;
  select * into v_decision from public.approval_decisions d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id;
  v_actor_role:=private.current_role(p_org_id);
  v_can_decide:=v_p.status='in_review' and v_assignment.reviewer_id=v_actor and v_actor_role in ('owner','manager') and exists(select 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active') and v_p.created_by<>v_actor and v_p.owner_id<>v_actor and not exists(select 1 from public.proposal_contributors c where c.org_id=p_org_id and c.proposal_id=p_proposal_id and c.user_id=v_actor);
  return jsonb_build_object('proposal',jsonb_build_object('id',v_p.id,'title',v_p.title,'status',v_p.status,'currentVersionId',v_p.current_version_id,'archived',v_p.archived_at is not null),'version',jsonb_build_object('id',v_v.id,'versionNo',v_v.version_no,'revision',v_v.revision,'snapshotHash',encode(v_v.snapshot_hash,'hex'),'submittedAt',v_v.submitted_at,'snapshot',v_v.frozen_snapshot),'assignment',case when v_assignment.id is null then null else jsonb_build_object('id',v_assignment.id,'reviewerId',v_assignment.reviewer_id,'assignedAt',v_assignment.assigned_at,'reason',v_assignment.reason) end,'decision',case when v_decision.id is null then null else jsonb_build_object('id',v_decision.id,'decision',v_decision.decision,'actorId',v_decision.actor_id,'reason',v_decision.reason,'approvalNote',v_decision.approval_note,'createdAt',v_decision.created_at,'contentHash',encode(v_decision.content_hash,'hex')) end,'canDecide',v_can_decide,'role',v_actor_role);
end $$;

create function public.decide_proposal_review(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_expected_hash_hex text,p_decision text,p_reason text,p_approval_note text,p_request_key uuid)
returns table(decision_id uuid,proposal_status public.proposal_status,idempotent boolean)
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_assignment public.proposal_review_assignments%rowtype;v_existing public.approval_decisions%rowtype;v_at timestamptz:=clock_timestamp();v_status public.proposal_status;
begin
  if v_actor is null or p_decision not in ('approved','changes_requested','rejected') or p_expected_hash_hex !~ '^[0-9a-f]{64}$' or char_length(coalesce(p_reason,''))>2000 or char_length(coalesce(p_approval_note,''))>1000 then raise exception 'invalid review decision' using errcode='22023'; end if;
  if p_decision in ('changes_requested','rejected') and char_length(btrim(coalesce(p_reason,'')))<8 then raise exception 'provide a meaningful bounded reason' using errcode='22023'; end if;
  if p_decision<>'approved' and coalesce(p_approval_note,'')<>'' then raise exception 'approval note is only valid for approval' using errcode='22023'; end if;
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
  if not found or v_p.archived_at is not null or v_p.current_version_id<>p_version_id then raise exception 'review version is stale or unavailable' using errcode='40001'; end if;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
  select * into v_existing from public.approval_decisions d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id;
  if found then
    if v_existing.actor_id=v_actor and v_existing.request_key=p_request_key and v_existing.decision=p_decision and v_existing.reason=coalesce(p_reason,'') and v_existing.approval_note=coalesce(p_approval_note,'') and v_existing.content_hash=decode(p_expected_hash_hex,'hex') then return query select v_existing.id,v_p.status,true; return; end if;
    raise exception 'a decision already exists for this submitted version' using errcode='23505';
  end if;
  if v_p.status<>'in_review' or v_v.submitted_at is null or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot) or encode(v_v.snapshot_hash,'hex')<>p_expected_hash_hex then raise exception 'review version changed or hash did not match' using errcode='40001'; end if;
  select * into v_assignment from public.proposal_review_assignments a where a.org_id=p_org_id and a.proposal_id=p_proposal_id and a.version_id=p_version_id order by a.assignment_no desc limit 1;
  if v_assignment.id is null or v_assignment.reviewer_id<>v_actor or private.current_role(p_org_id) not in ('owner','manager') or v_p.created_by=v_actor or v_p.owner_id=v_actor or exists(select 1 from public.proposal_contributors c where c.org_id=p_org_id and c.proposal_id=p_proposal_id and c.user_id=v_actor) then raise exception 'review decision denied by independence or assignment policy' using errcode='42501'; end if;
  insert into public.approval_decisions(org_id,proposal_id,version_id,assignment_id,actor_id,decision,content_hash,request_key,reason,approval_note)
    values(p_org_id,p_proposal_id,p_version_id,v_assignment.id,v_actor,p_decision,decode(p_expected_hash_hex,'hex'),p_request_key,coalesce(p_reason,''),coalesce(p_approval_note,'')) returning id into decision_id;
  v_status:=p_decision::public.proposal_status;
  perform set_config('proposal.lifecycle_transition','decision',true);
  update public.proposals set status=v_status,updated_at=v_at where org_id=p_org_id and id=p_proposal_id;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id)
    values(p_org_id,v_actor,'proposal.review_decided','approval_decision',decision_id,jsonb_build_object('decision',p_decision,'reason',coalesce(p_reason,''),'content_hash',p_expected_hash_hex,'request_key',p_request_key),p_proposal_id,p_version_id,p_request_key);
  proposal_status:=v_status; idempotent:=false; return next;
end $$;

create function public.reassign_proposal_reviewer(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_new_reviewer_id uuid,p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_assignment public.proposal_review_assignments%rowtype;v_no integer;v_id uuid;
begin
  if v_actor is null or char_length(btrim(coalesce(p_reason,''))) not between 8 and 500 then raise exception 'review reassignment requires a reason' using errcode='22023'; end if;
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
  if private.current_role(p_org_id) not in ('owner','admin') then raise exception 'review reassignment denied' using errcode='42501'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
  if v_p.id is null or v_v.id is null or v_p.status<>'in_review' or v_p.current_version_id<>p_version_id or v_p.archived_at is not null or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot) then raise exception 'review assignment is stale or unavailable' using errcode='40001'; end if;
  if exists(select 1 from public.approval_decisions d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id) then raise exception 'review decision already recorded' using errcode='40001'; end if;
  if not exists(select 1 from public.memberships m where m.org_id=p_org_id and m.user_id=p_new_reviewer_id and m.status='active' and m.role in ('owner','manager') and m.user_id<>v_p.created_by and m.user_id<>v_p.owner_id and not exists(select 1 from public.proposal_contributors c where c.org_id=p_org_id and c.proposal_id=p_proposal_id and c.user_id=m.user_id)) then raise exception 'replacement reviewer is not eligible' using errcode='42501'; end if;
  select * into v_assignment from public.proposal_review_assignments a where a.org_id=p_org_id and a.proposal_id=p_proposal_id and a.version_id=p_version_id order by a.assignment_no desc limit 1;
  if v_assignment.reviewer_id=p_new_reviewer_id then raise exception 'reviewer is already assigned' using errcode='22023'; end if;
  v_no:=v_assignment.assignment_no+1;
  insert into public.proposal_review_assignments(org_id,proposal_id,version_id,assignment_no,reviewer_id,assigned_by,reason) values(p_org_id,p_proposal_id,p_version_id,v_no,p_new_reviewer_id,v_actor,btrim(p_reason)) returning id into v_id;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id) values(p_org_id,v_actor,'proposal.review_reassigned','proposal_review_assignment',v_id,jsonb_build_object('previous_reviewer_id',v_assignment.reviewer_id,'new_reviewer_id',p_new_reviewer_id,'reason',btrim(p_reason)),p_proposal_id,p_version_id);
  return v_id;
end $$;

create function public.start_proposal_revision(p_org_id uuid,p_proposal_id uuid,p_expected_version_id uuid,p_expected_hash_hex text,p_request_key uuid)
returns table(version_id uuid,version_no integer,revision bigint,owner_epoch bigint)
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_version uuid:=extensions.gen_random_uuid();v_no integer;v_document jsonb;v_client_snapshot jsonb;v_sources jsonb;v_existing public.proposal_versions%rowtype;v_request public.proposal_revision_requests%rowtype;
begin
  if v_actor is null or p_expected_hash_hex !~ '^[0-9a-f]{64}$' then raise exception 'revision request invalid' using errcode='22023'; end if;
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
  if not found or v_p.owner_id<>v_actor or v_p.archived_at is not null then raise exception 'revision request denied or stale' using errcode='42501'; end if;
  select * into v_request from public.proposal_revision_requests r where r.org_id=p_org_id and r.proposal_id=p_proposal_id and r.request_key=p_request_key;
  if found then
    if v_request.requested_by<>v_actor or v_request.source_version_id<>p_expected_version_id or encode(v_request.source_content_hash,'hex')<>p_expected_hash_hex then raise exception 'revision request key was reused with different input' using errcode='23505'; end if;
    select * into v_existing from public.proposal_versions v2 where v2.org_id=p_org_id and v2.proposal_id=p_proposal_id and v2.id=v_request.new_version_id;
    return query select v_existing.id,v_existing.version_no,v_existing.revision,v_p.owner_epoch; return;
  end if;
  if v_p.current_version_id<>p_expected_version_id then raise exception 'revision request is stale' using errcode='40001'; end if;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_expected_version_id for update;
  if not found or v_v.submitted_at is null or encode(v_v.snapshot_hash,'hex')<>p_expected_hash_hex or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot) then raise exception 'approved snapshot changed' using errcode='40001'; end if;
  if v_p.status not in ('approved','changes_requested','rejected') then raise exception 'proposal state does not allow a new revision' using errcode='40001'; end if;
  select coalesce(max(v2.version_no),0)+1 into v_no from public.proposal_versions v2 where v2.org_id=p_org_id and v2.proposal_id=p_proposal_id;
  v_document:=jsonb_set(v_v.proposal_document,'{sections}',coalesce((select jsonb_agg(jsonb_set(s,'{sourceRefs}','[]'::jsonb,true) order by n) from jsonb_array_elements(v_v.proposal_document->'sections') with ordinality e(s,n)),'[]'::jsonb),true);
  v_client_snapshot:=coalesce(v_v.frozen_snapshot->'client',v_v.client_snapshot);
  v_sources:=coalesce(v_v.frozen_snapshot->'sources','[]'::jsonb);
  insert into public.proposal_versions(org_id,proposal_id,id,version_no,revision,intake,commercial,proposal_document,created_by,client_snapshot,required_source_digests,branding_snapshot,document_gaps,document_warnings)
    values(p_org_id,p_proposal_id,v_version,v_no,0,v_v.intake,v_v.commercial,v_document,v_actor,v_client_snapshot,v_sources,v_v.frozen_snapshot#>'{organization,branding}','[]'::jsonb,'[]'::jsonb);
  insert into public.proposal_contributors(org_id,proposal_id,user_id,first_contributed_at,last_contributed_at)
    values(p_org_id,p_proposal_id,v_actor,clock_timestamp(),clock_timestamp()) on conflict(org_id,proposal_id,user_id) do update set last_contributed_at=excluded.last_contributed_at;
  perform set_config('proposal.lifecycle_transition','new_revision',true);
  update public.proposals set current_version_id=v_version,status='draft',updated_at=clock_timestamp() where org_id=p_org_id and id=p_proposal_id;
  insert into public.proposal_revision_requests(org_id,proposal_id,request_key,requested_by,source_version_id,source_content_hash,new_version_id)
    values(p_org_id,p_proposal_id,p_request_key,v_actor,p_expected_version_id,v_v.snapshot_hash,v_version);
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id)
    values(p_org_id,v_actor,'proposal.revision_started','proposal_version',v_version,jsonb_build_object('from_version_id',p_expected_version_id,'from_version_no',v_v.version_no,'version_no',v_no,'request_key',p_request_key,'source_reattachment_required',jsonb_array_length(v_sources)>0),p_proposal_id,v_version);
  return query select v_version,v_no,0::bigint,v_p.owner_epoch;
end $$;

revoke all on function public.list_eligible_proposal_reviewers(uuid,uuid),public.get_proposal_submission_readiness(uuid,uuid,uuid),public.submit_proposal_for_review(uuid,uuid,uuid,bigint,bigint,uuid,text,bigint,uuid,uuid),public.list_assigned_proposal_reviews(uuid,integer,timestamptz),public.get_proposal_review_detail(uuid,uuid,uuid),public.decide_proposal_review(uuid,uuid,uuid,text,text,text,text,uuid),public.reassign_proposal_reviewer(uuid,uuid,uuid,uuid,text),public.start_proposal_revision(uuid,uuid,uuid,text,uuid) from public,anon;
grant execute on function public.list_eligible_proposal_reviewers(uuid,uuid),public.get_proposal_submission_readiness(uuid,uuid,uuid),public.submit_proposal_for_review(uuid,uuid,uuid,bigint,bigint,uuid,text,bigint,uuid,uuid),public.list_assigned_proposal_reviews(uuid,integer,timestamptz),public.get_proposal_review_detail(uuid,uuid,uuid),public.decide_proposal_review(uuid,uuid,uuid,text,text,text,text,uuid),public.reassign_proposal_reviewer(uuid,uuid,uuid,uuid,text),public.start_proposal_revision(uuid,uuid,uuid,text,uuid) to authenticated;
revoke all on function private.sync_draft_client_snapshot(),private.guard_frozen_proposal_version(),private.guard_proposal_lifecycle_transition(),private.guard_frozen_supporting_file(),private.guard_append_only_review_record(),private.proposal_submission_blockers(uuid,uuid,uuid),private.proposal_submission_warnings(uuid,uuid,uuid),private.build_proposal_approval_snapshot(uuid,uuid,uuid,uuid,timestamptz) from public,anon,authenticated;
comment on table public.approval_decisions is 'Append-only decision for one immutable submitted proposal version and exact content hash.';
comment on table public.proposal_review_assignments is 'Append-only assigned reviewer history; only the latest assignment may decide.';
comment on column public.proposal_versions.frozen_snapshot is 'Immutable server-built proposal-approval-v1 envelope; no live settings are used to render its approved PDF.';
comment on column public.proposal_versions.required_source_digests is 'Prior approved source digests which must be reattached to a new version before resubmission.';
