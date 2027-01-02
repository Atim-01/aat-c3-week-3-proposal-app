-- A revision copied the frozen client details, which omit the contact email, so later versions had no delivery recipient.
-- No existing row is changed.

-- The intake client email of the same version is the fallback. It is also immutable after submission.
create or replace function private.proposal_delivery_message(p_version public.proposal_versions)
returns jsonb language plpgsql stable set search_path = '' as $$
declare v_email text; v_company text; v_contact text; v_sales text; v_team text;
begin
  if p_version.frozen_snapshot#>>'{recipient,deliveryMode}'='email' and p_version.frozen_snapshot#>>'{recipient,emailConfirmed}'='true' then
    return jsonb_build_object('source','approved_snapshot','recipient',nullif(p_version.frozen_snapshot#>>'{recipient,email}',''),
      'subject',p_version.frozen_snapshot#>>'{email,subject}','body',p_version.frozen_snapshot#>>'{email,body}');
  end if;
  v_email:=lower(btrim(coalesce(nullif(btrim(p_version.client_snapshot->>'contactEmail'),''),p_version.intake->>'client_email','')));
  if char_length(v_email)>320 or v_email !~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$' then return jsonb_build_object('source','unavailable'); end if;
  v_company:=btrim(regexp_replace(coalesce(p_version.frozen_snapshot#>>'{client,companyName}',''),'[[:cntrl:][:space:]]+',' ','g'));
  v_contact:=btrim(regexp_replace(coalesce(p_version.frozen_snapshot#>>'{client,contactName}',''),'[[:cntrl:][:space:]]+',' ','g'));
  v_sales:=btrim(regexp_replace(coalesce(nullif(btrim(p_version.intake->>'salesperson_name'),''),p_version.frozen_snapshot#>>'{salesperson,displayName}',''),'[[:cntrl:][:space:]]+',' ','g'));
  v_team:=btrim(regexp_replace(coalesce(p_version.frozen_snapshot#>>'{organization,displayName}',''),'[[:cntrl:][:space:]]+',' ','g'));
  return jsonb_build_object('source','client_contact','recipient',v_email,'subject',left('Proposal for '||v_company,180),'body',
    'Hi '||coalesce(nullif(v_contact,''),'there')||E',\n\n'
    ||E'Thanks again for taking the time to speak with us. Based on our conversation, we have put together a customized proposal for your review. It is attached to this email as a PDF.\n\n'
    ||E'This document outlines the project scope, timeline, pricing details, and recommended approach.\n\n'
    ||E'If you have any questions or would like to make adjustments, feel free to reach out. We are happy to iterate with you.\n\n'
    ||E'Looking forward to hearing your thoughts.\n\nBest regards,\n\n'
    ||concat_ws(E'\n',nullif(v_sales,''),nullif(v_team,'')));
end $$;

-- New revisions keep the client email.
create or replace function public.start_proposal_revision(p_org_id uuid,p_proposal_id uuid,p_expected_version_id uuid,p_expected_hash_hex text,p_request_key uuid)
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
  if v_p.status not in ('approved','released','changes_requested','rejected') then raise exception 'proposal state does not allow a new revision' using errcode='40001'; end if;
  if exists(select 1 from public.proposal_delivery_operations d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_expected_version_id and d.status in ('queued','sending','unknown')) then raise exception 'delivery outcome must be resolved before a new revision' using errcode='55000'; end if;
  select coalesce(max(v2.version_no),0)+1 into v_no from public.proposal_versions v2 where v2.org_id=p_org_id and v2.proposal_id=p_proposal_id;
  v_document:=jsonb_set(v_v.proposal_document,'{sections}',coalesce((select jsonb_agg(jsonb_set(s,'{sourceRefs}','[]'::jsonb,true) order by n) from jsonb_array_elements(v_v.proposal_document->'sections') with ordinality e(s,n)),'[]'::jsonb),true);
  v_client_snapshot:=v_v.client_snapshot||coalesce(v_v.frozen_snapshot->'client','{}'::jsonb);
  if nullif(v_client_snapshot->>'contactEmail','') is null then v_client_snapshot:=v_client_snapshot||jsonb_build_object('contactEmail',lower(btrim(coalesce(v_v.intake->>'client_email','')))); end if;
  v_sources:=coalesce(v_v.frozen_snapshot->'sources','[]'::jsonb);
  insert into public.proposal_versions(org_id,proposal_id,id,version_no,revision,intake,commercial,proposal_document,created_by,client_snapshot,required_source_digests,branding_snapshot,document_gaps,document_warnings)
    values(p_org_id,p_proposal_id,v_version,v_no,0,v_v.intake,v_v.commercial,v_document,v_actor,v_client_snapshot,v_sources,v_v.frozen_snapshot#>'{organization,branding}','[]'::jsonb,'[]'::jsonb);
  insert into public.proposal_contributors(org_id,proposal_id,user_id,first_contributed_at,last_contributed_at) values(p_org_id,p_proposal_id,v_actor,clock_timestamp(),clock_timestamp())
    on conflict(org_id,proposal_id,user_id) do update set last_contributed_at=excluded.last_contributed_at;
  perform set_config('proposal.lifecycle_transition','new_revision',true);
  update public.proposals set current_version_id=v_version,status='draft',updated_at=clock_timestamp() where org_id=p_org_id and id=p_proposal_id;
  insert into public.proposal_revision_requests(org_id,proposal_id,request_key,requested_by,source_version_id,source_content_hash,new_version_id)
    values(p_org_id,p_proposal_id,p_request_key,v_actor,p_expected_version_id,v_v.snapshot_hash,v_version);
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id)
    values(p_org_id,v_actor,'proposal.revision_started','proposal_version',v_version,jsonb_build_object('from_version_id',p_expected_version_id,'from_version_no',v_v.version_no,'version_no',v_no,'request_key',p_request_key,'source_reattachment_required',jsonb_array_length(v_sources)>0),p_proposal_id,v_version);
  return query select v_version,v_no,0::bigint,v_p.owner_epoch;
end $$;
