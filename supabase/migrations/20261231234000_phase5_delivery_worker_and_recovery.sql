-- Durable, fenced delivery workers and explicit recovery for uncertain provider calls.

create function public.claim_proposal_delivery_outbox(p_limit integer default 25)
returns table(outbox_id uuid,operation_id uuid,event_kind text,claim_id uuid)
language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz:=clock_timestamp(); v_outbox public.proposal_delivery_dispatch_outbox%rowtype; v_claim uuid;
begin
  if coalesce(auth.role(),'')<>'service_role' or p_limit not between 1 and 50 then raise exception 'delivery dispatcher unavailable' using errcode='42501'; end if;
  for v_outbox in
    select b.* from public.proposal_delivery_dispatch_outbox b
    join public.proposal_delivery_operations d on d.org_id=b.org_id and d.id=b.operation_id
    where (b.state='pending' and b.next_attempt_at<=v_now)
       or (b.state='dispatching' and b.claim_expires_at<=v_now)
    order by b.created_at,b.id for update of b skip locked limit p_limit
  loop
    v_claim:=extensions.gen_random_uuid();
    update public.proposal_delivery_dispatch_outbox b
      set state='dispatching',attempts=b.attempts+1,claim_id=v_claim,claim_expires_at=v_now+interval '90 seconds',updated_at=v_now
      where b.id=v_outbox.id;
    outbox_id:=v_outbox.id; operation_id:=v_outbox.operation_id; event_kind:=v_outbox.event_kind; claim_id:=v_claim; return next;
  end loop;
end $$;

