-- A salesperson can reuse only a client they created or one attached to a
-- proposal they own. Managers and workspace administrators can use any active
-- organization client. This guard applies inside the RPC, not only in the UI.
create or replace function public.create_proposal(p_org_id uuid,p_client_id uuid,p_title text,p_intake jsonb,p_commercial jsonb)
returns table(proposal_id uuid,version_id uuid) language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id(); v_proposal uuid:=extensions.gen_random_uuid(); v_version uuid:=extensions.gen_random_uuid();
begin
  if v_actor is null or not private.is_active_member(p_org_id) then raise exception 'forbidden' using errcode='42501'; end if;
  if char_length(btrim(p_title)) not between 2 and 180 or not private.is_valid_draft_payload(p_intake,p_commercial) then raise exception 'invalid proposal details' using errcode='22023'; end if;
  if not exists(select 1 from public.clients c where c.org_id=p_org_id and c.id=p_client_id and c.archived_at is null
    and (private.current_role(p_org_id) in ('owner','admin','manager') or c.created_by=v_actor or exists(
      select 1 from public.proposals prior where prior.org_id=c.org_id and prior.client_id=c.id and prior.owner_id=v_actor
    ))) then raise exception 'client unavailable' using errcode='P0002'; end if;
  insert into public.proposals(org_id,id,client_id,title,owner_id,created_by,current_version_id) values(p_org_id,v_proposal,p_client_id,btrim(p_title),v_actor,v_actor,v_version);
  insert into public.proposal_versions(org_id,proposal_id,id,version_no,revision,intake,commercial,created_by) values(p_org_id,v_proposal,v_version,1,0,p_intake,p_commercial,v_actor);
  insert into public.proposal_contributors(org_id,proposal_id,user_id) values(p_org_id,v_proposal,v_actor);
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id) values(p_org_id,v_actor,'PROPOSAL_CREATED','proposal',v_proposal);
  return query select v_proposal,v_version;
end $$;
revoke all on function public.create_proposal(uuid,uuid,text,jsonb,jsonb) from public,anon;
grant execute on function public.create_proposal(uuid,uuid,text,jsonb,jsonb) to authenticated;
