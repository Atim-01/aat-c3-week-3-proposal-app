-- Phase 3 worker and candidate transitions. Internal RPCs are service_role-only.

create function public.save_proposal_section(
 p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_client_instance_id uuid,p_token_hash_hex text,
 p_fence bigint,p_owner_epoch bigint,p_expected_revision bigint,p_section_key text,p_body text
) returns bigint language plpgsql security definer set search_path='' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_doc jsonb;
begin
 perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
 perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
 select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
 if not found or v_p.owner_id<>v_actor or v_p.owner_epoch<>p_owner_epoch or v_p.status<>'draft' or v_p.archived_at is not null or v_p.current_version_id<>p_version_id then raise exception 'draft editing denied' using errcode='42501';end if;
 select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
 if not found or v_v.revision<>p_expected_revision then raise exception 'draft revision changed' using errcode='40001';end if;
 perform 1 from public.draft_edit_leases l where l.org_id=p_org_id and l.proposal_id=p_proposal_id and l.version_id=p_version_id and l.holder_id=v_actor and l.client_instance_id=p_client_instance_id and l.token_hash=decode(p_token_hash_hex,'hex') and l.fence=p_fence and l.owner_epoch=p_owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp() for update;
 if not found then raise exception 'editing lease required' using errcode='42501';end if;
 if p_section_key not in ('executive_summary','objectives','solution','scope','deliverables','assumptions','next_steps') or p_body is null or char_length(p_body)>8000 then raise exception 'invalid narrative section' using errcode='22023';end if;
 v_doc:=coalesce(v_v.proposal_document,'{"schemaVersion":"proposal-v1","sections":[]}'::jsonb);
 if exists(select 1 from jsonb_array_elements(coalesce(v_doc->'sections','[]'::jsonb)) e where e->>'key'=p_section_key and e->>'body'=p_body)
    or (p_body='' and not exists(select 1 from jsonb_array_elements(coalesce(v_doc->'sections','[]'::jsonb)) e where e->>'key'=p_section_key)) then
   return v_v.revision;
 end if;
 update public.proposal_versions set proposal_document=jsonb_set(v_doc,'{sections}',
  (select coalesce(jsonb_agg(case when e->>'key'=p_section_key then jsonb_build_object('key',p_section_key,'body',p_body,'sourceRefs',coalesce(e->'sourceRefs','[]'::jsonb)) else e end),'[]'::jsonb) from jsonb_array_elements(coalesce(v_doc->'sections','[]'::jsonb)) e)
  || case when exists(select 1 from jsonb_array_elements(coalesce(v_doc->'sections','[]'::jsonb)) e where e->>'key'=p_section_key) then '[]'::jsonb else jsonb_build_array(jsonb_build_object('key',p_section_key,'body',p_body,'sourceRefs','[]'::jsonb)) end,true),
  revision=revision+1,updated_at=clock_timestamp() where org_id=p_org_id and proposal_id=p_proposal_id and id=p_version_id returning revision into p_expected_revision;
 insert into public.proposal_contributors(org_id,proposal_id,user_id,first_contributed_at,last_contributed_at) values(p_org_id,p_proposal_id,v_actor,clock_timestamp(),clock_timestamp()) on conflict(org_id,proposal_id,user_id) do update set last_contributed_at=excluded.last_contributed_at;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id) values(p_org_id,v_actor,'proposal.section_saved','proposal_version',p_version_id,jsonb_build_object('section_key',p_section_key,'revision',p_expected_revision),p_proposal_id,p_version_id);
 return p_expected_revision;
end $$;

create function public.claim_generation_operation(p_operation_id uuid,p_claim_id uuid)
returns table(operation_id uuid,org_id uuid,proposal_id uuid,version_id uuid,claim_id uuid)
language plpgsql security definer set search_path='' as $$
 declare v_hint public.generation_operations%rowtype;v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_m public.memberships%rowtype;v_project public.project_ai_budget%rowtype;v_budget public.organization_ai_budgets%rowtype;
