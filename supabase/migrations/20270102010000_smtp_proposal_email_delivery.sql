-- Allow Gmail SMTP proposal delivery while preserving mock mode, approval guards,
-- duplicate-send uniqueness, and accepted-versus-delivered settlement.

alter table public.proposal_delivery_operations drop constraint if exists proposal_delivery_operations_provider_mode_check;
alter table public.proposal_delivery_operations
  add constraint proposal_delivery_operations_provider_mode_check
  check (provider_mode is null or provider_mode in ('mock','resend','smtp'));

create or replace function public.create_proposal_email_delivery_intent(
  p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_artifact_id uuid,p_actor_id uuid,p_pdf_sha256_hex text,p_byte_size bigint,p_request_key uuid,p_provider_mode text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype; v_a public.proposal_pdf_artifacts%rowtype;
  v_m public.memberships%rowtype; v_existing public.proposal_delivery_operations%rowtype; v_operation uuid; v_fingerprint text; v_recipient text; v_subject text; v_body text;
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
  v_recipient:=v_v.frozen_snapshot#>>'{recipient,email}';
  v_subject:=v_v.frozen_snapshot#>>'{email,subject}';
  v_body:=v_v.frozen_snapshot#>>'{email,body}';
  if coalesce(v_v.frozen_snapshot#>>'{recipient,deliveryMode}','')<>'email' or v_v.frozen_snapshot#>>'{recipient,emailConfirmed}'<>'true' or v_recipient is null or v_subject is null or v_body is null then raise exception 'approved version has no confirmed email recipient or message snapshot' using errcode='55000'; end if;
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
    values(p_org_id,p_actor_id,'proposal.email_delivery_queued','proposal_delivery_operation',v_operation,jsonb_build_object('provider_mode',p_provider_mode,'approved_content_hash',encode(v_v.snapshot_hash,'hex'),'pdf_sha256',p_pdf_sha256_hex,'byte_size',p_byte_size),p_proposal_id,p_version_id,v_operation);
  return jsonb_build_object('operationId',v_operation,'status','queued','channel','email','idempotent',false);
end $$;

create or replace function public.get_proposal_delivery_preview(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_artifact_id uuid)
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
    'latestDelivery',case when v_latest.id is null then null else jsonb_build_object('operationId',v_latest.id,'channel',v_latest.channel,'status',v_latest.status,'retryable',v_latest.retryable,'errorCode',v_latest.last_error_code,'reason',v_latest.external_reason,'providerMode',v_latest.provider_mode,'synthetic',v_latest.channel='email' and v_latest.provider_mode='mock','createdAt',v_latest.created_at,'acceptedAt',v_latest.provider_accepted_at,'deliveredAt',v_latest.provider_delivered_at) end);
end $$;

create or replace function public.list_proposal_delivery_history(p_org_id uuid,p_proposal_id uuid,p_limit integer default 50)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id(); v_result jsonb;
begin
  if v_actor is null or p_limit not between 1 and 100 or not private.can_read_proposal(p_org_id,p_proposal_id) then raise exception 'delivery history unavailable' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('operationId',d.id,'versionId',d.version_id,'channel',d.channel,'status',d.status,'method',d.external_method,'reportedAt',d.external_reported_at,'reason',d.external_reason,'note',d.external_note,'providerMode',d.provider_mode,'synthetic',d.channel='email' and d.provider_mode='mock','createdAt',d.created_at,'acceptedAt',d.provider_accepted_at,'deliveredAt',d.provider_delivered_at,'errorCode',d.last_error_code) order by d.created_at desc),'[]'::jsonb)
    into v_result from (select * from public.proposal_delivery_operations x where x.org_id=p_org_id and x.proposal_id=p_proposal_id order by x.created_at desc limit p_limit) d;
  return v_result;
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
    or v_v.frozen_snapshot#>>'{recipient,deliveryMode}'<>'email' or v_v.frozen_snapshot#>>'{recipient,emailConfirmed}'<>'true'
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
    'pdfSha256',encode(v_d.pdf_sha256,'hex'),'byteSize',v_d.byte_size,'recipient',v_d.recipient_email,'subject',v_d.email_subject,'body',v_d.email_body,'providerMode',v_d.provider_mode);
end $$;

