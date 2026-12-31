-- Tenant-scoped, payload-free operational readiness and recovery summary.

create function public.get_phase5_operations_overview(p_org_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid:=private.current_verified_user_id(); v_role text; v_project public.project_ai_budget%rowtype; v_org public.organization_ai_budgets%rowtype;
  v_generation jsonb; v_usage jsonb; v_delivery jsonb; v_delivery_states jsonb; v_recent jsonb; v_events jsonb; v_audit jsonb;
begin
  if v_actor is null then raise exception 'operations overview unavailable' using errcode='42501'; end if;
  select m.role into v_role from public.memberships m join public.organizations o on o.id=m.org_id
    where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' and o.state='active';
  if v_role is null or v_role not in ('owner','admin','manager') then raise exception 'operations overview unavailable' using errcode='42501'; end if;
  select * into v_project from public.project_ai_budget b where b.singleton=true;
  select * into v_org from public.organization_ai_budgets b where b.org_id=p_org_id;
  select coalesce(jsonb_object_agg(x.status,x.operations),'{}'::jsonb) into v_generation from (
    select g.status,count(*)::integer operations from public.generation_operations g where g.org_id=p_org_id group by g.status
  ) x;
  select coalesce(jsonb_agg(jsonb_build_object('providerMode',x.provider_mode,'state',x.state,'entries',x.entries,
      'reservedMicros',x.reserved_micros::text,'estimatedMicros',x.estimated_micros::text) order by x.provider_mode,x.state),'[]'::jsonb) into v_usage from (
    select l.provider_mode,l.state,count(*)::integer entries,coalesce(sum(l.reserved_micros),0)::numeric reserved_micros,
      coalesce(sum(l.estimate_micros),0)::numeric estimated_micros
    from public.generation_usage_ledger l where l.org_id=p_org_id group by l.provider_mode,l.state
  ) x;
  select coalesce(jsonb_object_agg(x.status,x.operations),'{}'::jsonb) into v_delivery_states from (
    select d.status,count(*)::integer operations from public.proposal_delivery_operations d where d.org_id=p_org_id group by d.status
  ) x;
  select coalesce(jsonb_agg(jsonb_build_object('operationId',d.id,'proposalId',d.proposal_id,'channel',d.channel,'status',d.status,'updatedAt',d.updated_at,'errorCode',d.last_error_code) order by d.updated_at desc),'[]'::jsonb)
    into v_recent from (select x.* from public.proposal_delivery_operations x where x.org_id=p_org_id and x.status in ('queued','sending','unknown','failed')
      and private.can_read_proposal(p_org_id,x.proposal_id) order by x.updated_at desc limit 20) d;
  select coalesce(jsonb_agg(jsonb_build_object('eventKind',x.event_kind,'events',x.events) order by x.event_kind),'[]'::jsonb) into v_events from (
    select e.event_kind,count(*)::integer events from public.proposal_delivery_events e
    join public.proposal_delivery_operations d on d.org_id=e.org_id and d.id=e.operation_id
    where e.org_id=p_org_id and private.can_read_proposal(p_org_id,d.proposal_id) group by e.event_kind
  ) x;
  select coalesce(jsonb_agg(jsonb_build_object('action',x.action,'events',x.events) order by x.action),'[]'::jsonb) into v_audit from (
    select a.action,count(*)::integer events from public.audit_events a where a.org_id=p_org_id and a.created_at>=clock_timestamp()-interval '30 days'
      and a.action like 'proposal.%' group by a.action
  ) x;
  v_delivery:=jsonb_build_object('states',v_delivery_states,'recent',coalesce(v_recent,'[]'::jsonb),'eventCounts',coalesce(v_events,'[]'::jsonb));
  return jsonb_build_object(
    'generation',jsonb_build_object('enabled',coalesce(v_project.generation_enabled,false),'providerMode',coalesce(v_project.provider_mode,'unavailable'),'projectCapMicros',coalesce(v_project.cap_micros,0)::text,
      'projectReservedMicros',coalesce(v_project.reserved_micros,0)::text,'projectCommittedMicros',coalesce(v_project.committed_micros,0)::text,'states',coalesce(v_generation,'{}'::jsonb),'usage',coalesce(v_usage,'[]'::jsonb)),
    'organizationBudget',jsonb_build_object('enabled',coalesce(v_org.generation_enabled,false),'monthlyCapMicros',coalesce(v_org.monthly_cap_micros,0)::text,
      'reservedMicros',coalesce(v_org.reserved_micros,0)::text,'committedMicros',coalesce(v_org.committed_micros,0)::text,'activeLimit',coalesce(v_org.max_active_operations,0),'perUserActiveLimit',coalesce(v_org.max_active_operations_per_user,0)),
    'delivery',v_delivery,'auditCounts',coalesce(v_audit,'[]'::jsonb),'liveEmailConfigured',false,'liveEmailEnabled',false,'providerCalls',jsonb_build_object('realClaude','not_run','realEmail','not_configured'));
end $$;

revoke all on function public.get_phase5_operations_overview(uuid) from public,anon;
grant execute on function public.get_phase5_operations_overview(uuid) to authenticated;

-- Ensure PostgREST discovers the complete Phase 5 RPC surface after replay.
notify pgrst, 'reload schema';