begin
 select * into v_hint from public.generation_operations g where g.id=p_operation_id;if not found then return;end if;
 perform 1 from public.organizations o where o.id=v_hint.org_id and o.state='active' for key share;
 select * into v_m from public.memberships m where m.org_id=v_hint.org_id and m.user_id=v_hint.requested_by and m.status='active' for share;
 select * into v_p from public.proposals p where p.org_id=v_hint.org_id and p.id=v_hint.proposal_id for update;
 select * into v_v from public.proposal_versions v where v.org_id=v_hint.org_id and v.proposal_id=v_hint.proposal_id and v.id=v_hint.version_id for update;
 select * into v_hint from public.generation_operations g where g.id=p_operation_id for update;
 if v_m.user_id is null or v_p.id is null or v_v.id is null or v_p.status<>'draft' or v_p.archived_at is not null or v_p.owner_id<>v_hint.requested_by or v_p.owner_epoch<>v_hint.owner_epoch or v_p.current_version_id<>v_hint.version_id or v_v.revision<>v_hint.base_revision or encode(extensions.digest(convert_to(private.generation_context(v_hint.org_id,v_hint.proposal_id,v_hint.version_id)::text,'UTF8'),'sha256'),'hex')<>v_hint.context_fingerprint then
   if v_hint.provider_started_at is not null then
    update public.generation_operations set status='unknown',retryable=false,last_error_code='provider_outcome_unknown_after_context_change',updated_at=clock_timestamp() where id=p_operation_id and status in ('queued','running');
    update public.generation_usage_ledger gl set state='unknown' where gl.operation_id=p_operation_id and gl.state='in_flight';
   else
    update public.generation_operations set status='stale',retryable=false,last_error_code='authorization_or_context_changed',completed_at=clock_timestamp(),updated_at=clock_timestamp() where id=p_operation_id and status in ('queued','running');
    if v_hint.provider_mode='anthropic' then
     select * into v_project from public.project_ai_budget where singleton for update;
     select * into v_budget from public.organization_ai_budgets where org_id=v_hint.org_id for update;
     update public.project_ai_budget set reserved_micros=greatest(0,reserved_micros-v_hint.reserved_micros) where singleton;
     update public.organization_ai_budgets set reserved_micros=greatest(0,reserved_micros-v_hint.reserved_micros) where org_id=v_hint.org_id;
    end if;
    update public.generation_usage_ledger gl set state=case when gl.provider_mode='mock' then 'synthetic' else 'released' end,settled_at=clock_timestamp() where gl.operation_id=p_operation_id and gl.state in ('reserved','in_flight');
   end if;
   return;
 end if;
 if v_hint.provider_started_at is not null then
  update public.generation_operations set status='unknown',retryable=false,last_error_code='provider_outcome_unknown',updated_at=clock_timestamp() where id=p_operation_id and status='running';
   update public.generation_usage_ledger gl set state='unknown' where gl.operation_id=p_operation_id and gl.state='in_flight';return;
 end if;
 if not (v_hint.status='queued' or (v_hint.status='running' and v_hint.worker_claim_expires_at<clock_timestamp())) then return;end if;
 update public.generation_operations set status='running',attempt_count=attempt_count+1,worker_claim_id=p_claim_id,worker_claim_expires_at=clock_timestamp()+interval '3 minutes',updated_at=clock_timestamp()
  where id=p_operation_id and (status='queued' or (status='running' and worker_claim_expires_at<clock_timestamp()));
 if not found then return;end if;
 operation_id:=p_operation_id;org_id:=v_hint.org_id;proposal_id:=v_hint.proposal_id;version_id:=v_hint.version_id;claim_id:=p_claim_id;return next;
end $$;

