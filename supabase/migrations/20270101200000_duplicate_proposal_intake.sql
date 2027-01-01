-- Duplicate a readable proposal into a new independent draft.
-- Only the committed intake and verified commercial values are copied.
-- Generated sections, supporting files, review, approval and delivery stay on the source.
create function public.duplicate_proposal_intake(p_org_id uuid, p_source_proposal_id uuid, p_title text default null)
returns table(proposal_id uuid, version_id uuid)
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.current_verified_user_id();
  v_source public.proposals%rowtype;
  v_version public.proposal_versions%rowtype;
  v_title text;
  v_proposal uuid := extensions.gen_random_uuid();
  v_new_version uuid := extensions.gen_random_uuid();
begin
  if v_actor is null or not private.is_active_member(p_org_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select * into v_source
  from public.proposals
  where org_id = p_org_id and id = p_source_proposal_id
  for update;
  if not found
    or not (
      private.current_role(p_org_id) in ('owner', 'admin', 'manager')
      or v_source.owner_id = v_actor
      or v_source.created_by = v_actor
    ) then
    raise exception 'proposal unavailable' using errcode = 'P0002';
  end if;

  select * into v_version
  from public.proposal_versions
  where proposal_versions.org_id = p_org_id
    and proposal_versions.proposal_id = v_source.id
    and proposal_versions.id = v_source.current_version_id
  for update;
  if not found then
    raise exception 'proposal unavailable' using errcode = 'P0002';
  end if;

  if nullif(btrim(coalesce(p_title, '')), '') is null then
    if char_length(v_source.title || ' (copy)') <= 180 then
      v_title := v_source.title || ' (copy)';
    else
      v_title := btrim(left(v_source.title, 173)) || ' (copy)';
    end if;
  else
    v_title := btrim(p_title);
  end if;
  if char_length(v_title) not between 2 and 180
    or not private.is_valid_draft_payload(v_version.intake, v_version.commercial) then
    raise exception 'invalid proposal details' using errcode = '22023';
  end if;

  if not exists(
    select 1 from public.clients c
    where c.org_id = p_org_id and c.id = v_source.client_id and c.archived_at is null
      and (
        private.current_role(p_org_id) in ('owner', 'admin', 'manager')
        or c.created_by = v_actor
        or exists(
          select 1 from public.proposals prior
          where prior.org_id = c.org_id and prior.client_id = c.id and prior.owner_id = v_actor
        )
      )
  ) then
    raise exception 'client unavailable' using errcode = 'P0002';
  end if;

  insert into public.proposals(org_id, id, client_id, title, owner_id, created_by, current_version_id)
  values (p_org_id, v_proposal, v_source.client_id, v_title, v_actor, v_actor, v_new_version);
  insert into public.proposal_versions(org_id, proposal_id, id, version_no, revision, intake, commercial, created_by)
  values (p_org_id, v_proposal, v_new_version, 1, 0, v_version.intake, v_version.commercial, v_actor);
  insert into public.proposal_contributors(org_id, proposal_id, user_id)
  values (p_org_id, v_proposal, v_actor);
  insert into public.audit_events(org_id, actor_id, action, resource_type, resource_id, metadata)
  values (
    p_org_id,
    v_actor,
    'PROPOSAL_INTAKE_DUPLICATED',
    'proposal',
    v_proposal,
    jsonb_build_object('sourceProposalId', v_source.id, 'sourceVersionId', v_version.id)
  );
  return query select v_proposal, v_new_version;
end $$;

revoke all on function public.duplicate_proposal_intake(uuid, uuid, text) from public, anon;
grant execute on function public.duplicate_proposal_intake(uuid, uuid, text) to authenticated;
comment on function public.duplicate_proposal_intake(uuid, uuid, text) is
  'Creates a new draft owned by the caller from a readable proposal intake and commercial values. Does not copy generated content, files, review or delivery.';
