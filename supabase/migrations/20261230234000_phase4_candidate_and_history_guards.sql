-- Keep Phase 3 candidate acceptance lease-fenced while retaining its validated
-- gaps and warnings, and make version history bounded and deterministic.
create or replace function public.accept_generation_candidate(
  p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_candidate_id uuid,
  p_client_instance_id uuid,p_token_hash_hex text,p_fence bigint,
  p_owner_epoch bigint,p_expected_revision bigint
)
returns bigint language plpgsql security definer set search_path='' as $$
declare
  v_actor uuid:=private.current_verified_user_id();
  v_p public.proposals%rowtype;
  v_v public.proposal_versions%rowtype;
  v_c public.generation_candidates%rowtype;
  v_o public.generation_operations%rowtype;
  v_revision bigint;
begin
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
  if not found or v_actor is null or v_p.owner_id<>v_actor or v_p.status<>'draft' or v_p.archived_at is not null
    or v_p.current_version_id<>p_version_id or v_p.owner_epoch<>p_owner_epoch then
    raise exception 'candidate acceptance denied' using errcode='42501';
  end if;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
  if not found or v_v.revision<>p_expected_revision or v_v.submitted_at is not null then
    raise exception 'draft revision changed' using errcode='40001';
  end if;
  perform 1 from public.draft_edit_leases l where l.org_id=p_org_id and l.proposal_id=p_proposal_id and l.version_id=p_version_id
    and l.holder_id=v_actor and l.client_instance_id=p_client_instance_id and l.token_hash=decode(p_token_hash_hex,'hex')
    and l.fence=p_fence and l.owner_epoch=p_owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp() for update;
  if not found then raise exception 'editing lease required' using errcode='42501'; end if;
  select * into v_c from public.generation_candidates c where c.org_id=p_org_id and c.id=p_candidate_id and c.proposal_id=p_proposal_id and c.version_id=p_version_id for update;
  if not found or v_c.requested_by<>v_actor or v_c.state<>'pending' or v_c.base_revision<>v_v.revision
    or v_c.owner_epoch<>v_p.owner_epoch or v_c.context_fingerprint<>encode(extensions.digest(convert_to(private.generation_context(p_org_id,p_proposal_id,p_version_id)::text,'UTF8'),'sha256'),'hex') then
    raise exception 'candidate stale or unavailable' using errcode='40001';
  end if;
  select * into v_o from public.generation_operations g where g.org_id=p_org_id and g.id=v_c.operation_id for update;
  if v_o.status<>'succeeded' then raise exception 'candidate operation unavailable' using errcode='40001'; end if;

  if v_c.kind='regenerate_section' then
    update public.proposal_versions set
      proposal_document=private.merge_generation_document(v_v.proposal_document,v_c.document,v_c.section_key),
      document_gaps=(select coalesce(jsonb_agg(g.value),'[]'::jsonb) from (
        select value from jsonb_array_elements(coalesce(v_v.document_gaps,'[]'::jsonb)) where coalesce(value->>'field','')<>'section:'||v_c.section_key
        union all select value from jsonb_array_elements(coalesce(v_c.gaps,'[]'::jsonb))
      ) g),
      document_warnings=(select coalesce(jsonb_agg(distinct w.value),'[]'::jsonb) from (
        select value from jsonb_array_elements(coalesce(v_v.document_warnings,'[]'::jsonb))
        union all select value from jsonb_array_elements(coalesce(v_c.warnings,'[]'::jsonb))
      ) w),
      revision=revision+1,updated_at=clock_timestamp()
    where org_id=p_org_id and proposal_id=p_proposal_id and id=p_version_id returning revision into v_revision;
  else
    update public.proposal_versions set proposal_document=v_c.document,document_gaps=v_c.gaps,document_warnings=v_c.warnings,
      revision=revision+1,updated_at=clock_timestamp()
    where org_id=p_org_id and proposal_id=p_proposal_id and id=p_version_id returning revision into v_revision;
  end if;
  update public.generation_candidates set state='accepted',resolved_at=clock_timestamp() where id=v_c.id;
  update public.generation_candidates set state='stale',resolved_at=clock_timestamp()
    where org_id=p_org_id and proposal_id=p_proposal_id and version_id=p_version_id and id<>v_c.id and state='pending';
  update public.generation_operations set status='accepted',updated_at=clock_timestamp() where id=v_o.id;
  update public.generation_operations set status='stale',retryable=false,last_error_code='draft_changed_by_candidate_acceptance',completed_at=clock_timestamp(),updated_at=clock_timestamp()
    where org_id=p_org_id and proposal_id=p_proposal_id and version_id=p_version_id and id<>v_o.id and status in ('succeeded','queued');
  insert into public.proposal_contributors(org_id,proposal_id,user_id,first_contributed_at,last_contributed_at)
    values(p_org_id,p_proposal_id,v_actor,clock_timestamp(),clock_timestamp()) on conflict(org_id,proposal_id,user_id) do update set last_contributed_at=excluded.last_contributed_at;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id)
    values(p_org_id,v_actor,'generation.candidate_accepted','generation_candidate',v_c.id,jsonb_build_object('revision',v_revision,'kind',v_c.kind,'section_key',v_c.section_key),p_proposal_id,p_version_id,v_o.id);
  return v_revision;