create function public.load_generation_context(p_operation_id uuid,p_claim_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare v_o public.generation_operations%rowtype;v_ctx jsonb;
begin
 select * into v_o from public.generation_operations o where o.id=p_operation_id and o.status='running' and o.worker_claim_id=p_claim_id and o.worker_claim_expires_at>clock_timestamp();
 if not found then raise exception 'worker claim unavailable' using errcode='42501';end if;
 v_ctx:=private.generation_context(v_o.org_id,v_o.proposal_id,v_o.version_id);
 if v_ctx is null or encode(extensions.digest(convert_to(v_ctx::text,'UTF8'),'sha256'),'hex')<>v_o.context_fingerprint then raise exception 'generation context changed' using errcode='40001';end if;
 return jsonb_build_object('operationId',v_o.id,'kind',v_o.kind,'sectionKey',v_o.section_key,'editorialInstruction',v_o.editorial_instruction,'baseRevision',v_o.base_revision,'ownerEpoch',v_o.owner_epoch,'contextFingerprint',v_o.context_fingerprint,'providerMode',v_o.provider_mode,'context',v_ctx);
end $$;

create function public.mark_generation_provider_started(p_operation_id uuid,p_claim_id uuid,p_model_id text) returns boolean language plpgsql security definer set search_path='' as $$
declare v_hint public.generation_operations%rowtype;v_o public.generation_operations%rowtype;v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_project public.project_ai_budget%rowtype;v_budget public.organization_ai_budgets%rowtype;
begin
 select * into v_hint from public.generation_operations o where o.id=p_operation_id;
 if not found then return false;end if;
 -- Recheck authorization and context immediately before the external provider
 -- call, using the established org/member -> proposal -> version -> operation
 -- lock order. The earlier context-load RPC is not a lock across the network.
 perform 1 from public.organizations o where o.id=v_hint.org_id and o.state='active' for key share;
 perform 1 from public.memberships m where m.org_id=v_hint.org_id and m.user_id=v_hint.requested_by and m.status='active' for share;
 select * into v_p from public.proposals p where p.org_id=v_hint.org_id and p.id=v_hint.proposal_id for update;
 select * into v_v from public.proposal_versions v where v.org_id=v_hint.org_id and v.proposal_id=v_hint.proposal_id and v.id=v_hint.version_id for update;
 select * into v_o from public.generation_operations o where o.id=p_operation_id for update;
 if not found or v_o.status<>'running' or v_o.worker_claim_id<>p_claim_id or v_o.provider_started_at is not null or v_o.worker_claim_expires_at<=clock_timestamp() then return false;end if;
 if v_p.id is null or v_v.id is null or not exists(select 1 from public.organizations o where o.id=v_o.org_id and o.state='active') or not exists(select 1 from public.memberships m where m.org_id=v_o.org_id and m.user_id=v_o.requested_by and m.status='active') or v_p.status<>'draft' or v_p.archived_at is not null or v_p.owner_id<>v_o.requested_by or v_p.owner_epoch<>v_o.owner_epoch or v_p.current_version_id<>v_o.version_id or v_v.revision<>v_o.base_revision or encode(extensions.digest(convert_to(private.generation_context(v_o.org_id,v_o.proposal_id,v_o.version_id)::text,'UTF8'),'sha256'),'hex')<>v_o.context_fingerprint then
  update public.generation_operations set status='stale',retryable=false,last_error_code='authorization_or_context_changed_before_provider',completed_at=clock_timestamp(),updated_at=clock_timestamp() where id=v_o.id;
  if v_o.provider_mode='anthropic' then
   select * into v_project from public.project_ai_budget b where b.singleton for update;
   select * into v_budget from public.organization_ai_budgets b where b.org_id=v_o.org_id for update;
   update public.project_ai_budget set reserved_micros=greatest(0,reserved_micros-v_o.reserved_micros),updated_at=clock_timestamp() where singleton;
   update public.organization_ai_budgets set reserved_micros=greatest(0,reserved_micros-v_o.reserved_micros),updated_at=clock_timestamp() where org_id=v_o.org_id;
  end if;
  update public.generation_usage_ledger set state=case when provider_mode='mock' then 'synthetic' else 'released' end,settled_at=clock_timestamp() where operation_id=v_o.id and state in ('reserved','in_flight');
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id) values(v_o.org_id,null,'generation.provider_start_denied','generation_operation',v_o.id,jsonb_build_object('reason','authorization_or_context_changed'),v_o.proposal_id,v_o.version_id,v_o.id);
  return false;
 end if;
 update public.generation_operations set provider_started_at=clock_timestamp(),model_id=left(p_model_id,100),updated_at=clock_timestamp() where id=p_operation_id;
  update public.generation_usage_ledger set state='in_flight',model_id=p_model_id where operation_id=v_o.id and attempt_no=0 and state='reserved';
 return true;
end $$;

