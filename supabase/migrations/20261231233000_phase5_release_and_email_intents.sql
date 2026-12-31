-- Guarded release recording and transactional durable email intent creation.

create function public.record_external_proposal_delivery_verified(
  p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_artifact_id uuid,p_actor_id uuid,
  p_pdf_sha256_hex text,p_byte_size bigint,p_request_key uuid,p_method text,p_reported_at timestamptz,
  p_reason text,p_note text,p_confirmed boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype; v_a public.proposal_pdf_artifacts%rowtype;
  v_m public.memberships%rowtype; v_existing public.proposal_delivery_operations%rowtype; v_operation uuid; v_fingerprint text; v_now timestamptz:=clock_timestamp();
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'delivery recording unavailable' using errcode='42501'; end if;
  if p_pdf_sha256_hex !~ '^[0-9a-f]{64}$' or p_byte_size not between 1 and 20971520 or p_method not in ('existing_email','secure_portal','in_person','paper','other')
    or p_reported_at is null or p_reported_at>v_now+interval '5 minutes' or p_reported_at<v_now-interval '10 years'
    or char_length(btrim(coalesce(p_reason,''))) not between 8 and 500 or char_length(coalesce(p_note,''))>1000
    or coalesce(p_note,'') ~ '[[:cntrl:]]' or p_confirmed is distinct from true then raise exception 'external delivery record is invalid' using errcode='22023'; end if;
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  select * into v_m from public.memberships m where m.org_id=p_org_id and m.user_id=p_actor_id and m.status='active' for share;
  if not found or not (v_m.role in ('owner','admin','manager') or (v_m.role='sales_rep' and exists(select 1 from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id and p.owner_id=p_actor_id))) then raise exception 'external delivery record denied' using errcode='42501'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
  if not found then raise exception 'approved proposal unavailable' using errcode='P0002'; end if;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
  if not found then raise exception 'approved proposal unavailable' using errcode='P0002'; end if;
  v_fingerprint:=encode(extensions.digest(convert_to(private.canonical_jsonb(jsonb_build_object('orgId',p_org_id,'proposalId',p_proposal_id,'versionId',p_version_id,'artifactId',p_artifact_id,'method',p_method,'reportedAt',to_char(p_reported_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'reason',btrim(p_reason),'note',btrim(coalesce(p_note,'')),'sha256',p_pdf_sha256_hex,'byteSize',p_byte_size)),'UTF8'),'sha256'),'hex');
  select * into v_existing from public.proposal_delivery_operations d where d.org_id=p_org_id and d.request_key=p_request_key for update;
  if found then
    if v_existing.channel<>'external_recorded' or v_existing.requested_by<>p_actor_id or v_existing.proposal_id<>p_proposal_id or v_existing.version_id<>p_version_id or v_existing.artifact_id<>p_artifact_id or v_existing.request_fingerprint<>v_fingerprint then raise exception 'delivery idempotency key conflict' using errcode='23505'; end if;
      -- This SECURITY DEFINER RPC runs as service_role, so auth.uid() is null here.
      -- Active membership and actor/role-or-owner authorization were checked above under lock.
    return jsonb_build_object('operationId',v_existing.id,'status',v_existing.status,'proposalStatus',v_p.status,'idempotent',true,'reportedAt',v_existing.external_reported_at);
  end if;
  if v_p.archived_at is not null or v_p.current_version_id<>p_version_id or v_p.status<>'approved' or not private.can_export_approved_version(p_org_id,p_proposal_id,p_version_id,p_actor_id)
    or v_v.submitted_at is null or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot) then raise exception 'only the exact current approved version can be recorded as released' using errcode='42501'; end if;
  select * into v_a from public.proposal_pdf_artifacts a where a.org_id=p_org_id and a.id=p_artifact_id and a.proposal_id=p_proposal_id and a.version_id=p_version_id for update;
  if not found or v_a.state<>'ready' or v_a.approved_content_hash<>v_v.snapshot_hash or encode(v_a.pdf_sha256,'hex')<>p_pdf_sha256_hex or v_a.byte_size<>p_byte_size
    or not exists(select 1 from storage.objects o where o.bucket_id='proposal-artifacts' and o.name=v_a.storage_path) then raise exception 'verified current approved PDF artifact required' using errcode='42501'; end if;
  insert into public.proposal_delivery_operations(org_id,proposal_id,version_id,artifact_id,requested_by,channel,status,request_key,request_fingerprint,approved_content_hash,pdf_sha256,byte_size,external_method,external_reported_at,external_reason,external_note,completed_at)
    values(p_org_id,p_proposal_id,p_version_id,p_artifact_id,p_actor_id,'external_recorded','external_recorded',p_request_key,v_fingerprint,v_v.snapshot_hash,v_a.pdf_sha256,v_a.byte_size,p_method,p_reported_at,btrim(p_reason),nullif(btrim(coalesce(p_note,'')),''),v_now) returning id into v_operation;
  insert into public.proposal_delivery_events(org_id,operation_id,actor_id,event_kind,metadata) values(p_org_id,v_operation,p_actor_id,'external_recorded',jsonb_build_object('method',p_method,'reportedAt',p_reported_at,'pdfSha256',p_pdf_sha256_hex,'byteSize',p_byte_size,'confirmation',true));
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id)
    values(p_org_id,p_actor_id,'proposal.external_delivery_recorded','proposal_delivery_operation',v_operation,jsonb_build_object('method',p_method,'reported_at',p_reported_at,'approved_content_hash',encode(v_v.snapshot_hash,'hex'),'pdf_sha256',p_pdf_sha256_hex,'byte_size',p_byte_size),p_proposal_id,p_version_id,v_operation);
  perform set_config('proposal.lifecycle_transition','release',true);
  update public.proposals set status='released',updated_at=v_now where org_id=p_org_id and id=p_proposal_id and current_version_id=p_version_id and status='approved';
  if not found then raise exception 'proposal state changed during release recording' using errcode='40001'; end if;
  return jsonb_build_object('operationId',v_operation,'status','external_recorded','proposalStatus','released','idempotent',false,'reportedAt',p_reported_at);
