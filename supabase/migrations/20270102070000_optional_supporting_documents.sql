-- Supporting documents are optional. Only documents that are ready and included are used,
-- and a failed, excluded, processing or removed document never blocks submission.
-- Function bodies only: signatures, grants, lease, reviewer and approval checks are unchanged.

-- Removes the processing and previous-version reattachment blockers.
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
    else v_body:=null;
    end if;
    if nullif(btrim(coalesce(v_body,'')),'') is null then v_blockers:=v_blockers||jsonb_build_array(jsonb_build_object('code','blocking_gap','field',v_field,'message',left(coalesce(v_gap->>'message','Resolve a blocking information gap.'),500))); end if;
  end loop;
  return v_blockers;
end $function$;

-- The frozen snapshot lists only the documents the proposal could use.
CREATE OR REPLACE FUNCTION private.build_proposal_approval_snapshot(p_org_id uuid, p_proposal_id uuid, p_version_id uuid, p_reviewer_id uuid, p_submitted_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype; v_o public.organizations%rowtype;
  v_profile public.profiles%rowtype; v_org_settings public.organization_settings%rowtype;
  v_delivery public.proposal_delivery_preferences%rowtype;
  v_branding jsonb; v_sections jsonb; v_sources jsonb; v_facts jsonb; v_review_warnings jsonb; v_recipient jsonb; v_email jsonb;
begin
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id;
  select * into v_o from public.organizations o where o.id=p_org_id;
  select * into v_profile from public.profiles pr where pr.id=v_p.owner_id;
  select * into v_org_settings from public.organization_settings s where s.org_id=p_org_id;
  select * into v_delivery from public.proposal_delivery_preferences d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id;
  v_branding:=coalesce(v_v.branding_snapshot,jsonb_build_object('organizationName',v_o.display_name,'logoPath',null,'templateVersion','proposal-template-v1','primaryColor','#14324a','accentColor','#187e83')) || jsonb_build_object('organizationName',coalesce(nullif(v_org_settings.brand_name,''),v_o.display_name),'primaryColor',coalesce(v_org_settings.brand_color,v_v.branding_snapshot->>'primaryColor','#14324a'));
  select coalesce(jsonb_agg(jsonb_build_object('key',s->>'key','body',s->>'body') order by array_position(array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps'],s->>'key')),'[]'::jsonb) into v_sections from jsonb_array_elements(v_v.proposal_document->'sections') s;
  select coalesce(jsonb_agg(jsonb_build_object('fileName',f.original_name,'mimeType',f.mime_type,'sha256',encode(f.sha256,'hex')) order by f.original_name,encode(f.sha256,'hex')),'[]'::jsonb) into v_sources from public.supporting_files f where f.org_id=p_org_id and f.proposal_id=p_proposal_id and f.version_id=p_version_id and f.state='ready' and f.include_in_generation;
  v_facts:=jsonb_build_object('dateOfCall',nullif(v_v.intake->>'date_of_call',''),'clientNeedsSummary',v_v.intake->>'client_needs_summary','projectScope',v_v.intake->>'project_scope','goalsAndObjectives',v_v.intake->>'goals_and_objectives','recommendedServices',v_v.intake->>'recommended_services','proposedTimeline',v_v.intake->>'proposed_timeline','timelineConfirmed',not (coalesce(v_v.intake->>'proposed_timeline','') ~* '^(tbd|to be confirmed|not confirmed)$'));
  v_review_warnings:=private.proposal_submission_warnings(p_org_id,p_proposal_id,p_version_id);
  if v_delivery.delivery_mode='email' and v_delivery.email_confirmed then v_recipient:=jsonb_build_object('deliveryMode','email','email',v_delivery.recipient_email,'emailConfirmed',true); v_email:=jsonb_build_object('subject',v_delivery.email_subject,'body',v_delivery.email_body,'bodyFormat','text/plain');
  else v_recipient:=jsonb_build_object('deliveryMode','export_only','email',null,'emailConfirmed',false); v_email:=null; end if;
  return jsonb_build_object('schemaVersion','proposal-approval-v1','organization',jsonb_build_object('id',p_org_id,'displayName',v_branding->>'organizationName','branding',v_branding,'defaultCurrency',coalesce(v_org_settings.currency_default,v_v.commercial->>'currency')),
    'proposal',jsonb_build_object('id',v_p.id,'title',v_p.title,'versionId',v_v.id,'versionNo',v_v.version_no,'revision',v_v.revision),'client',jsonb_build_object('companyName',v_v.client_snapshot->>'companyName','contactName',v_v.client_snapshot->>'contactName','industry',coalesce(v_v.client_snapshot->>'industry','')),
    'recipient',v_recipient,'email',v_email,'salesperson',jsonb_build_object('userId',v_p.owner_id,'displayName',coalesce(nullif(v_profile.full_name,''),v_v.intake->>'salesperson_name','Sales representative')),
    'facts',v_facts,'commercial',v_v.commercial,'sections',v_sections,'sources',v_sources,'documentGaps',coalesce(v_v.document_gaps,'[]'::jsonb),'documentWarnings',coalesce(v_v.document_warnings,'[]'::jsonb),
    'template',jsonb_build_object('id','proposal-template-v1','schemaVersion','proposal-v1','sectionOrder',jsonb_build_array('executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps')),'reviewWarnings',v_review_warnings,'submittedAtUtc',to_char(p_submitted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
end $function$;

-- A document that finishes after a generation started stays excluded until the user includes it,
-- so it cannot make that generation stale.
CREATE OR REPLACE FUNCTION public.finalize_supporting_file(p_org_id uuid, p_file_id uuid, p_state text, p_extracted_text text, p_error text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_object_exists boolean:=false;
begin
  if p_state not in ('ready','failed') or (p_extracted_text is not null and octet_length(p_extracted_text)>262144) or char_length(coalesce(p_error,''))>300 then raise exception 'invalid extraction result' using errcode='22023'; end if;
  if p_state='ready' and coalesce(p_extracted_text,'') !~ '[^[:space:]]' then raise exception 'invalid extraction result' using errcode='22023'; end if;
  if p_state='ready' then
    if to_regclass('storage.objects') is null then raise exception 'private storage is unavailable' using errcode='55000'; end if;
    execute 'select exists(select 1 from storage.objects o join public.supporting_files f on f.object_path=o.name where o.bucket_id=$1 and f.org_id=$2 and f.id=$3)'
      into v_object_exists using 'proposal-evidence',p_org_id,p_file_id;
    if not v_object_exists then raise exception 'uploaded object is unavailable' using errcode='P0002'; end if;
  end if;
  update public.supporting_files f set state=p_state,
    extracted_text=case when p_state='ready' then p_extracted_text else null end,
    extraction_error=case when p_state='failed' then p_error else null end,
    include_in_generation=p_state='ready' and not exists(
      select 1 from public.generation_operations g
      where g.org_id=f.org_id and g.proposal_id=f.proposal_id and g.version_id=f.version_id and g.kind in ('generate_full','regenerate_section') and g.created_at>=f.updated_at
        and (g.status in ('queued','running','unknown') or exists(select 1 from public.generation_candidates c where c.org_id=g.org_id and c.operation_id=g.id and c.state='pending'))),
    updated_at=clock_timestamp()
    where f.org_id=p_org_id and f.id=p_file_id and f.created_by=(select auth.uid()) and f.state='reserved' and private.is_active_member(p_org_id)
      and exists(select 1 from public.proposals p where p.org_id=f.org_id and p.id=f.proposal_id and p.owner_id=(select auth.uid()) and p.status='draft' and p.current_version_id=f.version_id);
  if not found then raise exception 'file reservation unavailable' using errcode='42501'; end if;
end $function$;

comment on column public.proposal_versions.required_source_digests is 'Source digests of the previous reviewed version, kept for reference. Reattachment is optional.';