create function public.finish_generation_operation(
 p_operation_id uuid,p_claim_id uuid,p_outcome text,p_document jsonb,p_gaps jsonb,p_warnings jsonb,
 p_model_id text,p_input_tokens integer,p_output_tokens integer,p_estimate_micros bigint,p_error_code text default null
) returns text language plpgsql security definer set search_path='' as $$
declare v_o public.generation_operations%rowtype;v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_project public.project_ai_budget%rowtype;v_budget public.organization_ai_budgets%rowtype;v_state text;v_candidate uuid;
begin
 select * into v_o from public.generation_operations where id=p_operation_id;if not found then raise exception 'operation unavailable' using errcode='P0002';end if;
 perform 1 from public.organizations o where o.id=v_o.org_id and o.state='active' for key share;
 perform 1 from public.memberships m where m.org_id=v_o.org_id and m.user_id=v_o.requested_by and m.status='active' for share;
 select * into v_p from public.proposals p where p.org_id=v_o.org_id and p.id=v_o.proposal_id for update;
 select * into v_v from public.proposal_versions v where v.org_id=v_o.org_id and v.proposal_id=v_o.proposal_id and v.id=v_o.version_id for update;
 select * into v_o from public.generation_operations g where g.id=p_operation_id for update;
 if v_o.status<>'running' or v_o.worker_claim_id<>p_claim_id then return v_o.status;end if;
 if p_outcome not in ('succeeded','failed','unknown') then raise exception 'invalid operation transition' using errcode='22023';end if;
 if p_outcome='unknown' then update public.generation_operations set status='unknown',retryable=false,last_error_code=coalesce(p_error_code,'provider_outcome_unknown'),updated_at=clock_timestamp() where id=p_operation_id;update public.generation_usage_ledger set state='unknown',model_id=p_model_id where operation_id=p_operation_id and state='in_flight';return 'unknown';end if;
 if p_outcome='failed' then
  update public.generation_operations set status='failed',retryable=false,last_error_code=coalesce(p_error_code,'provider_failed'),completed_at=clock_timestamp(),updated_at=clock_timestamp() where id=p_operation_id;
  update public.generation_usage_ledger set state=case when provider_mode='mock' then 'synthetic' else 'released' end,settled_at=clock_timestamp() where operation_id=p_operation_id and state in ('in_flight','reserved');
 if v_o.provider_mode='anthropic' then select * into v_project from public.project_ai_budget where singleton for update;select * into v_budget from public.organization_ai_budgets where org_id=v_o.org_id for update;update public.project_ai_budget set reserved_micros=greatest(0,reserved_micros-v_o.reserved_micros) where singleton;update public.organization_ai_budgets set reserved_micros=greatest(0,reserved_micros-v_o.reserved_micros) where org_id=v_o.org_id;end if;
  return 'failed';
 end if;
 if jsonb_typeof(p_document)<>'object' or p_document->>'schemaVersion'<>'proposal-v1' or jsonb_typeof(p_document->'sections')<>'array' or jsonb_typeof(p_gaps)<>'array' or jsonb_typeof(p_warnings)<>'array' then raise exception 'invalid candidate document' using errcode='22023';end if;
 if v_p.id is null or v_v.id is null or not exists(select 1 from public.memberships m where m.org_id=v_o.org_id and m.user_id=v_o.requested_by and m.status='active') or v_p.status<>'draft' or v_p.archived_at is not null or v_p.owner_id<>v_o.requested_by or v_p.owner_epoch<>v_o.owner_epoch or v_p.current_version_id<>v_o.version_id or v_v.revision<>v_o.base_revision or encode(extensions.digest(convert_to(private.generation_context(v_o.org_id,v_o.proposal_id,v_o.version_id)::text,'UTF8'),'sha256'),'hex')<>v_o.context_fingerprint then v_state:='stale';else v_state:='pending';end if;
 insert into public.generation_candidates(org_id,operation_id,proposal_id,version_id,requested_by,kind,section_key,base_revision,owner_epoch,context_fingerprint,document,gaps,warnings,state,model_id,input_tokens,output_tokens)
 values(v_o.org_id,v_o.id,v_o.proposal_id,v_o.version_id,v_o.requested_by,v_o.kind,v_o.section_key,v_o.base_revision,v_o.owner_epoch,v_o.context_fingerprint,p_document,p_gaps,p_warnings,v_state,p_model_id,p_input_tokens,p_output_tokens) on conflict(operation_id) do nothing returning id into v_candidate;
 if v_candidate is null then select id into v_candidate from public.generation_candidates where operation_id=v_o.id;end if;
 update public.generation_operations set status=case when v_state='stale' then 'stale' else 'succeeded' end,candidate_id=v_candidate,model_id=p_model_id,completed_at=clock_timestamp(),updated_at=clock_timestamp(),last_error_code=case when v_state='stale' then 'context_changed_after_generation' else null end where id=v_o.id;
 if v_o.provider_mode='anthropic' then
  select * into v_project from public.project_ai_budget where singleton for update;select * into v_budget from public.organization_ai_budgets where org_id=v_o.org_id for update;
   if coalesce(p_estimate_micros,0)>v_o.reserved_micros then update public.generation_candidates set state='stale',resolved_at=clock_timestamp() where id=v_candidate;update public.generation_operations set status='unknown',last_error_code='usage_exceeded_reserved_budget' where id=v_o.id;update public.generation_usage_ledger set state='unknown',model_id=p_model_id,input_tokens=p_input_tokens,output_tokens=p_output_tokens,estimate_micros=p_estimate_micros where operation_id=v_o.id and state='in_flight';return 'unknown';end if;
  update public.project_ai_budget set reserved_micros=greatest(0,reserved_micros-v_o.reserved_micros),committed_micros=committed_micros+coalesce(p_estimate_micros,0),updated_at=clock_timestamp() where singleton;
  update public.organization_ai_budgets set reserved_micros=greatest(0,reserved_micros-v_o.reserved_micros),committed_micros=committed_micros+coalesce(p_estimate_micros,0),updated_at=clock_timestamp() where org_id=v_o.org_id;
  update public.generation_usage_ledger set state='settled',model_id=p_model_id,input_tokens=p_input_tokens,output_tokens=p_output_tokens,estimate_micros=p_estimate_micros,settled_at=clock_timestamp() where operation_id=v_o.id and state='in_flight';
 else update public.generation_usage_ledger set state='synthetic',model_id=p_model_id,input_tokens=p_input_tokens,output_tokens=p_output_tokens,estimate_micros=0,settled_at=clock_timestamp() where operation_id=v_o.id;
 end if;
 insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id)
  values(v_o.org_id,null,case when v_state='stale' then 'generation.candidate_stale' else 'generation.candidate_ready' end,'generation_candidate',v_candidate,jsonb_build_object('provider_mode',v_o.provider_mode,'model_id',p_model_id,'input_tokens',p_input_tokens,'output_tokens',p_output_tokens),v_o.proposal_id,v_o.version_id,v_o.id);
 return v_state;
