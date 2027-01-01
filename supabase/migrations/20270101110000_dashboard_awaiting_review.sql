-- Correct dashboard awaiting-review counts without adding a proposals.reviewer_id
-- column. Assigned independent review remains on proposal_review_assignments.

create or replace function public.get_dashboard_stats(p_org_id uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  v_actor uuid := private.current_verified_user_id();
  v_role public.membership_role;
  v_stats jsonb;
  v_awaiting bigint := 0;
begin
  if v_actor is null then
    raise exception using errcode = '42501', message = 'VERIFIED_EMAIL_REQUIRED';
  end if;

  if not private.is_active_member(p_org_id) then
    raise exception using errcode = '42501', message = 'FORBIDDEN';
  end if;

  v_role := private.current_role(p_org_id);

  if v_role in ('owner', 'manager') then
    select count(*) into v_awaiting
    from public.proposals p
    join public.proposal_versions v
      on v.org_id = p.org_id and v.proposal_id = p.id and v.id = p.current_version_id
    join lateral (
      select a.reviewer_id
      from public.proposal_review_assignments a
      where a.org_id = p.org_id and a.proposal_id = p.id and a.version_id = v.id
      order by a.assignment_no desc
      limit 1
    ) assignment on assignment.reviewer_id = v_actor
    where p.org_id = p_org_id
      and p.status = 'in_review'
      and p.archived_at is null
      and v.snapshot_hash = private.proposal_snapshot_hash(v.frozen_snapshot)
      and p.created_by <> v_actor
      and p.owner_id <> v_actor
      and not exists (
        select 1 from public.proposal_contributors c
        where c.org_id = p.org_id and c.proposal_id = p.id and c.user_id = v_actor
      );
  end if;

  -- Sales Representative: Own proposals only
  if v_role = 'sales_rep' then
    select jsonb_build_object(
      'my_active_drafts', count(*) filter (where status = 'draft' and archived_at is null),
      'my_in_review', count(*) filter (where status = 'in_review' and archived_at is null),
      'my_approved', count(*) filter (where status = 'approved' and archived_at is null),
      'my_released', count(*) filter (where status = 'released' and archived_at is null),
      'my_changes_requested', count(*) filter (where status = 'changes_requested' and archived_at is null),
      'my_total_active', count(*) filter (where archived_at is null)
    ) into v_stats
    from public.proposals
    where org_id = p_org_id and owner_id = v_actor;

  -- Sales Manager: Own + Review queue
  elsif v_role = 'manager' then
    select jsonb_build_object(
      'my_active_drafts', count(*) filter (where owner_id = v_actor and status = 'draft' and archived_at is null),
      'my_in_review', count(*) filter (where owner_id = v_actor and status = 'in_review' and archived_at is null),
      'awaiting_my_review', v_awaiting,
      'org_active_drafts', count(*) filter (where status = 'draft' and archived_at is null),
      'org_in_review', count(*) filter (where status = 'in_review' and archived_at is null),
      'org_approved', count(*) filter (where status = 'approved' and archived_at is null),
      'org_total_active', count(*) filter (where archived_at is null)
    ) into v_stats
    from public.proposals
    where org_id = p_org_id;

  -- Administrator: Organization overview (no review access)
  elsif v_role = 'admin' then
    select jsonb_build_object(
      'org_active_drafts', count(*) filter (where status = 'draft' and archived_at is null),
      'org_in_review', count(*) filter (where status = 'in_review' and archived_at is null),
      'org_approved', count(*) filter (where status = 'approved' and archived_at is null),
      'org_released', count(*) filter (where status = 'released' and archived_at is null),
      'org_total_active', count(*) filter (where archived_at is null),
      'active_members', (select count(*) from public.memberships where org_id = p_org_id and status = 'active'),
      'active_clients', (select count(*) from public.clients where org_id = p_org_id and archived_at is null)
    ) into v_stats
    from public.proposals
    where org_id = p_org_id;

  -- Organization Owner: Full organization overview + review queue
  elsif v_role = 'owner' then
    select jsonb_build_object(
      'org_active_drafts', count(*) filter (where status = 'draft' and archived_at is null),
      'org_in_review', count(*) filter (where status = 'in_review' and archived_at is null),
      'awaiting_my_review', v_awaiting,
      'org_approved', count(*) filter (where status = 'approved' and archived_at is null),
      'org_released', count(*) filter (where status = 'released' and archived_at is null),
      'org_changes_requested', count(*) filter (where status = 'changes_requested' and archived_at is null),
      'org_rejected', count(*) filter (where status = 'rejected' and archived_at is null),
      'org_total_active', count(*) filter (where archived_at is null),
      'active_members', (select count(*) from public.memberships where org_id = p_org_id and status = 'active'),
      'active_clients', (select count(*) from public.clients where org_id = p_org_id and archived_at is null),
      'pending_invitations', (select count(*) from public.invitations where org_id = p_org_id and accepted_at is null and revoked_at is null and expires_at > now())
    ) into v_stats
    from public.proposals
    where org_id = p_org_id;

  else
    v_stats := '{}'::jsonb;
  end if;

  return v_stats;
end;
$$;

revoke all on function public.get_dashboard_stats(uuid) from public, anon;
grant execute on function public.get_dashboard_stats(uuid) to authenticated;
