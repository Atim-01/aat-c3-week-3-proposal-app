-- Client directory management follows workspace roles and the client's creator.
drop policy if exists clients_read_member on public.clients;
create policy clients_read_member on public.clients for select to authenticated
using (private.is_active_member(org_id) and (private.current_role(org_id) in ('owner','admin','manager') or created_by=(select auth.uid()) or exists (
  select 1 from public.proposals p where p.org_id=clients.org_id and p.client_id=clients.id and p.owner_id=(select auth.uid())
)));

create function public.update_client(p_org_id uuid,p_client_id uuid,p_company_name text,p_contact_name text,p_contact_email text,p_industry text default '')
returns void language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();
begin
  if v_actor is null or not private.is_active_member(p_org_id) or char_length(btrim(p_company_name)) not between 2 and 160
    or char_length(btrim(p_contact_name)) not between 1 and 120 or char_length(coalesce(p_industry,''))>120
    or (coalesce(p_contact_email,'')<>'' and lower(btrim(p_contact_email)) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then raise exception 'forbidden or invalid client details' using errcode='22023'; end if;
  update public.clients c set company_name=btrim(p_company_name),contact_name=btrim(p_contact_name),contact_email=lower(btrim(coalesce(p_contact_email,''))),industry=btrim(coalesce(p_industry,'')),updated_at=clock_timestamp()
    where c.org_id=p_org_id and c.id=p_client_id and c.archived_at is null and (c.created_by=v_actor or private.current_role(p_org_id) in ('owner','admin','manager'));
  if not found then raise exception 'client unavailable or not authorized' using errcode='42501'; end if;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id) values(p_org_id,v_actor,'CLIENT_UPDATED','client',p_client_id);
end $$;

create function public.archive_client(p_org_id uuid,p_client_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();
begin
  if v_actor is null or not private.is_active_member(p_org_id) then raise exception 'forbidden' using errcode='42501'; end if;
  update public.clients c set archived_at=clock_timestamp(),updated_at=clock_timestamp()
    where c.org_id=p_org_id and c.id=p_client_id and c.archived_at is null and (c.created_by=v_actor or private.current_role(p_org_id) in ('owner','admin','manager'));
  if not found then raise exception 'client unavailable or not authorized' using errcode='42501'; end if;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id) values(p_org_id,v_actor,'CLIENT_ARCHIVED','client',p_client_id);
end $$;
revoke all on function public.update_client(uuid,uuid,text,text,text,text),public.archive_client(uuid,uuid) from public,anon;
grant execute on function public.update_client(uuid,uuid,text,text,text,text),public.archive_client(uuid,uuid) to authenticated;