end $$;

create function private.merge_generation_document(p_current jsonb,p_candidate jsonb,p_section_key text) returns jsonb language plpgsql immutable set search_path='' as $$
declare v_sections jsonb;
begin
 if p_section_key is null then return p_candidate;end if;
 select coalesce(jsonb_agg(case when current_section->>'key'=p_section_key then (select c from jsonb_array_elements(p_candidate->'sections') c where c->>'key'=p_section_key) else current_section end),'[]'::jsonb) into v_sections from jsonb_array_elements(coalesce(p_current->'sections','[]'::jsonb)) current_section;
 if not exists(select 1 from jsonb_array_elements(coalesce(p_current->'sections','[]'::jsonb)) x where x->>'key'=p_section_key) then v_sections:=v_sections||jsonb_build_array((select x from jsonb_array_elements(p_candidate->'sections') x where x->>'key'=p_section_key));end if;
 return jsonb_set(coalesce(p_current,'{"schemaVersion":"proposal-v1","sections":[]}'::jsonb),'{sections}',v_sections,true);
end $$;

create function public.accept_generation_candidate(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_candidate_id uuid,p_client_instance_id uuid,p_token_hash_hex text,p_fence bigint,p_owner_epoch bigint,p_expected_revision bigint)
returns bigint language plpgsql security definer set search_path='' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_c public.generation_candidates%rowtype;v_o public.generation_operations%rowtype;
begin
 perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
 select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
 if not found or v_p.owner_id<>v_actor or v_p.status<>'draft' or v_p.archived_at is not null or v_p.current_version_id<>p_version_id or v_p.owner_epoch<>p_owner_epoch then raise exception 'candidate acceptance denied' using errcode='42501';end if;
 select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;if not found or v_v.revision<>p_expected_revision then raise exception 'draft revision changed' using errcode='40001';end if;
 perform 1 from public.draft_edit_leases l where l.org_id=p_org_id and l.proposal_id=p_proposal_id and l.version_id=p_version_id and l.holder_id=v_actor and l.client_instance_id=p_client_instance_id and l.token_hash=decode(p_token_hash_hex,'hex') and l.fence=p_fence and l.owner_epoch=p_owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp() for update;if not found then raise exception 'editing lease required' using errcode='42501';end if;
 select * into v_c from public.generation_candidates c where c.org_id=p_org_id and c.id=p_candidate_id and c.proposal_id=p_proposal_id and c.version_id=p_version_id for update;
 if not found or v_c.requested_by<>v_actor or v_c.state<>'pending' or v_c.base_revision<>v_v.revision or v_c.owner_epoch<>v_p.owner_epoch or v_c.context_fingerprint<>encode(extensions.digest(convert_to(private.generation_context(p_org_id,p_proposal_id,p_version_id)::text,'UTF8'),'sha256'),'hex') then raise exception 'candidate stale or unavailable' using errcode='40001';end if;
 select * into v_o from public.generation_operations g where g.org_id=p_org_id and g.id=v_c.operation_id for update;if v_o.status<>'succeeded' then raise exception 'candidate operation unavailable' using errcode='40001';end if;
 update public.proposal_versions set proposal_document=private.merge_generation_document(v_v.proposal_document,v_c.document,v_c.section_key),revision=revision+1,updated_at=clock_timestamp() where org_id=p_org_id and proposal_id=p_proposal_id and id=p_version_id returning revision into p_expected_revision;
 update public.generation_candidates set state='accepted',resolved_at=clock_timestamp() where id=v_c.id;update public.generation_operations set status='accepted',updated_at=clock_timestamp() where id=v_o.id;
 insert into public.proposal_contributors(org_id,proposal_id,user_id,first_contributed_at,last_contributed_at) values(p_org_id,p_proposal_id,v_actor,clock_timestamp(),clock_timestamp()) on conflict(org_id,proposal_id,user_id) do update set last_contributed_at=excluded.last_contributed_at;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id) values(p_org_id,v_actor,'generation.candidate_accepted','generation_candidate',v_c.id,jsonb_build_object('revision',p_expected_revision,'kind',v_c.kind,'section_key',v_c.section_key),p_proposal_id,p_version_id,v_o.id);
 return p_expected_revision;
