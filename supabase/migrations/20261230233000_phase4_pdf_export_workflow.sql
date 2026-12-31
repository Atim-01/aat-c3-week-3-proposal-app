-- Guarded PDF export, storage settlement, download authorization, and history.

create function public.create_proposal_pdf_export(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_request_key uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_existing public.generation_operations%rowtype;v_detail public.proposal_pdf_export_details%rowtype;v_fingerprint text;v_hash text;v_operation uuid;v_renderer constant text:='pdfkit-0.21.0+template-1';v_template constant text:='proposal-template-v1';
begin
  if v_actor is null then raise exception 'PDF export unavailable' using errcode='42501'; end if;
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
  if not found then raise exception 'PDF export unavailable' using errcode='42501'; end if;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
  if not found or not private.can_export_approved_version(p_org_id,p_proposal_id,p_version_id,v_actor) then raise exception 'Only an approved current version can be exported by this account.' using errcode='42501'; end if;
  v_hash:=encode(v_v.snapshot_hash,'hex');
  v_fingerprint:=encode(private.proposal_snapshot_hash(jsonb_build_object('orgId',p_org_id,'proposalId',p_proposal_id,'versionId',p_version_id,'approvedContentHash',v_hash,'rendererVersion',v_renderer,'templateVersion',v_template)),'hex');
  select * into v_existing from public.generation_operations g where g.org_id=p_org_id and g.requested_by=v_actor and g.kind='export_pdf' and g.request_key=p_request_key;
  if found then
    if v_existing.request_fingerprint<>v_fingerprint or v_existing.version_id<>p_version_id or v_existing.context_fingerprint<>v_hash then raise exception 'PDF export idempotency key was reused with different input.' using errcode='23505'; end if;
    select * into v_detail from public.proposal_pdf_export_details d where d.org_id=p_org_id and d.operation_id=v_existing.id;
    return jsonb_build_object('operationId',v_existing.id,'status',coalesce(v_detail.state,v_existing.status),'artifactId',v_detail.artifact_id,'approvedContentHash',v_hash,'reused',true);
  end if;
  select * into v_detail from public.proposal_pdf_export_details d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id and d.approved_content_hash=v_v.snapshot_hash and d.renderer_version=v_renderer and d.template_version=v_template;
  if found then return jsonb_build_object('operationId',v_detail.operation_id,'status',v_detail.state,'artifactId',v_detail.artifact_id,'approvedContentHash',v_hash,'reused',true); end if;
  insert into public.generation_operations(org_id,proposal_id,version_id,kind,section_key,requested_by,request_key,request_fingerprint,context_fingerprint,base_revision,owner_epoch,provider_mode,status)
    values(p_org_id,p_proposal_id,p_version_id,'export_pdf',null,v_actor,p_request_key,v_fingerprint,v_hash,v_v.revision,v_p.owner_epoch,'system','queued') returning id into v_operation;
  insert into public.proposal_pdf_export_details(org_id,proposal_id,version_id,operation_id,requested_by,approved_content_hash,renderer_version,template_version,state)
    values(p_org_id,p_proposal_id,p_version_id,v_operation,v_actor,v_v.snapshot_hash,v_renderer,v_template,'queued');
  insert into public.generation_dispatch_outbox(org_id,operation_id,event_kind) values(p_org_id,v_operation,'proposal/pdf-export.requested');
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id)
    values(p_org_id,v_actor,'proposal.pdf_export_requested','pdf_export_operation',v_operation,jsonb_build_object('version_no',v_v.version_no,'approved_content_hash',v_hash,'renderer_version',v_renderer,'template_version',v_template,'request_key',p_request_key),p_proposal_id,p_version_id,v_operation);
  return jsonb_build_object('operationId',v_operation,'status','queued','artifactId',null,'approvedContentHash',v_hash,'reused',false);
end $$;

