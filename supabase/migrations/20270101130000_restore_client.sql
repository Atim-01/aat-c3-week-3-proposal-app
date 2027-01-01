-- Restore an archived client record in place. Linked proposals, snapshots and audit history stay intact.
create function public.restore_client(p_org_id uuid, p_client_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := private.current_verified_user_id();
begin
  if v_actor is null or not private.is_active_member(p_org_id) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.clients c
    set archived_at = null, updated_at = clock_timestamp()
    where c.org_id = p_org_id
      and c.id = p_client_id
      and c.archived_at is not null
      and (c.created_by = v_actor or private.current_role(p_org_id) in ('owner', 'admin', 'manager'));
  if not found then
    raise exception 'client unavailable or not authorized' using errcode = '42501';
  end if;
  insert into public.audit_events(org_id, actor_id, action, resource_type, resource_id)
    values (p_org_id, v_actor, 'CLIENT_RESTORED', 'client', p_client_id);
end $$;

revoke all on function public.restore_client(uuid, uuid) from public, anon;
grant execute on function public.restore_client(uuid, uuid) to authenticated;
