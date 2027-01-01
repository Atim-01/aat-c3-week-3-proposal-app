-- Invitation email submission metadata and retained history. This migration is
-- additive; it must be applied only after verifying the intended local project.
create or replace function public.create_invitation(p_org_id uuid, p_email text, p_role public.membership_role, p_token_hash text)
returns table (invitation_id uuid, expires_at timestamptz)
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := private.current_verified_user_id();
  v_actor_role public.membership_role;
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_id uuid;
  v_expiry timestamptz := now() + interval '7 days';
begin
  if v_actor is null then raise exception using errcode = '42501', message = 'VERIFIED_EMAIL_REQUIRED'; end if;
  perform 1 from public.organizations as o where o.id = p_org_id and o.state = 'active' for update;
  if not found then raise exception using errcode = '42501', message = 'WORKSPACE_UNAVAILABLE'; end if;
  v_actor_role := private.current_role(p_org_id);
  if v_actor_role is null or v_actor_role not in ('owner', 'admin') then raise exception using errcode = '42501', message = 'FORBIDDEN'; end if;
  if p_role = 'owner' or (p_role = 'admin' and v_actor_role <> 'owner') then
    raise exception using errcode = '42501', message = 'ROLE_ASSIGNMENT_FORBIDDEN';
  end if;
  if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' or char_length(v_email) > 320 then
    raise exception using errcode = '22023', message = 'INVALID_EMAIL';
  end if;
  if exists (
    select 1 from public.memberships as m
    join auth.users as u on u.id = m.user_id
    where m.org_id = p_org_id and m.status = 'active' and lower(u.email) = v_email
  ) then raise exception using errcode = 'P0001', message = 'MEMBER_ALREADY_ACTIVE'; end if;
  if p_token_hash !~ '^[a-f0-9]{64}$' then raise exception using errcode = '22023', message = 'INVALID_INVITATION_TOKEN'; end if;
  update public.invitations as i set revoked_at = now()
    where i.org_id = p_org_id and i.email_normalized = v_email
      and i.accepted_at is null and i.revoked_at is null and i.expires_at <= now();
  insert into public.invitations (org_id, email_normalized, requested_role, token_hash, invited_by, expires_at)
    values (p_org_id, v_email, p_role, decode(p_token_hash, 'hex'), v_actor, v_expiry)
    returning id into v_id;
  insert into public.audit_events (org_id, actor_id, action, resource_type, resource_id, metadata)
    values (p_org_id, v_actor, 'INVITATION_CREATED', 'invitation', v_id, jsonb_build_object('role', p_role));
  return query select v_id, v_expiry;
end;
$$;
revoke all on function public.create_invitation(uuid, text, public.membership_role, text) from public, anon;
grant execute on function public.create_invitation(uuid, text, public.membership_role, text) to authenticated;

alter table public.invitations
  add column email_status text not null default 'not_sent'
    check (email_status in ('not_sent', 'accepted', 'failed', 'unknown')),
  add column email_provider_message_id text,
  add column email_status_updated_at timestamptz not null default now();

create function public.list_invitation_history(p_org_id uuid)
returns table (
  invitation_id uuid,
  email text,
  role public.membership_role,
  invited_by uuid,
  expires_at timestamptz,
  created_at timestamptz,
  accepted_at timestamptz,
  revoked_at timestamptz,
  status text,
  email_status text
)
language sql stable security definer set search_path = ''
as $$
  select i.id, i.email_normalized, i.requested_role, i.invited_by,
         i.expires_at, i.created_at, i.accepted_at, i.revoked_at,
         case when i.accepted_at is not null then 'accepted'
              when i.expires_at <= now() then 'expired'
              when i.revoked_at is not null then 'revoked'
              else 'pending' end,
         i.email_status
    from public.invitations as i
   where i.org_id = p_org_id and private.can_manage_org(p_org_id)
   order by i.created_at desc, i.id desc;
$$;
revoke all on function public.list_invitation_history(uuid) from public, anon;
grant execute on function public.list_invitation_history(uuid) to authenticated;