end $$;
create function public.discard_generation_candidate(p_org_id uuid,p_candidate_id uuid) returns boolean language plpgsql security definer set search_path='' as $$
declare v_actor uuid:=private.current_verified_user_id();v_c public.generation_candidates%rowtype;
begin
 perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
 select * into v_c from public.generation_candidates c where c.org_id=p_org_id and c.id=p_candidate_id for update;
 if not found or (v_c.requested_by<>v_actor and not private.can_manage_org(p_org_id)) then raise exception 'candidate unavailable' using errcode='42501';end if;if v_c.state<>'pending' then return false;end if;
 update public.generation_candidates set state='discarded',resolved_at=clock_timestamp() where id=v_c.id;update public.generation_operations set status='discarded',updated_at=clock_timestamp() where id=v_c.operation_id and status='succeeded';
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id) values(p_org_id,v_actor,'generation.candidate_discarded','generation_candidate',v_c.id,'{}'::jsonb,v_c.proposal_id,v_c.version_id,v_c.operation_id);return true;
end $$;

create function public.reconcile_generation_operations(p_limit integer default 50)
returns table(requeued integer,uncertain integer,failed integer)
language plpgsql security definer set search_path='' as $$
declare v_o public.generation_operations%rowtype;v_project public.project_ai_budget%rowtype;v_budget public.organization_ai_budgets%rowtype;
begin
 if coalesce(auth.role(),'')<>'service_role' or p_limit<1 or p_limit>200 then raise exception 'reconciliation denied or invalid' using errcode='42501';end if;
 requeued:=0;uncertain:=0;failed:=0;
 for v_o in select g.* from public.generation_operations g where (g.status='running' and g.worker_claim_expires_at<=clock_timestamp()) or (g.status='queued' and exists(select 1 from public.generation_dispatch_outbox d where d.operation_id=g.id and d.state='failed' and d.attempts>=10)) order by g.updated_at for update skip locked limit p_limit loop
  if v_o.provider_started_at is not null then
   update public.generation_operations set status='unknown',retryable=false,last_error_code='provider_outcome_unknown_after_worker_claim_expired',updated_at=clock_timestamp() where id=v_o.id;
   update public.generation_usage_ledger set state='unknown' where operation_id=v_o.id and state='in_flight';uncertain:=uncertain+1;
  elsif v_o.status='running' and v_o.attempt_count<3 then
   update public.generation_operations set status='queued',worker_claim_id=null,worker_claim_expires_at=null,updated_at=clock_timestamp(),last_error_code='worker_claim_recovered' where id=v_o.id;
   update public.generation_dispatch_outbox set state='pending',attempts=0,next_attempt_at=clock_timestamp(),claim_id=null,claim_expires_at=null,last_error_code=null,updated_at=clock_timestamp() where operation_id=v_o.id;
   insert into public.generation_dispatch_outbox(org_id,operation_id) values(v_o.org_id,v_o.id) on conflict(operation_id,event_kind) do nothing;requeued:=requeued+1;
  else
   update public.generation_operations set status='failed',retryable=false,last_error_code=case when v_o.status='queued' then 'dispatch_retry_limit' else 'worker_retry_limit' end,completed_at=clock_timestamp(),updated_at=clock_timestamp() where id=v_o.id;
   if v_o.provider_mode='anthropic' then
    select * into v_project from public.project_ai_budget where singleton for update;
    select * into v_budget from public.organization_ai_budgets where org_id=v_o.org_id for update;
    update public.project_ai_budget set reserved_micros=greatest(0,reserved_micros-v_o.reserved_micros) where singleton;
    update public.organization_ai_budgets set reserved_micros=greatest(0,reserved_micros-v_o.reserved_micros) where org_id=v_o.org_id;
   end if;
   update public.generation_usage_ledger set state=case when provider_mode='mock' then 'synthetic' else 'released' end,settled_at=clock_timestamp() where operation_id=v_o.id and state in ('reserved','in_flight');failed:=failed+1;
  end if;
 end loop;
 return next;