create function public.get_proposal_pdf_export(p_org_id uuid,p_proposal_id uuid,p_version_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_d public.proposal_pdf_export_details%rowtype;v_a public.proposal_pdf_artifacts%rowtype;
begin
  if v_actor is null or not private.can_read_proposal(p_org_id,p_proposal_id) then raise exception 'PDF export unavailable' using errcode='42501'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id;
  select * into v_d from public.proposal_pdf_export_details d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id order by d.created_at desc limit 1;
  if not found then return jsonb_build_object('status','not_requested','current',v_p.current_version_id=p_version_id,'businessStatus',v_p.status); end if;
  if v_d.artifact_id is not null then select * into v_a from public.proposal_pdf_artifacts a where a.org_id=p_org_id and a.id=v_d.artifact_id; end if;
  return jsonb_build_object('operationId',v_d.operation_id,'status',v_d.state,'retryable',v_d.retryable,'errorCode',v_d.last_error_code,'artifact',case when v_a.id is null then null else jsonb_build_object('id',v_a.id,'status',v_a.state,'byteSize',v_a.byte_size,'rendererVersion',v_a.renderer_version,'createdAt',v_a.created_at) end,'current',v_p.current_version_id=p_version_id and v_p.status='approved' and v_p.archived_at is null,'businessStatus',v_p.status);
end $$;

create function public.load_approved_pdf_export_context(p_operation_id uuid,p_claim_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_hint public.generation_operations%rowtype;v_o public.generation_operations%rowtype;v_e public.proposal_pdf_export_details%rowtype;v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_decision public.approval_decisions%rowtype;v_reviewer public.profiles%rowtype;
begin
  if coalesce(auth.role(),'')<>'service_role' then raise exception 'PDF worker access denied' using errcode='42501'; end if;
  select * into v_hint from public.generation_operations g where g.id=p_operation_id and g.kind='export_pdf';
  if not found then raise exception 'PDF export operation unavailable' using errcode='P0002'; end if;
  perform 1 from public.organizations o where o.id=v_hint.org_id and o.state='active' for key share;
  perform 1 from public.memberships m where m.org_id=v_hint.org_id and m.user_id=v_hint.requested_by and m.status='active' for share;
  select * into v_p from public.proposals p where p.org_id=v_hint.org_id and p.id=v_hint.proposal_id for update;
  select * into v_v from public.proposal_versions v where v.org_id=v_hint.org_id and v.proposal_id=v_hint.proposal_id and v.id=v_hint.version_id for update;
  select * into v_o from public.generation_operations g where g.id=p_operation_id for update;
  select * into v_e from public.proposal_pdf_export_details e where e.org_id=v_hint.org_id and e.operation_id=p_operation_id for update;
  if v_o.status<>'running' or v_o.worker_claim_id<>p_claim_id or v_o.worker_claim_expires_at<=clock_timestamp() or v_e.operation_id is null then raise exception 'PDF worker claim unavailable' using errcode='42501'; end if;
  if v_p.id is null or v_v.id is null or v_p.current_version_id<>v_v.id or v_v.revision<>v_o.base_revision or v_e.approved_content_hash<>v_v.snapshot_hash or not private.can_export_approved_version(v_o.org_id,v_o.proposal_id,v_o.version_id,v_o.requested_by) then
    update public.generation_operations set status='stale',retryable=false,last_error_code='approved_export_authorization_changed',completed_at=clock_timestamp(),updated_at=clock_timestamp() where id=v_o.id;
    update public.proposal_pdf_export_details set state='stale',retryable=false,last_error_code='approved_export_authorization_changed',completed_at=clock_timestamp(),updated_at=clock_timestamp() where org_id=v_o.org_id and operation_id=v_o.id;
    insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id) values(v_o.org_id,null,'proposal.pdf_export_stale','pdf_export_operation',v_o.id,jsonb_build_object('reason','authorization_or_version_changed'),v_o.proposal_id,v_o.version_id,v_o.id);
    return jsonb_build_object('stale',true,'reason','authorization_or_version_changed');
  end if;
  select * into v_decision from public.approval_decisions d where d.org_id=v_o.org_id and d.proposal_id=v_o.proposal_id and d.version_id=v_o.version_id and d.decision='approved' and d.content_hash=v_v.snapshot_hash;
  if not found or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot) then raise exception 'approved snapshot hash is invalid' using errcode='40001'; end if;
  select * into v_reviewer from public.profiles pr where pr.id=v_decision.actor_id;
  return jsonb_build_object('snapshot',v_v.frozen_snapshot,'approvedContentHash',encode(v_v.snapshot_hash,'hex'),'approvedAt',v_decision.created_at,'approvedBy',coalesce(nullif(v_reviewer.full_name,''),'Authorized reviewer'),'rendererVersion',v_e.renderer_version,'templateVersion',v_e.template_version,'operationId',v_o.id);
