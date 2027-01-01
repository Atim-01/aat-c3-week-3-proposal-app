-- A completed Claude response can still fail local schema checks. That is a
-- definitive failed generation, not an unknown provider outcome. Settle the
-- actual billed usage when the worker reports tokens from a finished call.

create or replace function public.finish_generation_operation(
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
  if v_o.provider_mode='anthropic' and (coalesce(p_input_tokens,0)>0 or coalesce(p_output_tokens,0)>0 or coalesce(p_estimate_micros,0)>0) then
   select * into v_project from public.project_ai_budget where singleton for update;select * into v_budget from public.organization_ai_budgets where org_id=v_o.org_id for update;
   if coalesce(p_estimate_micros,0)>v_o.reserved_micros then
    update public.generation_operations set status='unknown',retryable=false,last_error_code='usage_exceeded_reserved_budget',completed_at=null,updated_at=clock_timestamp() where id=p_operation_id;
    update public.generation_usage_ledger set state='unknown',model_id=p_model_id,input_tokens=p_input_tokens,output_tokens=p_output_tokens,estimate_micros=p_estimate_micros where operation_id=p_operation_id and state='in_flight';
    return 'unknown';
   end if;
   update public.project_ai_budget set reserved_micros=greatest(0,reserved_micros-v_o.reserved_micros),committed_micros=committed_micros+coalesce(p_estimate_micros,0),updated_at=clock_timestamp() where singleton;
   update public.organization_ai_budgets set reserved_micros=greatest(0,reserved_micros-v_o.reserved_micros),committed_micros=committed_micros+coalesce(p_estimate_micros,0),updated_at=clock_timestamp() where org_id=v_o.org_id;
   update public.generation_usage_ledger set state='settled',model_id=p_model_id,input_tokens=p_input_tokens,output_tokens=p_output_tokens,estimate_micros=p_estimate_micros,settled_at=clock_timestamp() where operation_id=p_operation_id and state='in_flight';
  else
   update public.generation_usage_ledger set state=case when provider_mode='mock' then 'synthetic' else 'released' end,settled_at=clock_timestamp() where operation_id=p_operation_id and state in ('in_flight','reserved');
   if v_o.provider_mode='anthropic' then select * into v_project from public.project_ai_budget where singleton for update;select * into v_budget from public.organization_ai_budgets where org_id=v_o.org_id for update;update public.project_ai_budget set reserved_micros=greatest(0,reserved_micros-v_o.reserved_micros) where singleton;update public.organization_ai_budgets set reserved_micros=greatest(0,reserved_micros-v_o.reserved_micros) where org_id=v_o.org_id;end if;
  end if;
  return 'failed';
 end if;
 if jsonb_typeof(p_document)<>'object' or p_document->>'schemaVersion'<>'proposal-v1' or jsonb_typeof(p_document->'sections')<>'array' or jsonb_typeof(p_gaps)<>'array' or jsonb_typeof(p_warnings)<>'array' then raise exception 'invalid candidate document' using errcode='22023';end if;
 if v_p.id is null or v_v.id is null or not exists(select 1 from public.memberships m where m.org_id=v_o.org_id and m.user_id=v_o.requested_by and m.status='active') or v_p.status<>'draft' or v_p.archived_at is not null or v_p.owner_id<>v_o.requested_by or v_p.owner_epoch<>v_o.owner_epoch or v_p.current_version_id<>v_o.version_id or v_v.revision<>v_o.base_revision or encode(extensions.digest(convert_to(private.generation_context(v_o.org_id,v_o.proposal_id,v_o.version_id)::text,'UTF8'),'sha256'),'hex')<>v_o.context_fingerprint then v_state:='stale';else v_state:='pending';end if;
 insert into public.generation_candidates(org_id,operation_id,proposal_id,version_id,requested_by,kind,section_key,base_revision,owner_epoch,context_fingerprint,document,gaps,warnings,state,model_id,input_tokens,output_tokens,evidence_sources)
 values(v_o.org_id,v_o.id,v_o.proposal_id,v_o.version_id,v_o.requested_by,v_o.kind,v_o.section_key,v_o.base_revision,v_o.owner_epoch,v_o.context_fingerprint,p_document,p_gaps,p_warnings,v_state,p_model_id,p_input_tokens,p_output_tokens,coalesce(v_o.evidence_sources,'[]'::jsonb)) on conflict(operation_id) do nothing returning id into v_candidate;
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

revoke all on function public.finish_generation_operation(uuid,uuid,text,jsonb,jsonb,jsonb,text,integer,integer,bigint,text) from public,anon,authenticated;
grant execute on function public.finish_generation_operation(uuid,uuid,text,jsonb,jsonb,jsonb,text,integer,integer,bigint,text) to service_role;