create function public.finish_proposal_delivery_outbox(p_outbox_id uuid,p_claim_id uuid,p_sent boolean,p_error_code text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_outbox public.proposal_delivery_dispatch_outbox%rowtype; v_now timestamptz:=clock_timestamp();
begin
  if coalesce(auth.role(),'')<>'service_role' or p_error_code is not null and p_error_code !~ '^[a-z0-9_]{1,80}$' then raise exception 'delivery dispatcher unavailable' using errcode='42501'; end if;
  select * into v_outbox from public.proposal_delivery_dispatch_outbox b where b.id=p_outbox_id for update;
  if not found or v_outbox.state<>'dispatching' or v_outbox.claim_id is distinct from p_claim_id or v_outbox.claim_expires_at<=v_now then return false; end if;
  update public.proposal_delivery_dispatch_outbox b set state=case when p_sent then 'sent' else 'failed' end,
    claim_id=null,claim_expires_at=null,sent_at=case when p_sent then v_now else b.sent_at end,
    next_attempt_at=case when p_sent then b.next_attempt_at else v_now+make_interval(secs=>least(300,5*(2^least(b.attempts,6))::integer)) end,
    last_error_code=case when p_sent then null else coalesce(p_error_code,'dispatch_failed') end,updated_at=v_now where b.id=p_outbox_id;
  return true;
end $$;

create function public.claim_proposal_email_delivery(p_operation_id uuid,p_claim_id uuid)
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
    or v_d.provider_mode<>'mock' or v_d.retryable or v_d.artifact_id is null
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

create function public.mark_proposal_email_provider_started(p_operation_id uuid,p_claim_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_d public.proposal_delivery_operations%rowtype; v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype; v_org_active boolean:=false; v_member_active boolean:=false; v_now timestamptz:=clock_timestamp();
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'email delivery worker unavailable' using errcode='42501'; end if;
  select * into v_d from public.proposal_delivery_operations d where d.id=p_operation_id and d.channel='email';
  if not found then return false; end if;
  perform 1 from public.organizations o where o.id=v_d.org_id and o.state='active' for key share; v_org_active:=found;
  perform 1 from public.memberships m where m.org_id=v_d.org_id and m.user_id=v_d.requested_by and m.status='active' for share;
  v_member_active:=found;
  select * into v_p from public.proposals p where p.org_id=v_d.org_id and p.id=v_d.proposal_id for update;
  select * into v_v from public.proposal_versions v where v.org_id=v_d.org_id and v.proposal_id=v_d.proposal_id and v.id=v_d.version_id for update;
  select * into v_d from public.proposal_delivery_operations d where d.id=p_operation_id and d.org_id=v_d.org_id and d.channel='email' for update;
  if not found or not v_org_active or not v_member_active or v_d.status<>'sending' or v_d.worker_claim_id is distinct from p_claim_id or v_d.worker_claim_expires_at<=v_now then return false; end if;
  if v_d.provider_call_started_at is not null then return false; end if;
  if v_p.status<>'approved' or v_p.archived_at is not null or v_p.current_version_id<>v_d.version_id or v_v.snapshot_hash is distinct from v_d.approved_content_hash
    or not exists(select 1 from public.memberships m where m.org_id=v_d.org_id and m.user_id=v_d.requested_by and m.status='active' and (m.role in ('owner','admin','manager') or (m.role='sales_rep' and v_p.owner_id=v_d.requested_by))) then return false; end if;
  update public.proposal_delivery_operations d set provider_call_started_at=v_now,updated_at=v_now where d.id=v_d.id;
  insert into public.proposal_delivery_events(org_id,operation_id,event_kind,metadata) values(v_d.org_id,v_d.id,'provider_started',jsonb_build_object('providerMode',v_d.provider_mode,'attempt',v_d.attempt_count));
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id)
    values(v_d.org_id,null,'proposal.email_provider_started','proposal_delivery_operation',v_d.id,jsonb_build_object('provider_mode',v_d.provider_mode,'attempt',v_d.attempt_count),v_d.proposal_id,v_d.version_id,v_d.id);
  return true;
end $$;

create function public.finish_proposal_email_delivery(p_operation_id uuid,p_claim_id uuid,p_outcome text,p_provider_message_id text default null,p_error_code text default null,p_retryable boolean default false)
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
  if p_outcome='accepted' and (v_d.provider_mode<>'mock' or p_provider_message_id is null) then raise exception 'only a configured delivery provider receipt may be accepted' using errcode='42501'; end if;
  if p_outcome='accepted' and (not v_org_active or not v_member_active or not v_can_deliver or v_p.status<>'approved' or v_p.archived_at is not null or v_p.current_version_id<>v_d.version_id or v_v.snapshot_hash is distinct from v_d.approved_content_hash) then
    update public.proposal_delivery_operations d set status='unknown',worker_claim_id=null,worker_claim_expires_at=null,retryable=false,last_error_code='authorization_changed_after_send',updated_at=v_now where d.id=v_d.id;
    insert into public.proposal_delivery_events(org_id,operation_id,event_kind,metadata) values(v_d.org_id,v_d.id,'outcome_unknown',jsonb_build_object('reason','authorization_changed_after_send'));
    return 'unknown';
  end if;
  if p_outcome='accepted' then
    update public.proposal_delivery_operations d set status='accepted',worker_claim_id=null,worker_claim_expires_at=null,provider_message_id=p_provider_message_id,provider_accepted_at=v_now,completed_at=v_now,retryable=false,last_error_code=null,updated_at=v_now where d.id=v_d.id;
    insert into public.proposal_delivery_events(org_id,operation_id,event_kind,provider_message_id,metadata) values(v_d.org_id,v_d.id,'provider_accepted',p_provider_message_id,jsonb_build_object('providerMode','mock','synthetic',true));
    insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id)
      values(v_d.org_id,null,'proposal.email_provider_accepted','proposal_delivery_operation',v_d.id,jsonb_build_object('provider_mode','mock','synthetic',true),v_d.proposal_id,v_d.version_id,v_d.id);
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

