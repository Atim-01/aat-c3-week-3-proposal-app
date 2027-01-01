-- A bearer invitation token may reveal only the minimum summary needed to
-- continue onboarding. Membership assignment remains in accept_invitation().
create function public.preview_invitation(p_token text)
returns table (
  workspace_name text,
  requested_role text,
  inviter_name text,
  intended_email text,
  expires_at timestamptz
)
language sql stable security definer set search_path = ''
as $$
  select o.display_name,
         i.requested_role::text,
         coalesce(nullif(p.full_name, ''), 'A workspace administrator'),
         i.email_normalized,
         i.expires_at
    from public.invitations as i
    join public.organizations as o on o.id = i.org_id and o.state = 'active'
    left join public.profiles as p on p.id = i.invited_by
   where p_token is not null
     and char_length(p_token) between 32 and 128
     and i.token_hash = extensions.digest(convert_to(p_token, 'UTF8'), 'sha256')
     and i.accepted_at is null
     and i.revoked_at is null
     and i.expires_at > now()
   limit 1;
$$;

revoke all on function public.preview_invitation(text) from public;
grant execute on function public.preview_invitation(text) to anon, authenticated;