end $$;

create function public.claim_generation_outbox(p_limit integer default 25) returns table(outbox_id uuid,operation_id uuid,claim_id uuid)
language plpgsql security definer set search_path='' as $$
declare v_row record;v_claim uuid;
begin
 if p_limit<1 or p_limit>100 then raise exception 'invalid batch size' using errcode='22023';end if;
 for v_row in select d.id,d.operation_id from public.generation_dispatch_outbox d join public.generation_operations g on g.org_id=d.org_id and g.id=d.operation_id
   where d.attempts<10 and ((d.state in ('pending','failed') and d.next_attempt_at<=clock_timestamp()) or (d.state='dispatching' and d.claim_expires_at<=clock_timestamp())) and g.status='queued'
  order by d.created_at for update of d skip locked limit p_limit
 loop
  v_claim:=gen_random_uuid();update public.generation_dispatch_outbox set state='dispatching',claim_id=v_claim,claim_expires_at=clock_timestamp()+interval '1 minute',attempts=attempts+1,updated_at=clock_timestamp() where id=v_row.id;
  outbox_id:=v_row.id;operation_id:=v_row.operation_id;claim_id:=v_claim;return next;
 end loop;
end $$;
create function public.finish_generation_outbox(p_outbox_id uuid,p_claim_id uuid,p_sent boolean,p_error_code text default null) returns boolean language plpgsql security definer set search_path='' as $$
declare v_d public.generation_dispatch_outbox%rowtype;
begin select * into v_d from public.generation_dispatch_outbox d where d.id=p_outbox_id for update;if not found or v_d.state<>'dispatching' or v_d.claim_id<>p_claim_id then return false;end if;
 if p_sent then update public.generation_dispatch_outbox set state='sent',sent_at=clock_timestamp(),claim_expires_at=null,last_error_code=null,updated_at=clock_timestamp() where id=p_outbox_id;
 else update public.generation_dispatch_outbox set state=case when attempts>=10 then 'failed' else 'pending' end,next_attempt_at=clock_timestamp()+make_interval(secs=>least(3600,(2^least(attempts,10))::integer)),claim_expires_at=null,last_error_code=left(coalesce(p_error_code,'dispatch_failed'),80),updated_at=clock_timestamp() where id=p_outbox_id;end if;return true;
end $$;