end $$;

create function public.reserve_proposal_pdf_artifact(p_operation_id uuid,p_claim_id uuid,p_pdf_sha256_hex text,p_byte_size bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_hint public.generation_operations%rowtype;v_o public.generation_operations%rowtype;v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_e public.proposal_pdf_export_details%rowtype;v_d public.approval_decisions%rowtype;v_a public.proposal_pdf_artifacts%rowtype;v_path text;
begin
  if coalesce(auth.role(),'')<>'service_role' or p_pdf_sha256_hex !~ '^[0-9a-f]{64}$' or p_byte_size not between 1 and 20971520 then raise exception 'PDF artifact reservation denied or invalid' using errcode='42501'; end if;
  select * into v_hint from public.generation_operations g where g.id=p_operation_id and g.kind='export_pdf'; if not found then raise exception 'PDF export operation unavailable' using errcode='P0002'; end if;
  perform 1 from public.organizations o where o.id=v_hint.org_id and o.state='active' for key share;
  perform 1 from public.memberships m where m.org_id=v_hint.org_id and m.user_id=v_hint.requested_by and m.status='active' for share;
  select * into v_p from public.proposals p where p.org_id=v_hint.org_id and p.id=v_hint.proposal_id for update;
  select * into v_v from public.proposal_versions v where v.org_id=v_hint.org_id and v.proposal_id=v_hint.proposal_id and v.id=v_hint.version_id for update;
  select * into v_o from public.generation_operations g where g.id=p_operation_id for update;
  select * into v_e from public.proposal_pdf_export_details e where e.org_id=v_hint.org_id and e.operation_id=p_operation_id for update;
  if v_o.status<>'running' or v_o.worker_claim_id<>p_claim_id or v_o.worker_claim_expires_at<=clock_timestamp() or v_e.state<>'running'
     or v_p.id is null or v_v.id is null or v_p.current_version_id<>v_v.id or v_v.revision<>v_o.base_revision
     or v_e.approved_content_hash<>v_v.snapshot_hash or not private.can_export_approved_version(v_o.org_id,v_o.proposal_id,v_o.version_id,v_o.requested_by) then raise exception 'approved export changed before storage' using errcode='40001'; end if;
  select * into v_d from public.approval_decisions d where d.org_id=v_o.org_id and d.proposal_id=v_o.proposal_id and d.version_id=v_o.version_id and d.decision='approved' and d.content_hash=v_v.snapshot_hash;
  if not found or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot) then raise exception 'approved snapshot hash is invalid' using errcode='40001'; end if;
  v_path:=v_o.org_id::text||'/'||v_o.proposal_id::text||'/'||v_o.version_id::text||'/'||encode(v_v.snapshot_hash,'hex')||'/'||v_e.renderer_version||'.pdf';
  select * into v_a from public.proposal_pdf_artifacts a where a.org_id=v_o.org_id and a.proposal_id=v_o.proposal_id and a.version_id=v_o.version_id and a.approved_content_hash=v_v.snapshot_hash and a.renderer_version=v_e.renderer_version and a.template_version=v_e.template_version for update;
  if found then
    if v_a.pdf_sha256<>decode(p_pdf_sha256_hex,'hex') or v_a.byte_size<>p_byte_size or v_a.storage_path<>v_path or v_a.state in ('stale','failed') then raise exception 'existing PDF reservation does not match the verified rendering' using errcode='23505'; end if;
  else
    insert into public.proposal_pdf_artifacts(org_id,proposal_id,version_id,export_operation_id,approval_decision_id,approved_content_hash,renderer_version,template_version,storage_path,pdf_sha256,byte_size,state)
      values(v_o.org_id,v_o.proposal_id,v_o.version_id,v_o.id,v_d.id,v_v.snapshot_hash,v_e.renderer_version,v_e.template_version,v_path,decode(p_pdf_sha256_hex,'hex'),p_byte_size,'reserved') returning * into v_a;
  end if;
  update public.proposal_pdf_export_details set artifact_id=v_a.id,state='running',updated_at=clock_timestamp() where org_id=v_o.org_id and operation_id=v_o.id;
  return jsonb_build_object('artifactId',v_a.id,'storagePath',v_a.storage_path,'state',v_a.state,'pdfSha256',encode(v_a.pdf_sha256,'hex'),'byteSize',v_a.byte_size,'reused',v_a.created_at<clock_timestamp()-interval '1 second');
