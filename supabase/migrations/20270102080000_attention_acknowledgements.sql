-- Remembers which advisory warnings the assigned owner chose to keep, with a fingerprint of the
-- content they applied to. This never bypasses a submission blocker or an approval check.
alter table public.proposal_versions
  add column attention_acknowledgements jsonb not null default '{}'::jsonb,
  add constraint proposal_versions_attention_acknowledgements_object
    check (jsonb_typeof(attention_acknowledgements) = 'object' and pg_column_size(attention_acknowledgements) <= 16384);

create function public.acknowledge_proposal_warning(
  p_org_id uuid, p_proposal_id uuid, p_version_id uuid, p_client_instance_id uuid, p_token_hash_hex text, p_fence bigint, p_owner_epoch bigint,
  p_warning_id text, p_fingerprint text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_result jsonb;
begin
  perform private.require_draft_lease(p_org_id,p_proposal_id,p_version_id,p_client_instance_id,p_token_hash_hex,p_fence,p_owner_epoch);
  if coalesce(p_warning_id,'') !~ '^[A-Za-z0-9_:-]{1,120}$' or coalesce(p_fingerprint,'') !~ '^[0-9a-f]{14}$' then
    raise exception 'invalid warning acknowledgement' using errcode='22023';
  end if;
  update public.proposal_versions set attention_acknowledgements=attention_acknowledgements||jsonb_build_object(p_warning_id,p_fingerprint)
    where org_id=p_org_id and proposal_id=p_proposal_id and id=p_version_id and submitted_at is null
    returning attention_acknowledgements into v_result;
  if v_result is null then raise exception 'draft unavailable' using errcode='42501'; end if;
  return v_result;
end $$;
revoke all on function public.acknowledge_proposal_warning(uuid,uuid,uuid,uuid,text,bigint,bigint,text,text) from public, anon;
grant execute on function public.acknowledge_proposal_warning(uuid,uuid,uuid,uuid,text,bigint,bigint,text,text) to authenticated;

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
  return v_blockers;
end $function$;