end $$;

create or replace function public.list_proposal_version_history(p_org_id uuid,p_proposal_id uuid,p_limit integer default 100)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_result jsonb;
begin
  if v_actor is null or p_limit not between 1 and 100 or not private.can_read_proposal(p_org_id,p_proposal_id) then raise exception 'proposal history unavailable' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'versionId',h.id,'versionNo',h.version_no,'revision',h.revision,'current',h.is_current,
    'status',case when h.submitted_at is null then case when h.is_current then 'draft' else 'historical' end else coalesce(h.decision,p.status::text) end,
    'submittedAt',h.submitted_at,'snapshotHash',case when h.snapshot_hash is null then null else encode(h.snapshot_hash,'hex') end,
    'reviewer',case when h.reviewer_id is null then null else coalesce(nullif(h.reviewer_name,''),'Workspace reviewer') end,
    'decision',h.decision_json,'artifact',h.artifact_json
  ) order by h.version_no desc),'[]'::jsonb) into v_result
  from (
    select v.id,v.version_no,v.revision,v.submitted_at,v.snapshot_hash,p.current_version_id=v.id as is_current,
      d.decision,
      case when d.id is null then null else jsonb_build_object('value',d.decision,'reason',d.reason,'approvalNote',d.approval_note,'createdAt',d.created_at,'reviewerId',d.actor_id) end as decision_json,
      assign.reviewer_id,pr.full_name as reviewer_name,
      case when a.id is null then null else jsonb_build_object('id',a.id,'status',a.state,'byteSize',a.byte_size,'pdfSha256',encode(a.pdf_sha256,'hex'),'rendererVersion',a.renderer_version,'createdAt',a.created_at) end as artifact_json
    from public.proposals p
    join public.proposal_versions v on v.org_id=p.org_id and v.proposal_id=p.id
    left join public.approval_decisions d on d.org_id=v.org_id and d.proposal_id=v.proposal_id and d.version_id=v.id
    left join lateral (select x.reviewer_id from public.proposal_review_assignments x where x.org_id=v.org_id and x.proposal_id=v.proposal_id and x.version_id=v.id order by x.assignment_no desc limit 1) assign on true
    left join public.profiles pr on pr.id=assign.reviewer_id
    left join lateral (select x.* from public.proposal_pdf_artifacts x where x.org_id=v.org_id and x.proposal_id=v.proposal_id and x.version_id=v.id order by x.created_at desc limit 1) a on true
    where p.org_id=p_org_id and p.id=p_proposal_id and v.submitted_at is not null
    order by v.version_no desc limit p_limit
  ) h
  cross join public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id;
  return v_result;
end $$;

create function public.list_review_reassignment_candidates(p_org_id uuid,p_proposal_id uuid)
returns table(user_id uuid,full_name text,role public.membership_role)
language plpgsql stable security definer set search_path='' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;
begin
  if v_actor is null or not private.is_active_member(p_org_id) or private.current_role(p_org_id) not in ('owner','admin') then
    raise exception 'review reassignment unavailable' using errcode='42501';
  end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id;
  if v_p.id is null or v_p.status<>'in_review' or v_p.archived_at is not null or exists(select 1 from public.approval_decisions d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=v_p.current_version_id) then
    raise exception 'review reassignment unavailable' using errcode='40001';
  end if;
  return query select m.user_id,coalesce(nullif(pr.full_name,''),'Workspace reviewer')::text,m.role
    from public.memberships m join public.profiles pr on pr.id=m.user_id
    where m.org_id=p_org_id and m.status='active' and m.role in ('owner','manager')
      and m.user_id<>v_p.created_by and m.user_id<>v_p.owner_id
      and not exists(select 1 from public.proposal_contributors c where c.org_id=p_org_id and c.proposal_id=p_proposal_id and c.user_id=m.user_id)
    order by coalesce(nullif(pr.full_name,''),'Workspace reviewer'),m.user_id;
end $$;

revoke all on function public.accept_generation_candidate(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint,bigint),public.list_proposal_version_history(uuid,uuid,integer),public.list_review_reassignment_candidates(uuid,uuid) from public,anon;
grant execute on function public.accept_generation_candidate(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint,bigint),public.list_proposal_version_history(uuid,uuid,integer),public.list_review_reassignment_candidates(uuid,uuid) to authenticated;