end $$;

create function public.finish_proposal_pdf_export(p_operation_id uuid,p_claim_id uuid,p_outcome text,p_error_code text default null,p_retryable boolean default false)
returns text language plpgsql security definer set search_path = '' as $$
declare v_hint public.generation_operations%rowtype;v_o public.generation_operations%rowtype;v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_e public.proposal_pdf_export_details%rowtype;v_a public.proposal_pdf_artifacts%rowtype;v_at timestamptz:=clock_timestamp();v_state text;
begin
  if coalesce(auth.role(),'')<>'service_role' or p_outcome not in ('ready','failed','unknown') or (p_error_code is not null and p_error_code !~ '^[a-z0-9_]{1,80}$') then raise exception 'PDF export settlement denied or invalid' using errcode='42501'; end if;
  select * into v_hint from public.generation_operations g where g.id=p_operation_id and g.kind='export_pdf'; if not found then raise exception 'PDF export operation unavailable' using errcode='P0002'; end if;
  perform 1 from public.organizations o where o.id=v_hint.org_id and o.state='active' for key share;
  perform 1 from public.memberships m where m.org_id=v_hint.org_id and m.user_id=v_hint.requested_by and m.status='active' for share;
  select * into v_p from public.proposals p where p.org_id=v_hint.org_id and p.id=v_hint.proposal_id for update;
  select * into v_v from public.proposal_versions v where v.org_id=v_hint.org_id and v.proposal_id=v_hint.proposal_id and v.id=v_hint.version_id for update;
  select * into v_o from public.generation_operations g where g.id=p_operation_id for update;
  select * into v_e from public.proposal_pdf_export_details e where e.org_id=v_hint.org_id and e.operation_id=p_operation_id for update;
  if v_o.status<>'running' or v_o.worker_claim_id<>p_claim_id or v_e.operation_id is null then return coalesce(v_e.state,v_o.status); end if;
  if v_e.artifact_id is not null then select * into v_a from public.proposal_pdf_artifacts a where a.org_id=v_o.org_id and a.id=v_e.artifact_id for update; end if;
  if p_outcome='ready' then
    if v_a.id is null or v_a.state<>'reserved' or not exists(select 1 from storage.objects o where o.bucket_id='proposal-artifacts' and o.name=v_a.storage_path) then p_outcome:='unknown';p_error_code:='artifact_object_not_verified';p_retryable:=true; end if;
  end if;
  if v_p.id is null or v_v.id is null or v_p.current_version_id<>v_v.id or v_v.revision<>v_o.base_revision or v_e.approved_content_hash<>v_v.snapshot_hash or not private.can_export_approved_version(v_o.org_id,v_o.proposal_id,v_o.version_id,v_o.requested_by) or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot) then
    if v_a.id is not null and v_a.state='reserved' then update public.proposal_pdf_artifacts set state='stale' where org_id=v_o.org_id and id=v_a.id; end if;
    update public.proposal_pdf_export_details set state='stale',retryable=false,last_error_code='approved_export_authorization_changed',completed_at=v_at,updated_at=v_at where org_id=v_o.org_id and operation_id=v_o.id;
    update public.generation_operations set status='stale',retryable=false,last_error_code='approved_export_authorization_changed',completed_at=v_at,updated_at=v_at where id=v_o.id;
    insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id) values(v_o.org_id,null,'proposal.pdf_export_stale','pdf_export_operation',v_o.id,jsonb_build_object('reason','authorization_or_version_changed'),v_o.proposal_id,v_o.version_id,v_o.id);
    return 'stale';
  end if;
  if p_outcome='ready' then
    update public.proposal_pdf_artifacts set state='ready',ready_at=v_at where org_id=v_o.org_id and id=v_a.id and state='reserved';
    update public.proposal_pdf_export_details set state='ready',retryable=false,last_error_code=null,completed_at=v_at,updated_at=v_at where org_id=v_o.org_id and operation_id=v_o.id;
    update public.generation_operations set status='succeeded',retryable=false,last_error_code=null,completed_at=v_at,updated_at=v_at where id=v_o.id;
    insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id) values(v_o.org_id,null,'proposal.pdf_export_ready','pdf_artifact',v_a.id,jsonb_build_object('approved_content_hash',encode(v_a.approved_content_hash,'hex'),'pdf_sha256',encode(v_a.pdf_sha256,'hex'),'byte_size',v_a.byte_size,'renderer_version',v_a.renderer_version),v_o.proposal_id,v_o.version_id,v_o.id);
    return 'ready';
  end if;
  v_state:=p_outcome;
  update public.proposal_pdf_export_details set state=v_state,retryable=p_retryable,last_error_code=coalesce(p_error_code,'pdf_export_failed'),completed_at=case when v_state='failed' then v_at else null end,updated_at=v_at where org_id=v_o.org_id and operation_id=v_o.id;
  update public.generation_operations set status=v_state,retryable=p_retryable,last_error_code=coalesce(p_error_code,'pdf_export_failed'),completed_at=case when v_state='failed' then v_at else null end,updated_at=v_at where id=v_o.id;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id) values(v_o.org_id,null,case when v_state='unknown' then 'proposal.pdf_export_unknown' else 'proposal.pdf_export_failed' end,'pdf_export_operation',v_o.id,jsonb_build_object('error_code',coalesce(p_error_code,'pdf_export_failed'),'retryable',p_retryable),v_o.proposal_id,v_o.version_id,v_o.id);
  return v_state;
