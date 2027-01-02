-- Keep Investment and Terms on the same selected-version record as other
-- sections after intake pricing is saved and the canonical text is refreshed.

create or replace function public.refresh_canonical_proposal_sections(
  p_org_id uuid, p_proposal_id uuid, p_version_id uuid, p_client_instance_id uuid, p_token_hash_hex text, p_fence bigint, p_owner_epoch bigint, p_expected_revision bigint,
  p_timeline text, p_investment text, p_terms text
) returns bigint language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := private.current_verified_user_id(); v_v public.proposal_versions%rowtype; v_doc jsonb; v_revision bigint; v_next integer; v_selected integer;
begin
  perform private.require_draft_lease(p_org_id,p_proposal_id,p_version_id,p_client_instance_id,p_token_hash_hex,p_fence,p_owner_epoch);
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
  if v_v.revision<>p_expected_revision then raise exception 'draft revision changed' using errcode='40001'; end if;
  if char_length(coalesce(p_timeline,''))>8000 or char_length(coalesce(p_investment,''))>8000 or char_length(coalesce(p_terms,''))>8000 then
    raise exception 'canonical section text is too long' using errcode='22023';
  end if;
  if v_v.commercial->>'kind' in ('fixed','range') and position(coalesce(v_v.commercial->>'currency','') in coalesce(p_investment,'')) = 0 then
    raise exception 'canonical investment text does not match the saved currency' using errcode='22023';
  end if;
  v_doc := coalesce(v_v.proposal_document,'{"schemaVersion":"proposal-v1","sections":[]}'::jsonb);
  if nullif(btrim(p_timeline),'') is not null then v_doc := private.upsert_canonical_section(v_doc,'timeline',p_timeline); end if;
  if nullif(btrim(p_investment),'') is not null then v_doc := private.upsert_canonical_section(v_doc,'investment',p_investment); end if;
  if nullif(btrim(p_terms),'') is not null then v_doc := private.upsert_canonical_section(v_doc,'terms',p_terms); end if;
  update public.proposal_versions set proposal_document=v_doc, revision=revision+1, updated_at=clock_timestamp()
    where org_id=p_org_id and proposal_id=p_proposal_id and id=p_version_id returning revision into v_revision;
  if nullif(btrim(p_timeline),'') is not null and not exists(select 1 from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='timeline' and body=p_timeline) then
    select coalesce(max(version_no),0)+1 into v_next from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='timeline';
    insert into public.proposal_section_versions(org_id,proposal_id,version_id,section_key,version_no,body,origin,created_by)
      values (p_org_id,p_proposal_id,p_version_id,'timeline', case when exists(select 1 from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='timeline' and version_no=1) then v_next else 1 end, p_timeline, 'confirmed', v_actor);
  end if;
  if nullif(btrim(p_investment),'') is not null and not exists(select 1 from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='investment' and body=p_investment) then
    select coalesce(max(version_no),0)+1 into v_next from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='investment';
    insert into public.proposal_section_versions(org_id,proposal_id,version_id,section_key,version_no,body,origin,created_by)
      values (p_org_id,p_proposal_id,p_version_id,'investment', case when exists(select 1 from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='investment' and version_no=1) then v_next else 1 end, p_investment, 'confirmed', v_actor);
  end if;
  if nullif(btrim(p_terms),'') is not null and not exists(select 1 from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='terms' and body=p_terms) then
    select coalesce(max(version_no),0)+1 into v_next from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='terms';
    insert into public.proposal_section_versions(org_id,proposal_id,version_id,section_key,version_no,body,origin,created_by)
      values (p_org_id,p_proposal_id,p_version_id,'terms', case when exists(select 1 from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='terms' and version_no=1) then v_next else 1 end, p_terms, 'confirmed', v_actor);
  end if;
  if nullif(btrim(p_investment),'') is not null then
    select version_no into v_selected from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='investment' and body=p_investment order by version_no desc limit 1;
    if v_selected is not null then
      insert into public.proposal_section_selections(org_id,proposal_id,version_id,section_key,selected_version_no,selected_by,selected_at)
      values (p_org_id,p_proposal_id,p_version_id,'investment',v_selected,v_actor,clock_timestamp())
      on conflict (org_id, version_id, section_key) do update set selected_version_no=excluded.selected_version_no, selected_by=excluded.selected_by, selected_at=excluded.selected_at;
    end if;
  end if;
  if nullif(btrim(p_terms),'') is not null then
    select version_no into v_selected from public.proposal_section_versions where org_id=p_org_id and version_id=p_version_id and section_key='terms' and body=p_terms order by version_no desc limit 1;
    if v_selected is not null then
      insert into public.proposal_section_selections(org_id,proposal_id,version_id,section_key,selected_version_no,selected_by,selected_at)
      values (p_org_id,p_proposal_id,p_version_id,'terms',v_selected,v_actor,clock_timestamp())
      on conflict (org_id, version_id, section_key) do update set selected_version_no=excluded.selected_version_no, selected_by=excluded.selected_by, selected_at=excluded.selected_at;
    end if;
  end if;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id)
    values (p_org_id,v_actor,'proposal.canonical_sections_refreshed','proposal_version',p_version_id,jsonb_build_object('revision',v_revision),p_proposal_id,p_version_id);
  return v_revision;
end $$;