create function public.reconcile_proposal_delivery_operations(p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_now timestamptz:=clock_timestamp(); v_d public.proposal_delivery_operations%rowtype; v_requeued integer:=0; v_unknown integer:=0; v_outbox integer:=0;
begin
  if coalesce(auth.role(),'')<>'service_role' or p_limit not between 1 and 100 then raise exception 'delivery reconciliation unavailable' using errcode='42501'; end if;
  for v_d in select d.* from public.proposal_delivery_operations d where d.channel='email' and d.status='sending' and d.worker_claim_expires_at<=v_now order by d.updated_at for update skip locked limit p_limit loop
    if v_d.provider_call_started_at is not null then
      update public.proposal_delivery_operations d set status='unknown',worker_claim_id=null,worker_claim_expires_at=null,retryable=false,last_error_code='provider_outcome_unknown',updated_at=v_now where d.id=v_d.id;
      insert into public.proposal_delivery_events(org_id,operation_id,event_kind,metadata) values(v_d.org_id,v_d.id,'outcome_unknown',jsonb_build_object('reason','worker_claim_expired_after_provider_start'));
      insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id) values(v_d.org_id,null,'proposal.email_delivery_outcome_unknown','proposal_delivery_operation',v_d.id,jsonb_build_object('error_code','provider_outcome_unknown'),v_d.proposal_id,v_d.version_id,v_d.id);
      v_unknown:=v_unknown+1;
    else
      update public.proposal_delivery_operations d set status='queued',worker_claim_id=null,worker_claim_expires_at=null,updated_at=v_now where d.id=v_d.id;
      update public.proposal_delivery_dispatch_outbox b set state='pending',next_attempt_at=v_now,claim_id=null,claim_expires_at=null,updated_at=v_now where b.org_id=v_d.org_id and b.operation_id=v_d.id;
      v_requeued:=v_requeued+1;
    end if;
  end loop;
  update public.proposal_delivery_dispatch_outbox b set state='pending',next_attempt_at=v_now,claim_id=null,claim_expires_at=null,last_error_code=null,updated_at=v_now
    from public.proposal_delivery_operations d where b.org_id=d.org_id and b.operation_id=d.id and d.status='queued' and b.state='failed' and b.attempts<10 and b.next_attempt_at<=v_now;
  get diagnostics v_outbox=row_count;
  return jsonb_build_object('workerRequeued',v_requeued,'unknown',v_unknown,'dispatchRequeued',v_outbox);
end $$;

create function public.resolve_proposal_email_unknown(p_org_id uuid,p_proposal_id uuid,p_operation_id uuid,p_resolution text,p_provider_message_id text,p_reason text,p_confirmed boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_m public.memberships%rowtype;v_d public.proposal_delivery_operations%rowtype;v_p public.proposals%rowtype;v_now timestamptz:=clock_timestamp();
begin
  if v_actor is null or p_resolution not in ('accepted','no_effect') or p_confirmed is distinct from true or char_length(btrim(coalesce(p_reason,''))) not between 20 and 500
    or coalesce(p_reason,'') ~ '[[:cntrl:]]' or p_resolution='accepted' and coalesce(p_provider_message_id,'') !~ '^provider-[a-zA-Z0-9_-]{8,120}$' then raise exception 'delivery resolution requires explicit evidence' using errcode='22023'; end if;
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  select * into v_m from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
  if not found or v_m.role not in ('owner','admin','manager') then raise exception 'delivery resolution denied' using errcode='42501'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
  perform 1 from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=v_p.current_version_id for update;
  select * into v_d from public.proposal_delivery_operations d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.id=p_operation_id and d.channel='email' for update;
  if not found or v_d.status<>'unknown' or v_p.status<>'approved' or v_p.archived_at is not null or v_p.current_version_id<>v_d.version_id then raise exception 'unknown delivery operation is no longer resolvable' using errcode='40001'; end if;
  if p_resolution='accepted' then
    update public.proposal_delivery_operations d set status='accepted',provider_message_id=p_provider_message_id,provider_accepted_at=v_now,completed_at=v_now,retryable=false,last_error_code=null,updated_at=v_now where d.id=v_d.id;
    insert into public.proposal_delivery_events(org_id,operation_id,actor_id,event_kind,provider_message_id,metadata) values(p_org_id,v_d.id,v_actor,'resolved_accepted',p_provider_message_id,jsonb_build_object('reason',btrim(p_reason),'humanConfirmed',true));
    perform set_config('proposal.lifecycle_transition','release',true);
    update public.proposals set status='released',updated_at=v_now where org_id=p_org_id and id=p_proposal_id and status='approved' and current_version_id=v_d.version_id;
    if not found then raise exception 'approval changed during resolution' using errcode='40001'; end if;
  else
    update public.proposal_delivery_operations d set status='failed',retryable=true,provider_message_id=null,provider_accepted_at=null,last_error_code='resolved_no_effect',completed_at=v_now,updated_at=v_now where d.id=v_d.id;
    insert into public.proposal_delivery_events(org_id,operation_id,actor_id,event_kind,metadata) values(p_org_id,v_d.id,v_actor,'resolved_no_effect',jsonb_build_object('reason',btrim(p_reason),'humanConfirmed',true));
  end if;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id)
    values(p_org_id,v_actor,case when p_resolution='accepted' then 'proposal.email_unknown_resolved_accepted' else 'proposal.email_unknown_resolved_no_effect' end,'proposal_delivery_operation',v_d.id,jsonb_build_object('reason',btrim(p_reason),'provider_message_id',case when p_resolution='accepted' then p_provider_message_id else null end),p_proposal_id,v_d.version_id,v_d.id);
  return jsonb_build_object('operationId',v_d.id,'status',case when p_resolution='accepted' then 'accepted' else 'failed' end,'proposalStatus',case when p_resolution='accepted' then 'released' else 'approved' end,'retryable',p_resolution='no_effect');