end $$;

create function public.retry_proposal_pdf_export(p_org_id uuid,p_proposal_id uuid,p_operation_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_hint public.generation_operations%rowtype;v_o public.generation_operations%rowtype;v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_e public.proposal_pdf_export_details%rowtype;v_a public.proposal_pdf_artifacts%rowtype;
begin
  if v_actor is null then raise exception 'PDF retry unavailable' using errcode='42501'; end if;
  select * into v_hint from public.generation_operations g where g.org_id=p_org_id and g.proposal_id=p_proposal_id and g.id=p_operation_id and g.kind='export_pdf'; if not found then raise exception 'PDF retry unavailable' using errcode='42501'; end if;
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=v_hint.proposal_id for update;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=v_hint.proposal_id and v.id=v_hint.version_id for update;
  select * into v_o from public.generation_operations g where g.org_id=p_org_id and g.id=p_operation_id for update;
  select * into v_e from public.proposal_pdf_export_details e where e.org_id=p_org_id and e.operation_id=p_operation_id for update;
  if not private.can_export_approved_version(p_org_id,v_hint.proposal_id,v_hint.version_id,v_actor) or v_e.state not in ('failed','unknown') or not v_e.retryable or v_o.status not in ('failed','unknown') then raise exception 'This export is not eligible for retry.' using errcode='42501'; end if;
  if v_e.artifact_id is not null then
    select * into v_a from public.proposal_pdf_artifacts a where a.org_id=p_org_id and a.id=v_e.artifact_id for update;
    if v_a.state not in ('reserved') then raise exception 'The existing artifact cannot be safely reused.' using errcode='40001'; end if;
  end if;
  update public.generation_operations set status='queued',retryable=false,last_error_code=null,worker_claim_id=null,worker_claim_expires_at=null,completed_at=null,updated_at=clock_timestamp() where id=p_operation_id;
  update public.proposal_pdf_export_details set state='queued',retryable=false,last_error_code=null,completed_at=null,updated_at=clock_timestamp() where org_id=p_org_id and operation_id=p_operation_id;
  update public.generation_dispatch_outbox set state='pending',attempts=0,next_attempt_at=clock_timestamp(),claim_id=null,claim_expires_at=null,sent_at=null,last_error_code=null,updated_at=clock_timestamp() where operation_id=p_operation_id and event_kind='proposal/pdf-export.requested';
  if not found then insert into public.generation_dispatch_outbox(org_id,operation_id,event_kind) values(p_org_id,p_operation_id,'proposal/pdf-export.requested'); end if;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id) values(p_org_id,v_actor,'proposal.pdf_export_retry_requested','pdf_export_operation',p_operation_id,jsonb_build_object('previous_state',v_e.state,'artifact_id',v_e.artifact_id),v_hint.proposal_id,v_hint.version_id,p_operation_id);
  return jsonb_build_object('operationId',p_operation_id,'status','queued','artifactId',v_e.artifact_id);
