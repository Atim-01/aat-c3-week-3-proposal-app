-- Revision after requested changes. Accepted sections stay accepted while their content is unchanged;
-- this is derived by comparing the two saved versions, so there is no second copy to keep in step.

-- Requests the assigned owner marked as addressed in the current draft.
create table public.proposal_addressed_changes (
  org_id uuid not null,
  proposal_id uuid not null,
  version_id uuid not null,
  section_key text not null check (section_key = any(array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps'])),
  addressed_by uuid not null,
  addressed_at timestamptz not null default clock_timestamp(),
  primary key (version_id, section_key),
  foreign key (org_id, proposal_id, version_id) references public.proposal_versions(org_id, proposal_id, id) on delete restrict,
  foreign key (org_id, addressed_by) references public.memberships(org_id, user_id) on delete restrict
);
alter table public.proposal_addressed_changes enable row level security;
revoke all on public.proposal_addressed_changes from public, anon, authenticated, service_role;

-- Compares a revision with the reviewed version it was started from. Returns no rows for a first version.
create function private.section_changes(p_org_id uuid,p_proposal_id uuid,p_version_id uuid)
returns table(section_key text,"position" bigint,previous_decision text,feedback text,accepted_in integer,changed boolean,addressed boolean,previous_body text)
language sql stable security definer set search_path = '' as $$
  with pair as (
    select s.id as source_id,s.version_no,d.decision,d.section_reviews,s.frozen_snapshot->'sections' as old_sections,s.commercial as old_commercial,
      coalesce(t.frozen_snapshot->'sections',t.proposal_document->'sections','[]'::jsonb) as new_sections,t.commercial as new_commercial
    from public.proposal_revision_requests r
    join public.proposal_versions t on t.org_id=r.org_id and t.proposal_id=r.proposal_id and t.id=r.new_version_id
    join public.proposal_versions s on s.org_id=r.org_id and s.proposal_id=r.proposal_id and s.id=r.source_version_id
    join public.approval_decisions d on d.org_id=r.org_id and d.proposal_id=r.proposal_id and d.version_id=s.id
    where r.org_id=p_org_id and r.proposal_id=p_proposal_id and r.new_version_id=p_version_id
  ), compared as (
    select k.key,k.n,p.version_no,p.decision,
      (select e from jsonb_array_elements(p.section_reviews) e where e->>'section'=k.key limit 1) as review,
      (select e->>'body' from jsonb_array_elements(p.old_sections) e where e->>'key'=k.key limit 1) as old_body,
      (select e->>'body' from jsonb_array_elements(p.new_sections) e where e->>'key'=k.key limit 1) as new_body,
      -- Investment and Terms are displayed from the saved commercial record as well as their text.
      k.key in ('investment','terms') and p.old_commercial is distinct from p.new_commercial as commercial_changed
    from pair p cross join unnest(array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps']) with ordinality k(key,n)
  )
  select c.key,c.n,coalesce(c.review->>'decision',case when c.decision='approved' then 'accepted' end),coalesce(c.review->>'feedback',''),
    coalesce((c.review->>'carriedFrom')::integer,c.version_no),
    c.commercial_changed or c.old_body is distinct from c.new_body,
    (c.commercial_changed or c.old_body is distinct from c.new_body) and exists(select 1 from public.proposal_addressed_changes a where a.version_id=p_version_id and a.section_key=c.key),
    c.old_body
  from compared c
$$;
revoke all on function private.section_changes(uuid,uuid,uuid) from public, anon, authenticated;

-- A reviewer's own decision wins; otherwise an unchanged section keeps its earlier acceptance.
create or replace function private.section_reviews_json(p_assignment_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with own as (
    select r.section_key,r.decision,r.feedback from public.proposal_section_reviews r where r.assignment_id=p_assignment_id
  ), merged as (
    select o.section_key,jsonb_build_object('section',o.section_key,'decision',o.decision,'feedback',o.feedback) as item from own o
    union all
    select c.section_key,jsonb_build_object('section',c.section_key,'decision','accepted','feedback','','carriedFrom',c.accepted_in)
    from public.proposal_review_assignments a cross join lateral private.section_changes(a.org_id,a.proposal_id,a.version_id) c
    where a.id=p_assignment_id and c.previous_decision='accepted' and not c.changed and not exists(select 1 from own o where o.section_key=c.section_key)
  )
  select coalesce(jsonb_agg(m.item order by array_position(array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps'],m.section_key)),'[]'::jsonb) from merged m
$$;

-- Finalised feedback for a revision, for its author and its reviewer. Unfinished review drafts are never included.
create function public.get_section_revision_context(p_org_id uuid,p_proposal_id uuid,p_version_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_result jsonb;
begin
  if private.current_verified_user_id() is null or not private.can_read_proposal(p_org_id,p_proposal_id) then raise exception 'proposal unavailable' using errcode='42501'; end if;
  select jsonb_build_object('previousVersionId',s.id,'previousVersionNo',s.version_no,'decision',d.decision,'reason',d.reason,'commercial',s.commercial,
    'reviewerName',coalesce(nullif(btrim(pr.full_name),''),'Workspace reviewer'),
    'sections',(select jsonb_agg(jsonb_build_object('section',c.section_key,'decision',c.previous_decision,'feedback',c.feedback,'acceptedIn',c.accepted_in,'changed',c.changed,'addressed',c.addressed,
      'previousBody',case when c.changed then c.previous_body end) order by c.position) from private.section_changes(p_org_id,p_proposal_id,p_version_id) c))
  into v_result
  from public.proposal_revision_requests r
  join public.proposal_versions s on s.org_id=r.org_id and s.proposal_id=r.proposal_id and s.id=r.source_version_id
  join public.approval_decisions d on d.org_id=r.org_id and d.proposal_id=r.proposal_id and d.version_id=s.id
  left join public.profiles pr on pr.id=d.actor_id
  where r.org_id=p_org_id and r.proposal_id=p_proposal_id and r.new_version_id=p_version_id;
  return v_result;
end $$;

create function public.set_change_request_addressed(
  p_org_id uuid, p_proposal_id uuid, p_version_id uuid, p_client_instance_id uuid, p_token_hash_hex text, p_fence bigint, p_owner_epoch bigint,
  p_section_key text, p_addressed boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := private.current_verified_user_id(); v_changed boolean; v_rows integer;
begin
  perform private.require_draft_lease(p_org_id,p_proposal_id,p_version_id,p_client_instance_id,p_token_hash_hex,p_fence,p_owner_epoch);
  if p_addressed is null then raise exception 'invalid change request status' using errcode='22023'; end if;
  select c.changed into v_changed from private.section_changes(p_org_id,p_proposal_id,p_version_id) c where c.section_key=p_section_key and c.previous_decision='changes_requested';
  if not found then raise exception 'no change was requested for this section' using errcode='22023'; end if;
  if p_addressed and not v_changed then raise exception 'the section has not been revised' using errcode='55000'; end if;
  if p_addressed then
    insert into public.proposal_addressed_changes(org_id,proposal_id,version_id,section_key,addressed_by) values(p_org_id,p_proposal_id,p_version_id,p_section_key,v_actor) on conflict do nothing;
  else
    delete from public.proposal_addressed_changes a where a.version_id=p_version_id and a.section_key=p_section_key;
  end if;
  get diagnostics v_rows = row_count;
  if v_rows>0 then
    insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id)
      values(p_org_id,v_actor,case when p_addressed then 'proposal.change_request_addressed' else 'proposal.change_request_reopened' end,'proposal_version',p_version_id,jsonb_build_object('section_key',p_section_key),p_proposal_id,p_version_id);
  end if;
  return public.get_section_revision_context(p_org_id,p_proposal_id,p_version_id);
end $$;
revoke all on function public.get_section_revision_context(uuid,uuid,uuid),public.set_change_request_addressed(uuid,uuid,uuid,uuid,text,bigint,bigint,text,boolean) from public, anon;
grant execute on function public.get_section_revision_context(uuid,uuid,uuid),public.set_change_request_addressed(uuid,uuid,uuid,uuid,text,bigint,bigint,text,boolean) to authenticated;

-- Adds: every requested change must be addressed before resubmission. Other checks are unchanged.
CREATE OR REPLACE FUNCTION private.proposal_submission_blockers(p_org_id uuid, p_proposal_id uuid, p_version_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
          if not private.valid_proposal_source_ref(p_org_id,p_proposal_id,p_version_id,v_ref)
            -- A cited document that later failed, is processing or was removed stays optional; one owned by any other version is still refused.
            and (v_ref !~ '^evidence:[0-9a-fA-F-]{36}$' or exists(select 1 from public.supporting_files f where f.id::text=lower(substring(v_ref from 10)) and (f.org_id,f.proposal_id,f.version_id) is distinct from (p_org_id,p_proposal_id,p_version_id))) then v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','source_not_ready','message','A proposal citation is not authorized for this version.')); exit; end if;
        end loop;
      end if;
    end loop;
  end if;
  for v_gap in select value from jsonb_array_elements(coalesce(v_v.document_gaps,'[]'::jsonb)) where value->>'severity'='blocking' loop
    v_field:=v_gap->>'field';
    if v_field like 'section:%' then
      select max(s->>'body') into v_body from jsonb_array_elements(coalesce(v_v.proposal_document->'sections','[]'::jsonb)) s where s->>'key'=substring(v_field from 9);
    elsif v_field in ('client_needs_summary','project_scope','goals_and_objectives','recommended_services','proposed_timeline','estimated_pricing') then v_body:=v_v.intake->>v_field;
    elsif v_field='commercial' then v_body:=v_v.commercial->>'kind';
    else continue; -- An unrecognised field cannot be completed by the user, so it stays advisory.
    end if;
    if nullif(btrim(coalesce(v_body,'')),'') is null then v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','blocking_gap','field',v_field,'message',left(coalesce(v_gap->>'message','Resolve a blocking information gap.'),500))); end if;
  end loop;
  for v_field in select c.section_key from private.section_changes(p_org_id,p_proposal_id,p_version_id) c where c.previous_decision='changes_requested' and not c.addressed order by c.position loop
    v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','change_request_open','section',v_field,'message','Address the requested changes in the '||replace(v_field,'_',' ')||' section.'));
  end loop;
  return v_blockers;
end $function$;

-- Adds: every section must be accepted before approval. Other checks are unchanged.
create or replace function public.decide_proposal_review(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_expected_hash_hex text,p_decision text,p_reason text,p_approval_note text,p_request_key uuid)
returns table(decision_id uuid,proposal_status public.proposal_status,idempotent boolean)
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_assignment public.proposal_review_assignments%rowtype;v_existing public.approval_decisions%rowtype;v_at timestamptz:=clock_timestamp();v_status public.proposal_status;v_sections jsonb;v_flagged text;v_reason text:=coalesce(p_reason,'');
begin
  if v_actor is null or p_decision not in ('approved','changes_requested','rejected') or p_expected_hash_hex !~ '^[0-9a-f]{64}$' or char_length(coalesce(p_reason,''))>2000 or char_length(coalesce(p_approval_note,''))>1000 then raise exception 'invalid review decision' using errcode='22023'; end if;
  if p_decision<>'approved' and coalesce(p_approval_note,'')<>'' then raise exception 'approval note is only valid for approval' using errcode='22023'; end if;
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
  if not found or v_p.archived_at is not null or v_p.current_version_id<>p_version_id then raise exception 'review version is stale or unavailable' using errcode='40001'; end if;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
  select * into v_assignment from public.proposal_review_assignments a where a.org_id=p_org_id and a.proposal_id=p_proposal_id and a.version_id=p_version_id order by a.assignment_no desc limit 1;
  v_sections:=private.section_reviews_json(v_assignment.id);
  select string_agg(replace(s->>'section','_',' '),', ' order by n) into v_flagged from jsonb_array_elements(v_sections) with ordinality e(s,n) where s->>'decision'='changes_requested';
  -- Section feedback is enough on its own; the overall reason then names the sections that need changes.
  if p_decision='changes_requested' and btrim(v_reason)='' and v_flagged is not null then v_reason:='Changes requested in: '||v_flagged||'.'; end if;
  if p_decision in ('changes_requested','rejected') and char_length(btrim(v_reason))<8 then raise exception 'provide a meaningful bounded reason' using errcode='22023'; end if;
  select * into v_existing from public.approval_decisions d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id;
  if found then
    if v_existing.actor_id=v_actor and v_existing.request_key=p_request_key and v_existing.decision=p_decision and v_existing.reason=v_reason and v_existing.approval_note=coalesce(p_approval_note,'') and v_existing.content_hash=decode(p_expected_hash_hex,'hex') then return query select v_existing.id,v_p.status,true; return; end if;
    raise exception 'a decision already exists for this submitted version' using errcode='23505';
  end if;
  if v_p.status<>'in_review' or v_v.submitted_at is null or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot) or encode(v_v.snapshot_hash,'hex')<>p_expected_hash_hex then raise exception 'review version changed or hash did not match' using errcode='40001'; end if;
  if v_assignment.id is null or v_assignment.reviewer_id<>v_actor or private.current_role(p_org_id) not in ('owner','manager') or v_p.created_by=v_actor or v_p.owner_id=v_actor or exists(select 1 from public.proposal_contributors c where c.org_id=p_org_id and c.proposal_id=p_proposal_id and c.user_id=v_actor) then raise exception 'review decision denied by independence or assignment policy' using errcode='42501'; end if;
  if p_decision='approved' and v_flagged is not null then raise exception 'sections still have requested changes' using errcode='P0001'; end if;
  if p_decision='approved' and (select count(*) from jsonb_array_elements(v_sections) s where s->>'decision'='accepted')<>10 then raise exception 'every section must be accepted before approval' using errcode='55000'; end if;
  insert into public.approval_decisions(org_id,proposal_id,version_id,assignment_id,actor_id,decision,content_hash,request_key,reason,approval_note,section_reviews)
    values(p_org_id,p_proposal_id,p_version_id,v_assignment.id,v_actor,p_decision,decode(p_expected_hash_hex,'hex'),p_request_key,v_reason,coalesce(p_approval_note,''),v_sections) returning id into decision_id;
  v_status:=p_decision::public.proposal_status;
  perform set_config('proposal.lifecycle_transition','decision',true);
  update public.proposals set status=v_status,updated_at=v_at where org_id=p_org_id and id=p_proposal_id;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id)
    values(p_org_id,v_actor,'proposal.review_decided','approval_decision',decision_id,jsonb_build_object('decision',p_decision,'reason',v_reason,'sections',(select coalesce(jsonb_object_agg(s->>'section',s->>'decision'),'{}'::jsonb) from jsonb_array_elements(v_sections) s),'content_hash',p_expected_hash_hex,'request_key',p_request_key),p_proposal_id,p_version_id,p_request_key);
  proposal_status:=v_status; idempotent:=false; return next;
end $$;

-- Adds: the refreshed timeline becomes the selected version, as Investment and Terms already do.
create or replace function public.refresh_canonical_proposal_sections(
  p_org_id uuid, p_proposal_id uuid, p_version_id uuid, p_client_instance_id uuid, p_token_hash_hex text, p_fence bigint, p_owner_epoch bigint, p_expected_revision bigint,
  p_timeline text, p_investment text, p_terms text
) returns bigint language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := private.current_verified_user_id(); v_v public.proposal_versions%rowtype; v_doc jsonb; v_revision bigint; v_next integer; v_selected integer;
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
  if nullif(btrim(p_timeline),'') is not null then
    select version_no into v_selected from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='timeline' and body=p_timeline order by version_no desc limit 1;
    if v_selected is not null then
      insert into public.proposal_section_selections(org_id,proposal_id,version_id,section_key,selected_version_no,selected_by,selected_at)
      values (p_org_id,p_proposal_id,p_version_id,'timeline',v_selected,v_actor,clock_timestamp())
      on conflict (org_id, version_id, section_key) do update set selected_version_no=excluded.selected_version_no, selected_by=excluded.selected_by, selected_at=excluded.selected_at;
    end if;
  end if;
  if nullif(btrim(p_investment),'') is not null then
    select version_no into v_selected from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='investment' and body=p_investment order by version_no desc limit 1;
    if v_selected is not null then
      insert into public.proposal_section_selections(org_id,proposal_id,version_id,section_key,selected_version_no,selected_by,selected_at)
      values (p_org_id,p_proposal_id,p_version_id,'investment',v_selected,v_actor,clock_timestamp())
      on conflict (org_id, version_id, section_key) do update set selected_version_no=excluded.selected_version_no, selected_by=excluded.selected_by, selected_at=excluded.selected_at;
    end if;
  end if;
  if nullif(btrim(p_terms),'') is not null then
    select version_no into v_selected from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='terms' and body=p_terms order by version_no desc limit 1;
    if v_selected is not null then
      insert into public.proposal_section_selections(org_id,proposal_id,version_id,section_key,selected_version_no,selected_by,selected_at)
      values (p_org_id,p_proposal_id,p_version_id,'terms',v_selected,v_actor,clock_timestamp())
      on conflict (org_id, version_id, section_key) do update set selected_version_no=excluded.selected_version_no, selected_by=excluded.selected_by, selected_at=excluded.selected_at;
    end if;
  end if;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id)
    values (p_org_id,v_actor,'proposal.canonical_sections_refreshed','proposal_version',p_version_id,jsonb_build_object('revision',v_revision),p_proposal_id,p_version_id);
  return v_revision;
end $$;