create or replace function public.finish_proposal_email_delivery(p_operation_id uuid,p_claim_id uuid,p_outcome text,p_provider_message_id text default null,p_error_code text default null,p_retryable boolean default false)
returns text language plpgsql security definer set search_path = '' as $$
declare v_d public.proposal_delivery_operations%rowtype; v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype; v_org_active boolean:=false; v_member_active boolean:=false; v_can_deliver boolean:=false; v_now timestamptz:=clock_timestamp();
begin
  if coalesce(auth.role(),'')<>'service_role' or p_outcome not in ('accepted','failed','unknown') or p_retryable and p_outcome<>'failed'
    or p_provider_message_id is not null and p_provider_message_id !~ '^(mock|provider)-[a-zA-Z0-9_-]{8,120}$'
    or p_error_code is not null and p_error_code !~ '^[a-z0-9_]{1,80}$' then raise exception 'email delivery outcome is invalid' using errcode='42501'; end if;
  select * into v_d from public.proposal_delivery_operations d where d.id=p_operation_id and d.channel='email';
  if not found then return 'stale'; end if;
  perform 1 from public.organizations o where o.id=v_d.org_id and o.state='active' for key share; v_org_active:=found;
  perform 1 from public.memberships m where m.org_id=v_d.org_id and m.user_id=v_d.requested_by and m.status='active' for share;
  v_member_active:=found;
  select * into v_p from public.proposals p where p.org_id=v_d.org_id and p.id=v_d.proposal_id for update;
  select * into v_v from public.proposal_versions v where v.org_id=v_d.org_id and v.proposal_id=v_d.proposal_id and v.id=v_d.version_id for update;
  v_can_deliver:=exists(select 1 from public.memberships m where m.org_id=v_d.org_id and m.user_id=v_d.requested_by and m.status='active' and (m.role in ('owner','admin','manager') or (m.role='sales_rep' and v_p.owner_id=v_d.requested_by)));
  select * into v_d from public.proposal_delivery_operations d where d.id=p_operation_id and d.org_id=v_d.org_id and d.channel='email' for update;
  if not found or v_d.status<>'sending' or v_d.worker_claim_id is distinct from p_claim_id or p_outcome in ('accepted','unknown') and v_d.provider_call_started_at is null then return 'stale'; end if;
  if p_outcome='accepted' and (v_d.provider_mode not in ('mock','smtp') or p_provider_message_id is null) then raise exception 'only a configured delivery provider receipt may be accepted' using errcode='42501'; end if;
  if p_outcome='accepted' and (not v_org_active or not v_member_active or not v_can_deliver or v_p.status<>'approved' or v_p.archived_at is not null or v_p.current_version_id<>v_d.version_id or v_v.snapshot_hash is distinct from v_d.approved_content_hash) then
    update public.proposal_delivery_operations d set status='unknown',worker_claim_id=null,worker_claim_expires_at=null,retryable=false,last_error_code='authorization_changed_after_send',updated_at=v_now where d.id=v_d.id;
    insert into public.proposal_delivery_events(org_id,operation_id,event_kind,metadata) values(v_d.org_id,v_d.id,'outcome_unknown',jsonb_build_object('reason','authorization_changed_after_send'));
    return 'unknown';
  end if;
  if p_outcome='accepted' then
    update public.proposal_delivery_operations d set status='accepted',worker_claim_id=null,worker_claim_expires_at=null,provider_message_id=p_provider_message_id,provider_accepted_at=v_now,completed_at=v_now,retryable=false,last_error_code=null,updated_at=v_now where d.id=v_d.id;
    insert into public.proposal_delivery_events(org_id,operation_id,event_kind,provider_message_id,metadata) values(v_d.org_id,v_d.id,'provider_accepted',p_provider_message_id,jsonb_build_object('providerMode',v_d.provider_mode,'synthetic',v_d.provider_mode='mock'));
    insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id)
      values(v_d.org_id,null,'proposal.email_provider_accepted','proposal_delivery_operation',v_d.id,jsonb_build_object('provider_mode',v_d.provider_mode,'synthetic',v_d.provider_mode='mock'),v_d.proposal_id,v_d.version_id,v_d.id);
    perform set_config('proposal.lifecycle_transition','release',true);
    update public.proposals p set status='released',updated_at=v_now where p.org_id=v_d.org_id and p.id=v_d.proposal_id and p.status='approved' and p.current_version_id=v_d.version_id;
    if not found then raise exception 'proposal approval changed during provider acceptance' using errcode='40001'; end if;
    return 'accepted';
  elsif p_outcome='unknown' then
    update public.proposal_delivery_operations d set status='unknown',worker_claim_id=null,worker_claim_expires_at=null,retryable=false,last_error_code=coalesce(p_error_code,'provider_outcome_unknown'),updated_at=v_now where d.id=v_d.id;
    insert into public.proposal_delivery_events(org_id,operation_id,event_kind,metadata) values(v_d.org_id,v_d.id,'outcome_unknown',jsonb_build_object('errorCode',coalesce(p_error_code,'provider_outcome_unknown')));
    insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id) values(v_d.org_id,null,'proposal.email_delivery_outcome_unknown','proposal_delivery_operation',v_d.id,jsonb_build_object('error_code',coalesce(p_error_code,'provider_outcome_unknown')),v_d.proposal_id,v_d.version_id,v_d.id);
    return 'unknown';
  else
    update public.proposal_delivery_operations d set status='failed',worker_claim_id=null,worker_claim_expires_at=null,retryable=p_retryable,last_error_code=coalesce(p_error_code,'provider_rejected'),completed_at=v_now,updated_at=v_now where d.id=v_d.id;
    insert into public.proposal_delivery_events(org_id,operation_id,event_kind,metadata) values(v_d.org_id,v_d.id,'provider_failed',jsonb_build_object('errorCode',coalesce(p_error_code,'provider_rejected')));
    insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id) values(v_d.org_id,null,'proposal.email_delivery_failed','proposal_delivery_operation',v_d.id,jsonb_build_object('error_code',coalesce(p_error_code,'provider_rejected'),'retryable',p_retryable),v_d.proposal_id,v_d.version_id,v_d.id);
    return 'failed';
  end if;
end $$;

revoke all on function public.create_proposal_email_delivery_intent(uuid,uuid,uuid,uuid,uuid,text,bigint,uuid,text),public.claim_proposal_email_delivery(uuid,uuid),public.finish_proposal_email_delivery(uuid,uuid,text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.create_proposal_email_delivery_intent(uuid,uuid,uuid,uuid,uuid,text,bigint,uuid,text),public.claim_proposal_email_delivery(uuid,uuid),public.finish_proposal_email_delivery(uuid,uuid,text,text,text,boolean) to service_role;
revoke all on function public.get_proposal_delivery_preview(uuid,uuid,uuid,uuid),public.list_proposal_delivery_history(uuid,uuid,integer) from public,anon;
grant execute on function public.get_proposal_delivery_preview(uuid,uuid,uuid,uuid),public.list_proposal_delivery_history(uuid,uuid,integer) to authenticated;