end $$;

create function public.authorize_proposal_pdf_download(p_org_id uuid,p_artifact_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_a public.proposal_pdf_artifacts%rowtype;v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_d public.approval_decisions%rowtype;
begin
  if v_actor is null or not private.is_active_member(p_org_id) then raise exception 'PDF unavailable' using errcode='42501'; end if;
  select * into v_a from public.proposal_pdf_artifacts a where a.org_id=p_org_id and a.id=p_artifact_id;
  if not found then raise exception 'PDF unavailable' using errcode='P0002'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=v_a.proposal_id;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=v_a.proposal_id and v.id=v_a.version_id;
  select * into v_d from public.approval_decisions d where d.org_id=p_org_id and d.proposal_id=v_a.proposal_id and d.version_id=v_a.version_id and d.decision='approved';
  if v_a.state<>'ready' or v_p.current_version_id<>v_a.version_id or not private.can_export_approved_version(p_org_id,v_a.proposal_id,v_a.version_id,v_actor)
    or v_v.snapshot_hash<>v_a.approved_content_hash or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot)
    or v_d.id is null or v_d.content_hash<>v_a.approved_content_hash then raise exception 'PDF unavailable' using errcode='42501'; end if;
  return jsonb_build_object('artifactId',v_a.id,'proposalId',v_a.proposal_id,'versionId',v_a.version_id,'storagePath',v_a.storage_path,'pdfSha256',encode(v_a.pdf_sha256,'hex'),'byteSize',v_a.byte_size,'title',v_p.title,'versionNo',v_v.version_no);
end $$;

create function public.record_proposal_pdf_download(p_org_id uuid,p_artifact_id uuid,p_pdf_sha256_hex text,p_byte_size bigint)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_a public.proposal_pdf_artifacts%rowtype;
begin
  if v_actor is null or not private.is_active_member(p_org_id) or p_pdf_sha256_hex !~ '^[0-9a-f]{64}$' then raise exception 'PDF unavailable' using errcode='42501'; end if;
  select * into v_a from public.proposal_pdf_artifacts a where a.org_id=p_org_id and a.id=p_artifact_id;
  if not found or v_a.state<>'ready' or encode(v_a.pdf_sha256,'hex')<>p_pdf_sha256_hex or v_a.byte_size<>p_byte_size or not private.can_export_approved_version(p_org_id,v_a.proposal_id,v_a.version_id,v_actor) then raise exception 'PDF access changed before download' using errcode='42501'; end if;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id) values(p_org_id,v_actor,'proposal.pdf_download_served','pdf_artifact',v_a.id,jsonb_build_object('pdf_sha256',p_pdf_sha256_hex,'byte_size',p_byte_size),v_a.proposal_id,v_a.version_id);
  return true;
