-- Section-by-section review. Decisions stay private drafts of the current assignment until the
-- reviewer finalises the whole version, when they are copied into the append-only decision record.
create table public.proposal_section_reviews (
  org_id uuid not null,
  proposal_id uuid not null,
  version_id uuid not null,
  assignment_id uuid not null,
  section_key text not null check (section_key in ('executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps')),
  decision text not null check (decision in ('accepted','changes_requested')),
  feedback text not null default '' check (char_length(feedback) <= 1000),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (assignment_id, section_key),
  foreign key (org_id, proposal_id, version_id, assignment_id) references public.proposal_review_assignments(org_id, proposal_id, version_id, id) on delete restrict,
  constraint section_review_feedback_required check ((decision='accepted' and feedback='') or (decision='changes_requested' and char_length(btrim(feedback)) >= 8))
);
alter table public.proposal_section_reviews enable row level security;
-- No direct access: drafts are read and written only through the reviewer-checked functions below.
revoke all on public.proposal_section_reviews from public, anon, authenticated, service_role;

alter table public.approval_decisions
  add column section_reviews jsonb not null default '[]'::jsonb check (jsonb_typeof(section_reviews)='array');

create function private.section_reviews_json(p_assignment_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('section',r.section_key,'decision',r.decision,'feedback',r.feedback)
    order by array_position(array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps'],r.section_key)),'[]'::jsonb)
  from public.proposal_section_reviews r where r.assignment_id=p_assignment_id
$$;
revoke all on function private.section_reviews_json(uuid) from public, anon, authenticated;

create function public.save_section_review(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_expected_hash_hex text,p_section_key text,p_decision text,p_feedback text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_assignment public.proposal_review_assignments%rowtype;
begin
  if v_actor is null then raise exception 'section review denied' using errcode='42501'; end if;
  -- Same lock order as decide_proposal_review, so a draft cannot be saved after the review is finalised.
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
  if not found or private.current_role(p_org_id) not in ('owner','manager') then raise exception 'section review denied' using errcode='42501'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
  select * into v_assignment from public.proposal_review_assignments a where a.org_id=p_org_id and a.proposal_id=p_proposal_id and a.version_id=p_version_id order by a.assignment_no desc limit 1;
  if v_p.id is null or v_assignment.id is null or v_assignment.reviewer_id<>v_actor or v_p.created_by=v_actor or v_p.owner_id=v_actor or exists(select 1 from public.proposal_contributors c where c.org_id=p_org_id and c.proposal_id=p_proposal_id and c.user_id=v_actor) then raise exception 'section review denied' using errcode='42501'; end if;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id;
  if v_p.status<>'in_review' or v_p.archived_at is not null or v_p.current_version_id<>p_version_id or encode(v_v.snapshot_hash,'hex') is distinct from p_expected_hash_hex then raise exception 'review version is stale or unavailable' using errcode='40001'; end if;
  insert into public.proposal_section_reviews(org_id,proposal_id,version_id,assignment_id,section_key,decision,feedback)
    values(p_org_id,p_proposal_id,p_version_id,v_assignment.id,p_section_key,p_decision,case when p_decision='accepted' then '' else btrim(coalesce(p_feedback,'')) end)
    on conflict(assignment_id,section_key) do update set decision=excluded.decision,feedback=excluded.feedback,updated_at=clock_timestamp();
  return private.section_reviews_json(v_assignment.id);
end $$;
revoke all on function public.save_section_review(uuid,uuid,uuid,text,text,text,text) from public, anon;
grant execute on function public.save_section_review(uuid,uuid,uuid,text,text,text,text) to authenticated;

-- Adds the section decisions to the final record. Independence, hash and single-decision checks are unchanged.
create or replace function public.decide_proposal_review(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_expected_hash_hex text,p_decision text,p_reason text,p_approval_note text,p_request_key uuid)
returns table(decision_id uuid,proposal_status public.proposal_status,idempotent boolean)
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_assignment public.proposal_review_assignments%rowtype;v_existing public.approval_decisions%rowtype;v_at timestamptz:=clock_timestamp();v_status public.proposal_status;v_sections jsonb;v_flagged text;v_reason text:=coalesce(p_reason,'');
begin
  if v_actor is null or p_decision not in ('approved','changes_requested','rejected') or p_expected_hash_hex !~ '^[0-9a-f]{64}$' or char_length(coalesce(p_reason,''))>2000 or char_length(coalesce(p_approval_note,''))>1000 then raise exception 'invalid review decision' using errcode='22023'; end if;
  if p_decision<>'approved' and coalesce(p_approval_note,'')<>'' then raise exception 'approval note is only valid for approval' using errcode='22023'; end if;
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
  if not found or v_p.archived_at is not null or v_p.current_version_id<>p_version_id then raise exception 'review version is stale or unavailable' using errcode='40001'; end if;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
  select * into v_assignment from public.proposal_review_assignments a where a.org_id=p_org_id and a.proposal_id=p_proposal_id and a.version_id=p_version_id order by a.assignment_no desc limit 1;
  v_sections:=private.section_reviews_json(v_assignment.id);
  select string_agg(replace(s->>'section','_',' '),', ' order by n) into v_flagged from jsonb_array_elements(v_sections) with ordinality e(s,n) where s->>'decision'='changes_requested';
  -- Section feedback is enough on its own; the overall reason then names the sections that need changes.
  if p_decision='changes_requested' and btrim(v_reason)='' and v_flagged is not null then v_reason:='Changes requested in: '||v_flagged||'.'; end if;
  if p_decision in ('changes_requested','rejected') and char_length(btrim(v_reason))<8 then raise exception 'provide a meaningful bounded reason' using errcode='22023'; end if;
  select * into v_existing from public.approval_decisions d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id;
  if found then
    if v_existing.actor_id=v_actor and v_existing.request_key=p_request_key and v_existing.decision=p_decision and v_existing.reason=v_reason and v_existing.approval_note=coalesce(p_approval_note,'') and v_existing.content_hash=decode(p_expected_hash_hex,'hex') then return query select v_existing.id,v_p.status,true; return; end if;
    raise exception 'a decision already exists for this submitted version' using errcode='23505';
  end if;
  if v_p.status<>'in_review' or v_v.submitted_at is null or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot) or encode(v_v.snapshot_hash,'hex')<>p_expected_hash_hex then raise exception 'review version changed or hash did not match' using errcode='40001'; end if;
  if v_assignment.id is null or v_assignment.reviewer_id<>v_actor or private.current_role(p_org_id) not in ('owner','manager') or v_p.created_by=v_actor or v_p.owner_id=v_actor or exists(select 1 from public.proposal_contributors c where c.org_id=p_org_id and c.proposal_id=p_proposal_id and c.user_id=v_actor) then raise exception 'review decision denied by independence or assignment policy' using errcode='42501'; end if;
  if p_decision='approved' and v_flagged is not null then raise exception 'sections still have requested changes' using errcode='P0001'; end if;
  insert into public.approval_decisions(org_id,proposal_id,version_id,assignment_id,actor_id,decision,content_hash,request_key,reason,approval_note,section_reviews)
    values(p_org_id,p_proposal_id,p_version_id,v_assignment.id,v_actor,p_decision,decode(p_expected_hash_hex,'hex'),p_request_key,v_reason,coalesce(p_approval_note,''),v_sections) returning id into decision_id;
  v_status:=p_decision::public.proposal_status;
  perform set_config('proposal.lifecycle_transition','decision',true);
  update public.proposals set status=v_status,updated_at=v_at where org_id=p_org_id and id=p_proposal_id;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id)
    values(p_org_id,v_actor,'proposal.review_decided','approval_decision',decision_id,jsonb_build_object('decision',p_decision,'reason',v_reason,'sections',(select coalesce(jsonb_object_agg(s->>'section',s->>'decision'),'{}'::jsonb) from jsonb_array_elements(v_sections) s),'content_hash',p_expected_hash_hex,'request_key',p_request_key),p_proposal_id,p_version_id,p_request_key);
  proposal_status:=v_status; idempotent:=false; return next;
end $$;

-- Only the assigned reviewer receives the unfinished section decisions.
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
  return jsonb_build_object('proposal',jsonb_build_object('id',v_p.id,'title',v_p.title,'status',v_p.status,'currentVersionId',v_p.current_version_id,'archived',v_p.archived_at is not null),'version',jsonb_build_object('id',v_v.id,'versionNo',v_v.version_no,'revision',v_v.revision,'snapshotHash',encode(v_v.snapshot_hash,'hex'),'submittedAt',v_v.submitted_at,'snapshot',v_v.frozen_snapshot),'assignment',case when v_assignment.id is null then null else jsonb_build_object('id',v_assignment.id,'reviewerId',v_assignment.reviewer_id,'assignedAt',v_assignment.assigned_at,'reason',v_assignment.reason) end,'decision',case when v_decision.id is null then null else jsonb_build_object('id',v_decision.id,'decision',v_decision.decision,'actorId',v_decision.actor_id,'reason',v_decision.reason,'approvalNote',v_decision.approval_note,'createdAt',v_decision.created_at,'contentHash',encode(v_decision.content_hash,'hex')) end,'artifact',case when v_artifact.id is null then null else jsonb_build_object('id',v_artifact.id,'status',v_artifact.state,'byteSize',v_artifact.byte_size,'pdfSha256',encode(v_artifact.pdf_sha256,'hex'),'rendererVersion',v_artifact.renderer_version,'createdAt',v_artifact.created_at) end,'canDecide',v_can_decide,'sectionReviews',case when v_can_decide then private.section_reviews_json(v_assignment.id) else '[]'::jsonb end,'role',v_actor_role);
end $$;

-- Finalised section decisions appear with the version decision.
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
      case when d.id is null then null else jsonb_build_object('value',d.decision,'reason',d.reason,'approvalNote',d.approval_note,'createdAt',d.created_at,'reviewerId',d.actor_id,'sectionReviews',d.section_reviews) end as decision_json,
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