end $$;

create function public.create_proposal_email_delivery_intent(
  p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_artifact_id uuid,p_actor_id uuid,p_pdf_sha256_hex text,p_byte_size bigint,p_request_key uuid,p_provider_mode text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype; v_a public.proposal_pdf_artifacts%rowtype;
  v_m public.memberships%rowtype; v_existing public.proposal_delivery_operations%rowtype; v_operation uuid; v_fingerprint text; v_recipient text; v_subject text; v_body text;
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'email delivery unavailable' using errcode='42501'; end if;
  if p_provider_mode<>'mock' or p_pdf_sha256_hex !~ '^[0-9a-f]{64}$' or p_byte_size not between 1 and 20971520 then raise exception 'email provider is unavailable or artifact evidence is invalid' using errcode='55000'; end if;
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
  v_recipient:=v_v.frozen_snapshot#>>'{recipient,email}';
  v_subject:=v_v.frozen_snapshot#>>'{email,subject}';
  v_body:=v_v.frozen_snapshot#>>'{email,body}';
  if coalesce(v_v.frozen_snapshot#>>'{recipient,deliveryMode}','')<>'email' or v_v.frozen_snapshot#>>'{recipient,emailConfirmed}'<>'true' or v_recipient is null or v_subject is null or v_body is null then raise exception 'approved version has no confirmed email recipient or message snapshot' using errcode='55000'; end if;
  v_fingerprint:=encode(extensions.digest(convert_to(private.canonical_jsonb(jsonb_build_object('orgId',p_org_id,'proposalId',p_proposal_id,'versionId',p_version_id,'artifactId',p_artifact_id,'approvedHash',encode(v_v.snapshot_hash,'hex'),'pdfSha256',p_pdf_sha256_hex,'byteSize',p_byte_size,'recipient',v_recipient,'subject',v_subject,'body',v_body,'providerMode',p_provider_mode)),'UTF8'),'sha256'),'hex');
  select * into v_existing from public.proposal_delivery_operations d where d.org_id=p_org_id and d.request_key=p_request_key for update;
  if found then
    if v_existing.channel<>'email' or v_existing.requested_by<>p_actor_id or v_existing.proposal_id<>p_proposal_id or v_existing.version_id<>p_version_id or v_existing.artifact_id<>p_artifact_id or v_existing.request_fingerprint<>v_fingerprint then raise exception 'email delivery idempotency key conflict' using errcode='23505'; end if;
      -- This SECURITY DEFINER RPC runs as service_role, so auth.uid() is null here.
      -- Active membership and actor/role-or-owner authorization were checked above under lock.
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
    values(p_org_id,p_actor_id,'proposal.email_delivery_queued','proposal_delivery_operation',v_operation,jsonb_build_object('provider_mode',p_provider_mode,'approved_content_hash',encode(v_v.snapshot_hash,'hex'),'pdf_sha256',p_pdf_sha256_hex,'byte_size',p_byte_size),p_proposal_id,p_version_id,v_operation);
  return jsonb_build_object('operationId',v_operation,'status','queued','channel','email','idempotent',false);
end $$;

create function public.get_proposal_delivery_preview(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_artifact_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id(); v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype; v_a public.proposal_pdf_artifacts%rowtype; v_latest public.proposal_delivery_operations%rowtype;
begin
  if v_actor is null or not private.can_access_final_proposal_pdf(p_org_id,p_proposal_id,p_version_id,v_actor) then raise exception 'delivery preview unavailable' using errcode='42501'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id;
  select * into v_a from public.proposal_pdf_artifacts a where a.org_id=p_org_id and a.id=p_artifact_id and a.proposal_id=p_proposal_id and a.version_id=p_version_id;
  if v_a.id is null or v_a.state<>'ready' or v_a.approved_content_hash<>v_v.snapshot_hash then raise exception 'delivery preview unavailable' using errcode='42501'; end if;
  select * into v_latest from public.proposal_delivery_operations d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id order by d.created_at desc limit 1;
  return jsonb_build_object('proposalStatus',v_p.status,'current',v_p.current_version_id=p_version_id and v_p.archived_at is null,
    'artifact',jsonb_build_object('id',v_a.id,'storagePath',v_a.storage_path,'pdfSha256',encode(v_a.pdf_sha256,'hex'),'byteSize',v_a.byte_size),
    'emailAvailable',v_v.frozen_snapshot#>>'{recipient,deliveryMode}'='email' and v_v.frozen_snapshot#>>'{recipient,emailConfirmed}'='true' and nullif(v_v.frozen_snapshot#>>'{recipient,email}','') is not null,
    'recipientEmail',case when v_v.frozen_snapshot#>>'{recipient,deliveryMode}'='email' and v_v.frozen_snapshot#>>'{recipient,emailConfirmed}'='true' then v_v.frozen_snapshot#>>'{recipient,email}' else null end,
    'subject',case when v_v.frozen_snapshot#>>'{recipient,deliveryMode}'='email' then v_v.frozen_snapshot#>>'{email,subject}' else null end,
    'body',case when v_v.frozen_snapshot#>>'{recipient,deliveryMode}'='email' then v_v.frozen_snapshot#>>'{email,body}' else null end,
    'latestDelivery',case when v_latest.id is null then null else jsonb_build_object('operationId',v_latest.id,'channel',v_latest.channel,'status',v_latest.status,'retryable',v_latest.retryable,'errorCode',v_latest.last_error_code,'reason',v_latest.external_reason,'synthetic',v_latest.channel='email' and v_latest.provider_mode='mock','createdAt',v_latest.created_at,'acceptedAt',v_latest.provider_accepted_at,'deliveredAt',v_latest.provider_delivered_at) end);
end $$;

create function public.list_proposal_delivery_history(p_org_id uuid,p_proposal_id uuid,p_limit integer default 50)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id(); v_result jsonb;
begin
  if v_actor is null or p_limit not between 1 and 100 or not private.can_read_proposal(p_org_id,p_proposal_id) then raise exception 'delivery history unavailable' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('operationId',d.id,'versionId',d.version_id,'channel',d.channel,'status',d.status,'method',d.external_method,'reportedAt',d.external_reported_at,'reason',d.external_reason,'note',d.external_note,'createdAt',d.created_at,'acceptedAt',d.provider_accepted_at,'deliveredAt',d.provider_delivered_at,'errorCode',d.last_error_code) order by d.created_at desc),'[]'::jsonb)
    into v_result from (select * from public.proposal_delivery_operations x where x.org_id=p_org_id and x.proposal_id=p_proposal_id order by x.created_at desc limit p_limit) d;
  return v_result;
end $$;

create or replace function public.get_proposal_pdf_export(p_org_id uuid,p_proposal_id uuid,p_version_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_d public.proposal_pdf_export_details%rowtype;v_a public.proposal_pdf_artifacts%rowtype;
begin
  if v_actor is null or not private.can_read_proposal(p_org_id,p_proposal_id) then raise exception 'PDF export unavailable' using errcode='42501'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id;
  select * into v_d from public.proposal_pdf_export_details d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id order by d.created_at desc limit 1;
  if not found then return jsonb_build_object('status','not_requested','current',v_p.current_version_id=p_version_id and v_p.status in ('approved','released'),'businessStatus',v_p.status); end if;
  if v_d.artifact_id is not null then select * into v_a from public.proposal_pdf_artifacts a where a.org_id=p_org_id and a.id=v_d.artifact_id; end if;
  return jsonb_build_object('operationId',v_d.operation_id,'status',v_d.state,'retryable',v_d.retryable,'errorCode',v_d.last_error_code,'artifact',case when v_a.id is null then null else jsonb_build_object('id',v_a.id,'status',v_a.state,'byteSize',v_a.byte_size,'rendererVersion',v_a.renderer_version,'createdAt',v_a.created_at) end,'current',v_p.current_version_id=p_version_id and v_p.status in ('approved','released') and v_p.archived_at is null,'businessStatus',v_p.status);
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
  return jsonb_build_object('artifactId',v_a.id,'proposalId',v_a.proposal_id,'versionId',v_a.version_id,'storagePath',v_a.storage_path,'pdfSha256',encode(v_a.pdf_sha256,'hex'),'byteSize',v_a.byte_size,'title',v_p.title,'versionNo',v_v.version_no);
end $$;

create or replace function public.record_proposal_pdf_download(p_org_id uuid,p_artifact_id uuid,p_pdf_sha256_hex text,p_byte_size bigint)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_a public.proposal_pdf_artifacts%rowtype;
begin
  if v_actor is null or not private.is_active_member(p_org_id) or p_pdf_sha256_hex !~ '^[0-9a-f]{64}$' then raise exception 'PDF unavailable' using errcode='42501'; end if;
  select * into v_a from public.proposal_pdf_artifacts a where a.org_id=p_org_id and a.id=p_artifact_id;
  if not found or v_a.state<>'ready' or encode(v_a.pdf_sha256,'hex')<>p_pdf_sha256_hex or v_a.byte_size<>p_byte_size or not private.can_access_final_proposal_pdf(p_org_id,v_a.proposal_id,v_a.version_id,v_actor) then raise exception 'PDF access changed before download' using errcode='42501'; end if;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id) values(p_org_id,v_actor,'proposal.pdf_download_served','pdf_artifact',v_a.id,jsonb_build_object('pdf_sha256',p_pdf_sha256_hex,'byte_size',p_byte_size),v_a.proposal_id,v_a.version_id);
  return true;
end $$;

revoke all on function private.can_access_final_proposal_pdf(uuid,uuid,uuid,uuid),public.record_external_proposal_delivery_verified(uuid,uuid,uuid,uuid,uuid,text,bigint,uuid,text,timestamptz,text,text,boolean),public.create_proposal_email_delivery_intent(uuid,uuid,uuid,uuid,uuid,text,bigint,uuid,text) from public,anon,authenticated;
grant execute on function public.record_external_proposal_delivery_verified(uuid,uuid,uuid,uuid,uuid,text,bigint,uuid,text,timestamptz,text,text,boolean),public.create_proposal_email_delivery_intent(uuid,uuid,uuid,uuid,uuid,text,bigint,uuid,text) to service_role;
revoke all on function public.get_proposal_delivery_preview(uuid,uuid,uuid,uuid),public.list_proposal_delivery_history(uuid,uuid,integer),public.get_proposal_pdf_export(uuid,uuid,uuid),public.authorize_proposal_pdf_download(uuid,uuid),public.record_proposal_pdf_download(uuid,uuid,text,bigint) from public,anon;
grant execute on function public.get_proposal_delivery_preview(uuid,uuid,uuid,uuid),public.list_proposal_delivery_history(uuid,uuid,integer),public.get_proposal_pdf_export(uuid,uuid,uuid),public.authorize_proposal_pdf_download(uuid,uuid),public.record_proposal_pdf_download(uuid,uuid,text,bigint) to authenticated;