end $$;

create function public.list_proposal_version_history(p_org_id uuid,p_proposal_id uuid,p_limit integer default 100)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_result jsonb;
begin
  if v_actor is null or p_limit not between 1 and 100 or not private.can_read_proposal(p_org_id,p_proposal_id) then raise exception 'proposal history unavailable' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'versionId',v.id,'versionNo',v.version_no,'revision',v.revision,'current',p.current_version_id=v.id,
    'status',case when v.submitted_at is null then case when p.current_version_id=v.id then 'draft' else 'historical' end else coalesce(d.decision,p.status::text) end,
    'submittedAt',v.submitted_at,'snapshotHash',case when v.snapshot_hash is null then null else encode(v.snapshot_hash,'hex') end,
    'reviewer',case when assignment.reviewer_id is null then null else coalesce(nullif(pr.full_name,''),'Workspace reviewer') end,
    'decision',case when d.id is null then null else jsonb_build_object('value',d.decision,'reason',d.reason,'approvalNote',d.approval_note,'createdAt',d.created_at,'reviewerId',d.actor_id) end,
    'artifact',case when a.id is null then null else jsonb_build_object('id',a.id,'status',a.state,'byteSize',a.byte_size,'pdfSha256',encode(a.pdf_sha256,'hex'),'rendererVersion',a.renderer_version,'createdAt',a.created_at) end
  ) order by v.version_no desc),'[]'::jsonb) into v_result
  from public.proposals p join public.proposal_versions v on v.org_id=p.org_id and v.proposal_id=p.id
  left join public.approval_decisions d on d.org_id=v.org_id and d.proposal_id=v.proposal_id and d.version_id=v.id
  left join lateral (select a.reviewer_id from public.proposal_review_assignments a where a.org_id=v.org_id and a.proposal_id=v.proposal_id and a.version_id=v.id order by a.assignment_no desc limit 1) assignment on true
  left join public.profiles pr on pr.id=assignment.reviewer_id
  left join public.proposal_pdf_artifacts a on a.org_id=v.org_id and a.proposal_id=v.proposal_id and a.version_id=v.id and a.state in ('ready','reserved','failed','stale')
  where p.org_id=p_org_id and p.id=p_proposal_id and v.submitted_at is not null
  order by v.version_no desc limit p_limit;
  return v_result;
end $$;

