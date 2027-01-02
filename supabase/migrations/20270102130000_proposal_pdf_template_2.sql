-- New exports use the second PDF design. An approved version that already has a finished PDF keeps exactly that file.
-- No existing row or stored file is changed.
create or replace function public.create_proposal_pdf_export(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_request_key uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_existing public.generation_operations%rowtype;v_detail public.proposal_pdf_export_details%rowtype;v_fingerprint text;v_hash text;v_operation uuid;v_renderer constant text:='pdfkit-0.21.0+template-2';v_template constant text:='proposal-template-v1';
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
  select * into v_detail from public.proposal_pdf_export_details d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id and d.approved_content_hash=v_v.snapshot_hash and d.template_version=v_template
    and (d.renderer_version=v_renderer or (d.state='ready' and exists(select 1 from public.proposal_pdf_artifacts a where a.org_id=d.org_id and a.id=d.artifact_id and a.state='ready')))
    order by (d.state='ready') desc,d.created_at limit 1;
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
