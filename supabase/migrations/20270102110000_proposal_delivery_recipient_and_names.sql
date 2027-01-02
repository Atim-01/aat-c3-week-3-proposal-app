-- Email delivery for approved versions, professional document names, and the intake salesperson name.
-- No existing row is changed: frozen snapshots, hashes, approvals and PDF artifacts stay exactly as approved.

-- New submissions freeze the salesperson name entered during intake. The profile name is only a fallback.
create or replace function private.build_proposal_approval_snapshot(p_org_id uuid, p_proposal_id uuid, p_version_id uuid, p_reviewer_id uuid, p_submitted_at timestamp with time zone)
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
    'recipient',v_recipient,'email',v_email,'salesperson',jsonb_build_object('userId',v_p.owner_id,'displayName',coalesce(nullif(btrim(v_v.intake->>'salesperson_name'),''),nullif(btrim(v_profile.full_name),''),'Sales representative')),
    'facts',v_facts,'commercial',v_v.commercial,'sections',v_sections,'sources',v_sources,'documentGaps',coalesce(v_v.document_gaps,'[]'::jsonb),'documentWarnings',coalesce(v_v.document_warnings,'[]'::jsonb),
    'template',jsonb_build_object('id','proposal-template-v1','schemaVersion','proposal-v1','sectionOrder',jsonb_build_array('executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps')),'reviewWarnings',v_review_warnings,'submittedAtUtc',to_char(p_submitted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
end $function$;

-- One source for the client message of an approved version. A recipient and message frozen at approval always win.
-- Otherwise the client email saved on the same version is used; guard_frozen_proposal_version makes it immutable on submission.
-- The sender confirms the recipient before an intent is created.
create function private.proposal_delivery_message(p_version public.proposal_versions)
returns jsonb language plpgsql stable set search_path = '' as $$
declare v_email text; v_company text; v_contact text; v_sales text; v_team text;
begin
  if p_version.frozen_snapshot#>>'{recipient,deliveryMode}'='email' and p_version.frozen_snapshot#>>'{recipient,emailConfirmed}'='true' then
    return jsonb_build_object('source','approved_snapshot','recipient',nullif(p_version.frozen_snapshot#>>'{recipient,email}',''),
      'subject',p_version.frozen_snapshot#>>'{email,subject}','body',p_version.frozen_snapshot#>>'{email,body}');
  end if;
  v_email:=lower(btrim(coalesce(p_version.client_snapshot->>'contactEmail','')));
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
revoke all on function private.proposal_delivery_message(public.proposal_versions) from public,anon,authenticated;

create or replace function public.get_proposal_delivery_preview(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_artifact_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id(); v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype; v_a public.proposal_pdf_artifacts%rowtype; v_latest public.proposal_delivery_operations%rowtype; v_message jsonb;
begin
  if v_actor is null or not private.can_access_final_proposal_pdf(p_org_id,p_proposal_id,p_version_id,v_actor) then raise exception 'delivery preview unavailable' using errcode='42501'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id;
  select * into v_a from public.proposal_pdf_artifacts a where a.org_id=p_org_id and a.id=p_artifact_id and a.proposal_id=p_proposal_id and a.version_id=p_version_id;
  if v_a.id is null or v_a.state<>'ready' or v_a.approved_content_hash<>v_v.snapshot_hash then raise exception 'delivery preview unavailable' using errcode='42501'; end if;
  v_message:=private.proposal_delivery_message(v_v);
  select * into v_latest from public.proposal_delivery_operations d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id order by d.created_at desc limit 1;
  return jsonb_build_object('proposalStatus',v_p.status,'current',v_p.current_version_id=p_version_id and v_p.archived_at is null,
    'artifact',jsonb_build_object('id',v_a.id,'storagePath',v_a.storage_path,'pdfSha256',encode(v_a.pdf_sha256,'hex'),'byteSize',v_a.byte_size),
    'clientName',v_v.frozen_snapshot#>>'{client,companyName}','title',v_v.frozen_snapshot#>>'{proposal,title}','versionNo',v_v.version_no,
    'emailAvailable',v_message->>'recipient' is not null,'recipientEmail',v_message->>'recipient','subject',v_message->>'subject','body',v_message->>'body',
    'latestDelivery',case when v_latest.id is null then null else jsonb_build_object('operationId',v_latest.id,'channel',v_latest.channel,'status',v_latest.status,'retryable',v_latest.retryable,'errorCode',v_latest.last_error_code,'reason',v_latest.external_reason,'providerMode',v_latest.provider_mode,'synthetic',v_latest.channel='email' and v_latest.provider_mode='mock','createdAt',v_latest.created_at,'acceptedAt',v_latest.provider_accepted_at,'deliveredAt',v_latest.provider_delivered_at) end);
end $$;

create or replace function public.create_proposal_email_delivery_intent(
  p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_artifact_id uuid,p_actor_id uuid,p_pdf_sha256_hex text,p_byte_size bigint,p_request_key uuid,p_provider_mode text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype; v_a public.proposal_pdf_artifacts%rowtype;
  v_m public.memberships%rowtype; v_existing public.proposal_delivery_operations%rowtype; v_operation uuid; v_fingerprint text; v_recipient text; v_subject text; v_body text; v_message jsonb;
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'email delivery unavailable' using errcode='42501'; end if;
  if p_provider_mode not in ('mock','smtp') or p_pdf_sha256_hex !~ '^[0-9a-f]{64}$' or p_byte_size not between 1 and 20971520 then raise exception 'email provider is unavailable or artifact evidence is invalid' using errcode='55000'; end if;
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  select * into v_m from public.memberships m where m.org_id=p_org_id and m.user_id=p_actor_id and m.status='active' for share;
  if not found then raise exception 'email delivery denied' using errcode='42501'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
  if not found then raise exception 'approved proposal unavailable' using errcode='P0002'; end if;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
  if not found then raise exception 'approved proposal unavailable' using errcode='P0002'; end if;
  if not (v_m.role in ('owner','admin','manager') or (v_m.role='sales_rep' and v_p.owner_id=p_actor_id)) then raise exception 'email delivery denied' using errcode='42501'; end if;
  select * into v_a from public.proposal_pdf_artifacts a where a.org_id=p_org_id and a.id=p_artifact_id and a.proposal_id=p_proposal_id and a.version_id=p_version_id for update;
  if not found then raise exception 'approved PDF unavailable' using errcode='P0002'; end if;
  v_message:=private.proposal_delivery_message(v_v);
  v_recipient:=v_message->>'recipient';
  v_subject:=v_message->>'subject';
  v_body:=v_message->>'body';
  if v_recipient is null or v_subject is null or v_body is null then raise exception 'approved version has no client email address' using errcode='55000'; end if;
  v_fingerprint:=encode(extensions.digest(convert_to(private.canonical_jsonb(jsonb_build_object('orgId',p_org_id,'proposalId',p_proposal_id,'versionId',p_version_id,'artifactId',p_artifact_id,'approvedHash',encode(v_v.snapshot_hash,'hex'),'pdfSha256',p_pdf_sha256_hex,'byteSize',p_byte_size,'recipient',v_recipient,'subject',v_subject,'body',v_body,'providerMode',p_provider_mode)),'UTF8'),'sha256'),'hex');
  select * into v_existing from public.proposal_delivery_operations d where d.org_id=p_org_id and d.request_key=p_request_key for update;
  if found then
    if v_existing.channel<>'email' or v_existing.requested_by<>p_actor_id or v_existing.proposal_id<>p_proposal_id or v_existing.version_id<>p_version_id or v_existing.artifact_id<>p_artifact_id or v_existing.request_fingerprint<>v_fingerprint then raise exception 'email delivery idempotency key conflict' using errcode='23505'; end if;
    return jsonb_build_object('operationId',v_existing.id,'status',v_existing.status,'channel',v_existing.channel,'idempotent',true);
  end if;
  if v_p.archived_at is not null or v_p.current_version_id<>p_version_id or v_p.status<>'approved' or not private.can_export_approved_version(p_org_id,p_proposal_id,p_version_id,p_actor_id)
    or v_v.submitted_at is null or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot)
    or v_a.state<>'ready' or v_a.approved_content_hash<>v_v.snapshot_hash or encode(v_a.pdf_sha256,'hex')<>p_pdf_sha256_hex or v_a.byte_size<>p_byte_size
    or not exists(select 1 from storage.objects o where o.bucket_id='proposal-artifacts' and o.name=v_a.storage_path) then raise exception 'only the exact current approved PDF can be queued for email' using errcode='42501'; end if;
  insert into public.proposal_delivery_operations(org_id,proposal_id,version_id,artifact_id,requested_by,channel,status,request_key,request_fingerprint,approved_content_hash,pdf_sha256,byte_size,recipient_email,email_subject,email_body,provider_mode)
    values(p_org_id,p_proposal_id,p_version_id,p_artifact_id,p_actor_id,'email','queued',p_request_key,v_fingerprint,v_v.snapshot_hash,v_a.pdf_sha256,v_a.byte_size,v_recipient,v_subject,v_body,p_provider_mode) returning id into v_operation;
  insert into public.proposal_delivery_dispatch_outbox(org_id,operation_id,event_kind) values(p_org_id,v_operation,'proposal/delivery.email.requested');
  insert into public.proposal_delivery_events(org_id,operation_id,actor_id,event_kind,metadata) values(p_org_id,v_operation,p_actor_id,'intent_created',jsonb_build_object('providerMode',p_provider_mode,'approvedContentHash',encode(v_v.snapshot_hash,'hex'),'pdfSha256',p_pdf_sha256_hex,'byteSize',p_byte_size));
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id)
    values(p_org_id,p_actor_id,'proposal.email_delivery_queued','proposal_delivery_operation',v_operation,jsonb_build_object('provider_mode',p_provider_mode,'recipient_source',v_message->>'source','approved_content_hash',encode(v_v.snapshot_hash,'hex'),'pdf_sha256',p_pdf_sha256_hex,'byte_size',p_byte_size),p_proposal_id,p_version_id,v_operation);
  return jsonb_build_object('operationId',v_operation,'status','queued','channel','email','idempotent',false);
end $$;

create or replace function public.claim_proposal_email_delivery(p_operation_id uuid,p_claim_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_d public.proposal_delivery_operations%rowtype; v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype;
  v_m public.memberships%rowtype; v_org_active boolean:=false; v_member_active boolean:=false; v_now timestamptz:=clock_timestamp();
begin
  if coalesce(auth.role(),'')<>'service_role' or p_claim_id is null then raise exception 'email delivery worker unavailable' using errcode='42501'; end if;
  select * into v_d from public.proposal_delivery_operations d where d.id=p_operation_id and d.channel='email';
  if not found then return jsonb_build_object('state','unavailable'); end if;
  perform 1 from public.organizations o where o.id=v_d.org_id and o.state='active' for key share; v_org_active:=found;
  select * into v_m from public.memberships m where m.org_id=v_d.org_id and m.user_id=v_d.requested_by and m.status='active' for share;
  v_member_active:=found;
  select * into v_p from public.proposals p where p.org_id=v_d.org_id and p.id=v_d.proposal_id for update;
  select * into v_v from public.proposal_versions v where v.org_id=v_d.org_id and v.proposal_id=v_d.proposal_id and v.id=v_d.version_id for update;
  select * into v_d from public.proposal_delivery_operations d where d.id=p_operation_id and d.org_id=v_d.org_id and d.channel='email' for update;
  if not found then return jsonb_build_object('state','unavailable'); end if;
  if v_d.status='sending' and v_d.worker_claim_expires_at<=v_now then
    if v_d.provider_call_started_at is not null then
      update public.proposal_delivery_operations d set status='unknown',worker_claim_id=null,worker_claim_expires_at=null,retryable=false,last_error_code='provider_outcome_unknown',updated_at=v_now where d.id=v_d.id;
      insert into public.proposal_delivery_events(org_id,operation_id,event_kind,metadata) values(v_d.org_id,v_d.id,'outcome_unknown',jsonb_build_object('reason','worker_claim_expired_after_provider_start'));
      insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id)
        values(v_d.org_id,null,'proposal.email_delivery_outcome_unknown','proposal_delivery_operation',v_d.id,jsonb_build_object('error_code','provider_outcome_unknown'),v_d.proposal_id,v_d.version_id,v_d.id);
      return jsonb_build_object('state','unknown');
    end if;
    update public.proposal_delivery_operations d set status='queued',worker_claim_id=null,worker_claim_expires_at=null,updated_at=v_now where d.id=v_d.id;
    update public.proposal_delivery_dispatch_outbox b set state='pending',attempts=0,next_attempt_at=v_now,claim_id=null,claim_expires_at=null,last_error_code='worker_interrupted_before_provider',updated_at=v_now where b.org_id=v_d.org_id and b.operation_id=v_d.id;
    return jsonb_build_object('state','requeued_before_provider');
  end if;
  if v_d.status<>'queued' or v_d.provider_call_started_at is not null then return jsonb_build_object('state',v_d.status); end if;
  if not v_org_active or not v_member_active then
    update public.proposal_delivery_operations d set status='stale',retryable=false,last_error_code='requester_membership_revoked',completed_at=v_now,updated_at=v_now where d.id=v_d.id;
    insert into public.proposal_delivery_events(org_id,operation_id,event_kind,metadata) values(v_d.org_id,v_d.id,'stale',jsonb_build_object('reason','requester_membership_revoked'));
    insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id) values(v_d.org_id,null,'proposal.email_delivery_stale','proposal_delivery_operation',v_d.id,jsonb_build_object('error_code','requester_membership_revoked'),v_d.proposal_id,v_d.version_id,v_d.id);
    return jsonb_build_object('state','stale');
  end if;
  if v_p.id is null or v_v.id is null or v_p.archived_at is not null or v_p.status<>'approved' or v_p.current_version_id<>v_d.version_id
    or not (v_m.role in ('owner','admin','manager') or (v_m.role='sales_rep' and v_p.owner_id=v_d.requested_by))
    or v_v.snapshot_hash is distinct from v_d.approved_content_hash or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot)
    or private.proposal_delivery_message(v_v)->>'recipient' is distinct from v_d.recipient_email
    or v_d.provider_mode not in ('mock','smtp') or v_d.retryable or v_d.artifact_id is null
    or not exists(select 1 from public.proposal_pdf_artifacts a where a.org_id=v_d.org_id and a.id=v_d.artifact_id and a.proposal_id=v_d.proposal_id and a.version_id=v_d.version_id and a.state='ready' and a.approved_content_hash=v_d.approved_content_hash and a.pdf_sha256=v_d.pdf_sha256 and a.byte_size=v_d.byte_size)
    or not exists(select 1 from storage.objects o join public.proposal_pdf_artifacts a on a.storage_path=o.name where o.bucket_id='proposal-artifacts' and a.org_id=v_d.org_id and a.id=v_d.artifact_id) then
    update public.proposal_delivery_operations d set status='stale',retryable=false,last_error_code='approved_context_changed',completed_at=v_now,updated_at=v_now where d.id=v_d.id;
    insert into public.proposal_delivery_events(org_id,operation_id,event_kind,metadata) values(v_d.org_id,v_d.id,'stale',jsonb_build_object('reason','approved_context_changed'));
    return jsonb_build_object('state','stale');
  end if;
  update public.proposal_delivery_operations d set status='sending',worker_claim_id=p_claim_id,worker_claim_expires_at=v_now+interval '120 seconds',attempt_count=d.attempt_count+1,updated_at=v_now where d.id=v_d.id;
  return jsonb_build_object('state','claimed','operationId',v_d.id,'orgId',v_d.org_id,'proposalId',v_d.proposal_id,'versionId',v_d.version_id,
    'artifactId',v_d.artifact_id,'storagePath',(select a.storage_path from public.proposal_pdf_artifacts a where a.org_id=v_d.org_id and a.id=v_d.artifact_id),
    'pdfSha256',encode(v_d.pdf_sha256,'hex'),'byteSize',v_d.byte_size,'recipient',v_d.recipient_email,'subject',v_d.email_subject,'body',v_d.email_body,'providerMode',v_d.provider_mode,
    'clientName',v_v.frozen_snapshot#>>'{client,companyName}','title',v_v.frozen_snapshot#>>'{proposal,title}','versionNo',v_v.version_no);
end $$;

create or replace function public.authorize_proposal_pdf_download(p_org_id uuid,p_artifact_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_a public.proposal_pdf_artifacts%rowtype;v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_d public.approval_decisions%rowtype;
begin
  if v_actor is null or not private.is_active_member(p_org_id) then raise exception 'PDF unavailable' using errcode='42501'; end if;
  select * into v_a from public.proposal_pdf_artifacts a where a.org_id=p_org_id and a.id=p_artifact_id;
  if not found then raise exception 'PDF unavailable' using errcode='P0002'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=v_a.proposal_id;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=v_a.proposal_id and v.id=v_a.version_id;
  select * into v_d from public.approval_decisions d where d.org_id=p_org_id and d.proposal_id=v_a.proposal_id and d.version_id=v_a.version_id and d.decision='approved';
  if v_a.state<>'ready' or v_p.current_version_id<>v_a.version_id or not private.can_access_final_proposal_pdf(p_org_id,v_a.proposal_id,v_a.version_id,v_actor)
    or v_v.snapshot_hash<>v_a.approved_content_hash or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot)
    or v_d.id is null or v_d.content_hash<>v_a.approved_content_hash then raise exception 'PDF unavailable' using errcode='42501'; end if;
  return jsonb_build_object('artifactId',v_a.id,'proposalId',v_a.proposal_id,'versionId',v_a.version_id,'storagePath',v_a.storage_path,'pdfSha256',encode(v_a.pdf_sha256,'hex'),'byteSize',v_a.byte_size,'clientName',v_v.frozen_snapshot#>>'{client,companyName}','title',v_v.frozen_snapshot#>>'{proposal,title}','versionNo',v_v.version_no);
end $$;