create function public.configure_organization_ai_budget(p_org_id uuid,p_enabled boolean,p_monthly_cap_micros bigint,p_max_operation_micros bigint,p_max_org_concurrency integer,p_max_user_concurrency integer) returns boolean language plpgsql security definer set search_path='' as $$
begin if not private.can_manage_org(p_org_id) or p_monthly_cap_micros<0 or p_max_operation_micros<0 or p_max_org_concurrency not between 1 and 100 or p_max_user_concurrency not between 1 and 20 then raise exception 'budget config denied or invalid' using errcode='42501';end if;
  update public.organization_ai_budgets set generation_enabled=p_enabled,monthly_cap_micros=p_monthly_cap_micros,max_operation_micros=p_max_operation_micros,max_active_operations=p_max_org_concurrency,max_active_operations_per_user=p_max_user_concurrency,updated_at=clock_timestamp() where org_id=p_org_id;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata) values(p_org_id,private.current_verified_user_id(),'generation.budget_configured','organization_ai_budget',p_org_id,jsonb_build_object('enabled',p_enabled,'monthly_cap_micros',p_monthly_cap_micros,'max_operation_micros',p_max_operation_micros));return true;end $$;
create function public.configure_project_ai_budget(p_enabled boolean,p_provider_mode text,p_cap_micros bigint,p_max_operation_micros bigint) returns boolean language plpgsql security definer set search_path='' as $$
begin if coalesce(auth.role(),'')<>'service_role' or p_provider_mode not in ('mock','anthropic') or p_cap_micros<0 or p_max_operation_micros<0 then raise exception 'project budget config denied or invalid' using errcode='42501';end if;
 update public.project_ai_budget set generation_enabled=p_enabled,provider_mode=p_provider_mode,cap_micros=p_cap_micros,max_operation_micros=p_max_operation_micros,updated_at=clock_timestamp() where singleton;return true;end $$;

revoke all on function public.claim_generation_operation(uuid,uuid),public.load_generation_context(uuid,uuid),public.mark_generation_provider_started(uuid,uuid,text),public.finish_generation_operation(uuid,uuid,text,jsonb,jsonb,jsonb,text,integer,integer,bigint,text),public.claim_generation_outbox(integer),public.finish_generation_outbox(uuid,uuid,boolean,text),public.reconcile_generation_operations(integer),public.configure_project_ai_budget(boolean,text,bigint,bigint) from public,anon,authenticated;
grant execute on function public.claim_generation_operation(uuid,uuid),public.load_generation_context(uuid,uuid),public.mark_generation_provider_started(uuid,uuid,text),public.finish_generation_operation(uuid,uuid,text,jsonb,jsonb,jsonb,text,integer,integer,bigint,text),public.claim_generation_outbox(integer),public.finish_generation_outbox(uuid,uuid,boolean,text),public.reconcile_generation_operations(integer),public.configure_project_ai_budget(boolean,text,bigint,bigint) to service_role;
revoke all on function public.create_generation_operation(uuid,uuid,uuid,text,text,uuid,text,bigint,bigint,bigint,uuid,text,text),public.save_proposal_section(uuid,uuid,uuid,uuid,text,bigint,bigint,bigint,text,text),public.accept_generation_candidate(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint,bigint),public.discard_generation_candidate(uuid,uuid),public.configure_organization_ai_budget(uuid,boolean,bigint,bigint,integer,integer) from public,anon;
grant execute on function public.create_generation_operation(uuid,uuid,uuid,text,text,uuid,text,bigint,bigint,bigint,uuid,text,text),public.save_proposal_section(uuid,uuid,uuid,uuid,text,bigint,bigint,bigint,text,text),public.accept_generation_candidate(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint,bigint),public.discard_generation_candidate(uuid,uuid),public.configure_organization_ai_budget(uuid,boolean,bigint,bigint,integer,integer) to authenticated;
comment on table public.generation_operations is 'Durable generation state; raw prompts, responses and lease credentials are not stored.';
comment on table public.generation_dispatch_outbox is 'Transactional event intent; only operation IDs are dispatched.';
comment on table public.generation_candidates is 'Validated candidate documents require explicit, lease-fenced acceptance.';
comment on table public.generation_usage_ledger is 'Exact-micro-dollar usage reservation ledger; mock usage is synthetic.';