create function public.get_invitation_email_context(p_org_id uuid, p_invitation_id uuid)
returns table (email text, role public.membership_role, workspace_name text, inviter_name text, expires_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if private.current_verified_user_id() is null or not private.can_manage_org(p_org_id) then
    raise exception using errcode = '42501', message = 'FORBIDDEN';
  end if;
  return query
    select i.email_normalized, i.requested_role, o.display_name,
           coalesce(nullif(p.full_name, ''), 'A workspace administrator'), i.expires_at
      from public.invitations i
      join public.organizations o on o.id = i.org_id
      left join public.profiles p on p.id = i.invited_by
     where i.org_id = p_org_id and i.id = p_invitation_id
       and i.accepted_at is null and i.revoked_at is null and i.expires_at > now();
end;
$$;
revoke all on function public.get_invitation_email_context(uuid, uuid) from public, anon;
grant execute on function public.get_invitation_email_context(uuid, uuid) to authenticated;

create function public.record_invitation_email_status(
  p_org_id uuid, p_invitation_id uuid, p_status text, p_provider_message_id text default null
)
returns void language plpgsql security definer set search_path = ''
as $$
declare v_actor uuid := private.current_verified_user_id();
begin
  if v_actor is null or not private.can_manage_org(p_org_id) then
    raise exception using errcode = '42501', message = 'FORBIDDEN';
  end if;
  if p_status not in ('accepted', 'failed', 'unknown') then
    raise exception using errcode = '22023', message = 'INVALID_EMAIL_STATUS';
  end if;
  update public.invitations
     set email_status = p_status,
         email_provider_message_id = case when p_status = 'accepted' then left(p_provider_message_id, 200) else null end,
         email_status_updated_at = now()
   where org_id = p_org_id and id = p_invitation_id
     and accepted_at is null and revoked_at is null and expires_at > now();
  if not found then raise exception using errcode = 'P0001', message = 'INVITATION_UNAVAILABLE'; end if;
  insert into public.audit_events (org_id, actor_id, action, resource_type, resource_id, metadata)
    values (p_org_id, v_actor, 'INVITATION_EMAIL_' || upper(p_status), 'invitation', p_invitation_id,
            jsonb_build_object('provider_message_id_present', p_provider_message_id is not null));
end;
$$;
revoke all on function public.record_invitation_email_status(uuid, uuid, text, text) from public, anon;
grant execute on function public.record_invitation_email_status(uuid, uuid, text, text) to authenticated;

create function public.reissue_invitation(p_org_id uuid, p_invitation_id uuid, p_token_hash text)
returns table (invitation_id uuid, email text, role public.membership_role, expires_at timestamptz)
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := private.current_verified_user_id();
  v_old public.invitations%rowtype;
  v_new_id uuid;
  v_expires timestamptz := now() + interval '7 days';
begin
  if v_actor is null then raise exception using errcode = '42501', message = 'VERIFIED_EMAIL_REQUIRED'; end if;
  perform 1 from public.organizations o where o.id = p_org_id and o.state = 'active' for update;
  if not found or not private.can_manage_org(p_org_id) then raise exception using errcode = '42501', message = 'FORBIDDEN'; end if;
  if p_token_hash !~ '^[a-f0-9]{64}$' then raise exception using errcode = '22023', message = 'INVALID_INVITATION_TOKEN'; end if;
  select i.* into v_old from public.invitations i
   where i.org_id = p_org_id and i.id = p_invitation_id
     and i.accepted_at is null and i.revoked_at is null
   for update;
  if not found then raise exception using errcode = 'P0001', message = 'INVITATION_UNAVAILABLE'; end if;
  if v_old.requested_role = 'admin' and private.current_role(p_org_id) <> 'owner' then
    raise exception using errcode = '42501', message = 'ROLE_ASSIGNMENT_FORBIDDEN';
  end if;
  update public.invitations set revoked_at = now() where id = v_old.id;
  insert into public.invitations (org_id, email_normalized, requested_role, token_hash, invited_by, expires_at)
    values (p_org_id, v_old.email_normalized, v_old.requested_role, decode(p_token_hash, 'hex'), v_actor, v_expires)
    returning id into v_new_id;
  insert into public.audit_events (org_id, actor_id, action, resource_type, resource_id, metadata)
    values (p_org_id, v_actor, 'INVITATION_REISSUED', 'invitation', v_new_id,
            jsonb_build_object('prior_invitation_id', v_old.id, 'role', v_old.requested_role));
  return query select v_new_id, v_old.email_normalized, v_old.requested_role, v_expires;
end;
$$;
revoke all on function public.reissue_invitation(uuid, uuid, text) from public, anon;
grant execute on function public.reissue_invitation(uuid, uuid, text) to authenticated;