end $$;

create function public.retry_proposal_email_delivery(p_org_id uuid,p_proposal_id uuid,p_operation_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_m public.memberships%rowtype;v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_d public.proposal_delivery_operations%rowtype;v_now timestamptz:=clock_timestamp();
begin
  if v_actor is null then raise exception 'delivery retry denied' using errcode='42501'; end if;
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  select * into v_m from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
  if not found then raise exception 'delivery retry denied' using errcode='42501'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=v_p.current_version_id for update;
  select * into v_d from public.proposal_delivery_operations d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.id=p_operation_id and d.channel='email' for update;
  if not found or v_p.status<>'approved' or v_p.archived_at is not null or v_p.current_version_id<>v_d.version_id
    or not (v_m.role in ('owner','admin','manager') or (v_m.role='sales_rep' and v_p.owner_id=v_actor))
    or v_d.status<>'failed' or v_d.retryable is distinct from true or (v_d.provider_call_started_at is not null and v_d.last_error_code<>'resolved_no_effect')
    or v_v.snapshot_hash is distinct from v_d.approved_content_hash or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot) then raise exception 'email retry is not safe or current' using errcode='40001'; end if;
  update public.proposal_delivery_operations d set status='queued',retryable=false,provider_call_started_at=null,provider_message_id=null,provider_accepted_at=null,last_error_code=null,completed_at=null,updated_at=v_now where d.id=v_d.id;
  insert into public.proposal_delivery_dispatch_outbox(org_id,operation_id,event_kind,state,attempts,next_attempt_at,claim_id,claim_expires_at,sent_at,last_error_code,updated_at)
    values(p_org_id,v_d.id,'proposal/delivery.email.requested','pending',0,v_now,null,null,null,null,v_now)
    on conflict(org_id,operation_id) do update set state='pending',attempts=0,next_attempt_at=v_now,claim_id=null,claim_expires_at=null,sent_at=null,last_error_code=null,updated_at=v_now;
  insert into public.proposal_delivery_events(org_id,operation_id,actor_id,event_kind,metadata) values(p_org_id,v_d.id,v_actor,'retry_requested',jsonb_build_object('safeBeforeProviderCall',true));
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id)
    values(p_org_id,v_actor,'proposal.email_safe_retry_requested','proposal_delivery_operation',v_d.id,jsonb_build_object('safe_before_provider_call',true),p_proposal_id,v_d.version_id,v_d.id);
  return jsonb_build_object('operationId',v_d.id,'status','queued','retryable',false);
end $$;

revoke all on function public.claim_proposal_delivery_outbox(integer),public.finish_proposal_delivery_outbox(uuid,uuid,boolean,text),public.claim_proposal_email_delivery(uuid,uuid),public.mark_proposal_email_provider_started(uuid,uuid),public.finish_proposal_email_delivery(uuid,uuid,text,text,text,boolean),public.reconcile_proposal_delivery_operations(integer) from public,anon,authenticated;
grant execute on function public.claim_proposal_delivery_outbox(integer),public.finish_proposal_delivery_outbox(uuid,uuid,boolean,text),public.claim_proposal_email_delivery(uuid,uuid),public.mark_proposal_email_provider_started(uuid,uuid),public.finish_proposal_email_delivery(uuid,uuid,text,text,text,boolean),public.reconcile_proposal_delivery_operations(integer) to service_role;
revoke all on function public.resolve_proposal_email_unknown(uuid,uuid,uuid,text,text,text,boolean) from public,anon;
grant execute on function public.resolve_proposal_email_unknown(uuid,uuid,uuid,text,text,text,boolean) to authenticated;
revoke all on function public.retry_proposal_email_delivery(uuid,uuid,uuid) from public,anon;
grant execute on function public.retry_proposal_email_delivery(uuid,uuid,uuid) to authenticated;