-- Review detail also exposes safe, sanitized artifact metadata for history.
create or replace function public.get_proposal_review_detail(p_org_id uuid,p_proposal_id uuid,p_version_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_assignment public.proposal_review_assignments%rowtype;v_decision public.approval_decisions%rowtype;v_actor_role public.membership_role;v_can_decide boolean;v_artifact public.proposal_pdf_artifacts%rowtype;
begin
  if v_actor is null or not private.is_active_member(p_org_id) then raise exception 'review detail unavailable' using errcode='42501'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id;
  if v_p.id is null or v_v.id is null or not private.can_read_proposal(p_org_id,p_proposal_id) or v_v.submitted_at is null or v_v.frozen_snapshot is null or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot) then raise exception 'review detail unavailable' using errcode='42501'; end if;
  select * into v_assignment from public.proposal_review_assignments a where a.org_id=p_org_id and a.proposal_id=p_proposal_id and a.version_id=p_version_id order by a.assignment_no desc limit 1;
  select * into v_decision from public.approval_decisions d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id;
  select * into v_artifact from public.proposal_pdf_artifacts a where a.org_id=p_org_id and a.proposal_id=p_proposal_id and a.version_id=p_version_id order by a.created_at desc limit 1;
  v_actor_role:=private.current_role(p_org_id);
  v_can_decide:=v_p.status='in_review' and v_assignment.reviewer_id=v_actor and v_actor_role in ('owner','manager') and exists(select 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active') and v_p.created_by<>v_actor and v_p.owner_id<>v_actor and not exists(select 1 from public.proposal_contributors c where c.org_id=p_org_id and c.proposal_id=p_proposal_id and c.user_id=v_actor);
  return jsonb_build_object('proposal',jsonb_build_object('id',v_p.id,'title',v_p.title,'status',v_p.status,'currentVersionId',v_p.current_version_id,'archived',v_p.archived_at is not null),'version',jsonb_build_object('id',v_v.id,'versionNo',v_v.version_no,'revision',v_v.revision,'snapshotHash',encode(v_v.snapshot_hash,'hex'),'submittedAt',v_v.submitted_at,'snapshot',v_v.frozen_snapshot),'assignment',case when v_assignment.id is null then null else jsonb_build_object('id',v_assignment.id,'reviewerId',v_assignment.reviewer_id,'assignedAt',v_assignment.assigned_at,'reason',v_assignment.reason) end,'decision',case when v_decision.id is null then null else jsonb_build_object('id',v_decision.id,'decision',v_decision.decision,'actorId',v_decision.actor_id,'reason',v_decision.reason,'approvalNote',v_decision.approval_note,'createdAt',v_decision.created_at,'contentHash',encode(v_decision.content_hash,'hex')) end,'artifact',case when v_artifact.id is null then null else jsonb_build_object('id',v_artifact.id,'status',v_artifact.state,'byteSize',v_artifact.byte_size,'pdfSha256',encode(v_artifact.pdf_sha256,'hex'),'rendererVersion',v_artifact.renderer_version,'createdAt',v_artifact.created_at) end,'canDecide',v_can_decide,'role',v_actor_role);
end $$;

revoke all on function public.create_proposal_pdf_export(uuid,uuid,uuid,uuid),public.get_proposal_pdf_export(uuid,uuid,uuid),public.retry_proposal_pdf_export(uuid,uuid,uuid),public.authorize_proposal_pdf_download(uuid,uuid),public.record_proposal_pdf_download(uuid,uuid,text,bigint),public.list_proposal_version_history(uuid,uuid,integer) from public,anon;
grant execute on function public.create_proposal_pdf_export(uuid,uuid,uuid,uuid),public.get_proposal_pdf_export(uuid,uuid,uuid),public.retry_proposal_pdf_export(uuid,uuid,uuid),public.authorize_proposal_pdf_download(uuid,uuid),public.record_proposal_pdf_download(uuid,uuid,text,bigint),public.list_proposal_version_history(uuid,uuid,integer) to authenticated;
revoke all on function public.load_approved_pdf_export_context(uuid,uuid),public.reserve_proposal_pdf_artifact(uuid,uuid,text,bigint),public.finish_proposal_pdf_export(uuid,uuid,text,text,boolean) from public,anon,authenticated;
grant execute on function public.load_approved_pdf_export_context(uuid,uuid),public.reserve_proposal_pdf_artifact(uuid,uuid,text,bigint),public.finish_proposal_pdf_export(uuid,uuid,text,text,boolean) to service_role;
revoke all on function private.can_export_approved_version(uuid,uuid,uuid,uuid) from public,anon,authenticated;

comment on function public.create_proposal_pdf_export(uuid,uuid,uuid,uuid) is 'Creates one idempotent durable PDF operation for the exact current approved snapshot.';
comment on function public.authorize_proposal_pdf_download(uuid,uuid) is 'Returns private artifact metadata only after current membership, role, approval, current-version, and exact snapshot-hash checks.';
comment on function public.record_proposal_pdf_download(uuid,uuid,text,bigint) is 'Records a distinct actual server-streamed download after bytes and authorization are verified.';
