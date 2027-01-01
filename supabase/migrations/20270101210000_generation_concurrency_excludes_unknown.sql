-- Unknown generation outcomes are finished and uncertain, not in-flight work.
-- Keep the per-version unique guard and reserved budget, but do not let one
-- unresolved unknown operation freeze every later generation in the workspace.

create or replace function public.create_generation_operation(
 p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_kind text,p_section_key text,p_client_instance_id uuid,p_token_hash_hex text,p_fence bigint,p_owner_epoch bigint,p_expected_revision bigint,p_request_key uuid,p_request_fingerprint text,p_editorial_instruction text default ''
) returns table(operation_id uuid,status text,context_fingerprint text,provider_mode text)
language plpgsql security definer set search_path='' as $$
 declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_project public.project_ai_budget%rowtype;v_budget public.organization_ai_budgets%rowtype;v_ctx jsonb;v_fp text;v_existing public.generation_operations%rowtype;v_cost bigint;v_org_count integer;v_user_count integer;v_operation_id uuid;v_month date:=date_trunc('month',clock_timestamp() at time zone 'UTC')::date;v_sources jsonb;
begin
 if v_actor is null or not private.is_active_member(p_org_id) then raise exception 'generation access denied' using errcode='42501';end if;
 if p_kind not in ('generate_full','regenerate_section') or (p_kind='generate_full' and p_section_key is not null) or (p_kind='regenerate_section' and p_section_key not in ('executive_summary','objectives','solution','scope','deliverables','assumptions','next_steps')) or p_request_fingerprint !~ '^[0-9a-f]{64}$' or char_length(coalesce(p_editorial_instruction,''))>2000 then raise exception 'invalid generation request' using errcode='22023';end if;
 perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
 perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
 select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
 if not found or v_p.status<>'draft' or v_p.archived_at is not null or v_p.owner_id<>v_actor or v_p.owner_epoch<>p_owner_epoch or v_p.current_version_id<>p_version_id then raise exception 'proposal is not editable by this user' using errcode='42501';end if;
 select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
 if not found or v_v.revision<>p_expected_revision then raise exception 'draft revision changed' using errcode='40001';end if;
 perform 1 from public.draft_edit_leases l where l.org_id=p_org_id and l.proposal_id=p_proposal_id and l.version_id=p_version_id and l.holder_id=v_actor and l.client_instance_id=p_client_instance_id and l.token_hash=decode(p_token_hash_hex,'hex') and l.fence=p_fence and l.owner_epoch=p_owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp() for update;
 if not found then raise exception 'editing lease required' using errcode='42501';end if;
 v_ctx:=private.generation_context(p_org_id,p_proposal_id,p_version_id);
  if v_ctx is null or (not exists(select 1 from jsonb_each_text(case when jsonb_typeof(v_ctx->'intake')='object' then v_ctx->'intake' else '{}'::jsonb end) i where i.key in ('client_needs_summary','project_scope','goals_and_objectives','recommended_services') and nullif(btrim(i.value),'') is not null) and jsonb_array_length(coalesce(v_ctx->'evidence','[]'::jsonb))=0) then raise exception 'add meaningful intake or supporting evidence before generation' using errcode='22023';end if;
 if char_length(v_ctx::text)>50000 then raise exception 'generation context exceeds configured limit' using errcode='22001';end if;
 v_fp:=encode(extensions.digest(convert_to(v_ctx::text,'UTF8'),'sha256'),'hex');
 v_sources:=coalesce((
   select jsonb_agg(jsonb_build_object('id', substr(e->>'source_id', 10), 'name', e->>'name') order by e->>'source_id')
   from jsonb_array_elements(coalesce(v_ctx->'evidence','[]'::jsonb)) e
   where e->>'source_id' like 'evidence:%'
 ), '[]'::jsonb);
  select * into v_existing from public.generation_operations g where g.org_id=p_org_id and g.requested_by=v_actor and g.kind=p_kind and g.request_key=p_request_key;
  if found then if v_existing.request_fingerprint<>p_request_fingerprint or v_existing.context_fingerprint<>v_fp then raise exception 'idempotency key reused with different request or context' using errcode='23505';end if;return query select v_existing.id,v_existing.status,v_existing.context_fingerprint,v_existing.provider_mode;return;end if;
  select * into v_existing from public.generation_operations g where g.org_id=p_org_id and g.proposal_id=p_proposal_id and g.version_id=p_version_id and g.requested_by=v_actor and g.request_fingerprint=p_request_fingerprint and g.context_fingerprint=v_fp and g.status in ('queued','running','unknown','succeeded') order by g.created_at desc limit 1;
  if found then return query select v_existing.id,v_existing.status,v_existing.context_fingerprint,v_existing.provider_mode;return;end if;
 select * into v_project from public.project_ai_budget b where b.singleton for update;
 select * into v_budget from public.organization_ai_budgets b where b.org_id=p_org_id for update;
  if not found then raise exception 'organization budget unavailable' using errcode='55000';end if;
  if v_budget.period_start<v_month then update public.organization_ai_budgets set committed_micros=0,period_start=v_month,updated_at=clock_timestamp() where org_id=p_org_id returning * into v_budget;end if;
 if not found or not v_project.generation_enabled or not v_budget.generation_enabled then raise exception 'AI generation disabled' using errcode='55000';end if;
 select count(*) into v_org_count from public.generation_operations g where g.org_id=p_org_id and g.status in ('queued','running');
 select count(*) into v_user_count from public.generation_operations g where g.org_id=p_org_id and g.requested_by=v_actor and g.status in ('queued','running');
 if v_org_count>=v_budget.max_active_operations or v_user_count>=v_budget.max_active_operations_per_user then raise exception 'generation concurrency limit reached' using errcode='53300';end if;
 v_cost:=0;
 if v_project.provider_mode='anthropic' then v_cost:=least(v_project.max_operation_micros,v_budget.max_operation_micros);if v_cost<=0 or v_project.cap_micros<=0 or v_budget.monthly_cap_micros<=0 or v_project.committed_micros+v_project.reserved_micros+v_cost>v_project.cap_micros or v_budget.committed_micros+v_budget.reserved_micros+v_cost>v_budget.monthly_cap_micros then raise exception 'AI budget unavailable or exhausted' using errcode='P0001';end if;end if;
 insert into public.generation_operations(org_id,proposal_id,version_id,kind,section_key,requested_by,request_key,request_fingerprint,context_fingerprint,base_revision,owner_epoch,editorial_instruction,provider_mode,reserved_micros,evidence_sources)
  values(p_org_id,p_proposal_id,p_version_id,p_kind,p_section_key,v_actor,p_request_key,p_request_fingerprint,v_fp,v_v.revision,v_p.owner_epoch,coalesce(p_editorial_instruction,''),v_project.provider_mode,v_cost,v_sources) returning id into v_operation_id;
  operation_id:=v_operation_id;
 status:='queued';context_fingerprint:=v_fp;provider_mode:=v_project.provider_mode;
  insert into public.generation_dispatch_outbox(org_id,operation_id) values(p_org_id,v_operation_id);
 if v_cost>0 then update public.project_ai_budget set reserved_micros=reserved_micros+v_cost where singleton;update public.organization_ai_budgets set reserved_micros=reserved_micros+v_cost where org_id=p_org_id;end if;
  insert into public.generation_usage_ledger(org_id,operation_id,user_id,attempt_no,provider_mode,reserved_micros,state) values(p_org_id,v_operation_id,v_actor,0,v_project.provider_mode,v_cost,case when v_project.provider_mode='mock' then 'synthetic' else 'reserved' end);
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id) values(p_org_id,v_actor,'generation.queued','generation_operation',v_operation_id,jsonb_build_object('kind',p_kind,'request_key',p_request_key),p_proposal_id,p_version_id,v_operation_id);
 return next;
end $$;
