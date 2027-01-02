-- Durable workflow notification intents. Workflow actions stay committed if
-- email sending fails. Duplicate sends are prevented by unique idempotency keys.

create table public.workflow_notification_intents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete restrict,
  actor_id uuid not null references auth.users(id) on delete restrict,
  event_kind text not null,
  idempotency_key text not null,
  recipient_id uuid references auth.users(id) on delete restrict,
  resource_type text not null,
  resource_id uuid not null,
  proposal_id uuid,
  version_id uuid,
  status text not null default 'pending',
  skip_reason text,
  error_code text,
  provider_message_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint workflow_notification_intents_event_kind_check check (
    event_kind in (
      'client.assigned',
      'proposal.submitted',
      'proposal.resubmitted',
      'proposal.reviewer_reassigned',
      'proposal.changes_requested',
      'proposal.approved',
      'proposal.rejected'
    )
  ),
  constraint workflow_notification_intents_status_check check (
    status in ('pending', 'accepted', 'failed', 'unknown', 'skipped')
  ),
  constraint workflow_notification_intents_key_length check (char_length(idempotency_key) between 8 and 180),
  unique (org_id, idempotency_key)
);

create index workflow_notification_intents_org_created_idx
  on public.workflow_notification_intents (org_id, created_at desc, id desc);

alter table public.workflow_notification_intents enable row level security;
revoke all on table public.workflow_notification_intents from public, anon, authenticated;

create function public.prepare_workflow_notification(
  p_org_id uuid,
  p_event_kind text,
  p_resource_id uuid
)
returns table (
  intent_id uuid,
  should_send boolean,
  skip_reason text,
  event_kind text,
  recipient_email text,
  recipient_name text,
  actor_name text,
  workspace_name text,
  workspace_slug text,
  client_name text,
  proposal_title text,
  proposal_id uuid,
  version_id uuid,
  feedback text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.current_verified_user_id();
  v_kind text := p_event_kind;
  v_existing public.workflow_notification_intents%rowtype;
  v_intent uuid;
  v_recipient uuid;
  v_recipient_email text;
  v_recipient_name text;
  v_actor_name text;
  v_workspace_name text;
  v_workspace_slug text;
  v_client_name text := '';
  v_proposal_title text := '';
  v_proposal_id uuid;
  v_version_id uuid;
  v_feedback text := '';
  v_resource_type text;
  v_key text;
  v_skip text;
  v_client public.clients%rowtype;
  v_proposal public.proposals%rowtype;
  v_version public.proposal_versions%rowtype;
  v_assignment public.proposal_review_assignments%rowtype;
  v_decision public.approval_decisions%rowtype;
  v_audit uuid;
begin
  if v_actor is null or not private.is_active_member(p_org_id) then
    raise exception 'workflow notification denied' using errcode = '42501';
  end if;
  if p_event_kind not in (
    'client.assigned',
    'proposal.submitted',
    'proposal.resubmitted',
    'proposal.reviewer_reassigned',
    'proposal.changes_requested',
    'proposal.approved',
    'proposal.rejected'
  ) or p_resource_id is null then
    raise exception 'workflow notification request invalid' using errcode = '22023';
  end if;

  select o.display_name, o.slug into v_workspace_name, v_workspace_slug
    from public.organizations o
   where o.id = p_org_id and o.state = 'active';
  if v_workspace_slug is null then
    raise exception 'workflow notification denied' using errcode = '42501';
  end if;

  select coalesce(nullif(btrim(p.full_name), ''), p.email, 'A teammate')
    into v_actor_name
    from public.profiles p
   where p.id = v_actor;
  v_actor_name := coalesce(v_actor_name, 'A teammate');

  if p_event_kind = 'client.assigned' then
    if not private.can_assign_clients(p_org_id) then
      raise exception 'workflow notification denied' using errcode = '42501';
    end if;
    select * into v_client from public.clients c
     where c.org_id = p_org_id and c.id = p_resource_id and c.archived_at is null;
    if not found or v_client.assigned_to is null then
      raise exception 'workflow notification unavailable' using errcode = '42501';
    end if;
    v_recipient := v_client.assigned_to;
    v_client_name := v_client.company_name;
    v_resource_type := 'client';
    select ae.id into v_audit
      from public.audit_events ae
     where ae.org_id = p_org_id
       and ae.resource_id = p_resource_id
       and ae.action = 'CLIENT_ASSIGNED'
       and ae.metadata ->> 'assignedTo' = v_client.assigned_to::text
     order by ae.created_at desc, ae.id desc
     limit 1;
    v_key := 'client.assigned:' || coalesce(v_audit::text, p_resource_id::text || ':' || v_client.assigned_to::text);
  elsif p_event_kind in ('proposal.submitted', 'proposal.resubmitted') then
    select * into v_version from public.proposal_versions v
     where v.org_id = p_org_id and v.id = p_resource_id and v.submitted_at is not null;
    if not found or v_version.submitted_by <> v_actor then
      raise exception 'workflow notification denied' using errcode = '42501';
    end if;
    select * into v_proposal from public.proposals p
     where p.org_id = p_org_id and p.id = v_version.proposal_id and p.current_version_id = v_version.id and p.archived_at is null;
    if not found or v_proposal.status <> 'in_review' then
      raise exception 'workflow notification unavailable' using errcode = '42501';
    end if;
    select * into v_assignment from public.proposal_review_assignments a
     where a.org_id = p_org_id and a.proposal_id = v_proposal.id and a.version_id = v_version.id
     order by a.assignment_no desc limit 1;
    if v_assignment.id is null then
      raise exception 'workflow notification unavailable' using errcode = '42501';
    end if;
    v_kind := case when v_version.version_no > 1 then 'proposal.resubmitted' else 'proposal.submitted' end;
    v_recipient := v_assignment.reviewer_id;
    v_proposal_id := v_proposal.id;
    v_version_id := v_version.id;
    v_proposal_title := v_proposal.title;
    v_client_name := coalesce(nullif(v_version.frozen_snapshot #>> '{client,companyName}', ''), '');
    if v_client_name = '' then
      select c.company_name into v_client_name from public.clients c where c.org_id = p_org_id and c.id = v_proposal.client_id;
    end if;
    v_resource_type := 'proposal_version';
    v_key := v_kind || ':' || v_version.id::text;
  elsif p_event_kind = 'proposal.reviewer_reassigned' then
    if private.current_role(p_org_id) not in ('owner', 'admin') then
      raise exception 'workflow notification denied' using errcode = '42501';
    end if;
    select * into v_assignment from public.proposal_review_assignments a
     where a.org_id = p_org_id and a.id = p_resource_id;
    if not found or v_assignment.assigned_by <> v_actor then
      raise exception 'workflow notification denied' using errcode = '42501';
    end if;
    select * into v_proposal from public.proposals p
     where p.org_id = p_org_id and p.id = v_assignment.proposal_id and p.current_version_id = v_assignment.version_id and p.status = 'in_review' and p.archived_at is null;
    if not found then
      raise exception 'workflow notification unavailable' using errcode = '42501';
    end if;
    select * into v_version from public.proposal_versions v
     where v.org_id = p_org_id and v.id = v_assignment.version_id;
    v_recipient := v_assignment.reviewer_id;
    v_proposal_id := v_proposal.id;
    v_version_id := v_assignment.version_id;
    v_proposal_title := v_proposal.title;
    v_client_name := coalesce(nullif(v_version.frozen_snapshot #>> '{client,companyName}', ''), '');
    v_resource_type := 'proposal_review_assignment';
    v_key := 'proposal.reviewer_reassigned:' || v_assignment.id::text;
  else
    select * into v_decision from public.approval_decisions d
     where d.org_id = p_org_id and d.id = p_resource_id;
    if not found or v_decision.actor_id <> v_actor then
      raise exception 'workflow notification denied' using errcode = '42501';
    end if;
    if (p_event_kind = 'proposal.approved' and v_decision.decision <> 'approved')
      or (p_event_kind = 'proposal.changes_requested' and v_decision.decision <> 'changes_requested')
      or (p_event_kind = 'proposal.rejected' and v_decision.decision <> 'rejected') then
      raise exception 'workflow notification request invalid' using errcode = '22023';
    end if;
    select * into v_proposal from public.proposals p
     where p.org_id = p_org_id and p.id = v_decision.proposal_id and p.current_version_id = v_decision.version_id and p.archived_at is null;
    if not found then
      raise exception 'workflow notification unavailable' using errcode = '42501';
    end if;
    select * into v_version from public.proposal_versions v
     where v.org_id = p_org_id and v.id = v_decision.version_id;
    v_recipient := v_proposal.created_by;
    v_proposal_id := v_proposal.id;
    v_version_id := v_decision.version_id;
    v_proposal_title := v_proposal.title;
    v_client_name := coalesce(nullif(v_version.frozen_snapshot #>> '{client,companyName}', ''), '');
    v_feedback := case when v_decision.decision = 'approved' then coalesce(v_decision.approval_note, '') else coalesce(v_decision.reason, '') end;
    v_resource_type := 'approval_decision';
    v_key := p_event_kind || ':' || v_decision.id::text;
  end if;

  v_client_name := coalesce(nullif(btrim(v_client_name), ''), 'Client');

  select i.* into v_existing
    from public.workflow_notification_intents i
   where i.org_id = p_org_id and i.idempotency_key = v_key;
  if found then
    return query select v_existing.id, false, coalesce(v_existing.skip_reason, 'duplicate'), v_existing.event_kind,
      null::text, null::text, v_actor_name, v_workspace_name, v_workspace_slug, v_client_name, v_proposal_title,
      v_existing.proposal_id, v_existing.version_id, ''::text;
    return;
  end if;

  if v_recipient is null then
    v_skip := 'recipient_unavailable';
  elsif v_recipient = v_actor then
    v_skip := 'self_notification';
  elsif not exists (
    select 1 from public.memberships m
     where m.org_id = p_org_id and m.user_id = v_recipient and m.status = 'active'
  ) then
    v_skip := 'recipient_inactive';
  else
    select p.email, coalesce(nullif(btrim(p.full_name), ''), p.email)
      into v_recipient_email, v_recipient_name
      from public.profiles p
     where p.id = v_recipient;
    if v_recipient_email is null or btrim(v_recipient_email) = '' then
      v_skip := 'recipient_email_missing';
    end if;
  end if;

  begin
    insert into public.workflow_notification_intents (
      org_id, actor_id, event_kind, idempotency_key, recipient_id, resource_type, resource_id, proposal_id, version_id, status, skip_reason
    ) values (
      p_org_id, v_actor, v_kind, v_key, v_recipient, v_resource_type, p_resource_id, v_proposal_id, v_version_id,
      case when v_skip is null then 'pending' else 'skipped' end, v_skip
    ) returning id into v_intent;
  exception when unique_violation then
    select i.* into v_existing
      from public.workflow_notification_intents i
     where i.org_id = p_org_id and i.idempotency_key = v_key;
    return query select v_existing.id, false, coalesce(v_existing.skip_reason, 'duplicate'), v_existing.event_kind,
      null::text, null::text, v_actor_name, v_workspace_name, v_workspace_slug, v_client_name, v_proposal_title,
      v_existing.proposal_id, v_existing.version_id, ''::text;
    return;
  end;

  if v_skip is not null then
    insert into public.audit_events (org_id, actor_id, action, resource_type, resource_id, metadata, proposal_id, version_id)
    values (
      p_org_id, v_actor, 'WORKFLOW_EMAIL_SKIPPED', 'workflow_notification', v_intent,
      jsonb_build_object('event_kind', v_kind, 'skip_reason', v_skip),
      v_proposal_id, v_version_id
    );
    return query select v_intent, false, v_skip, v_kind, null::text, null::text, v_actor_name, v_workspace_name, v_workspace_slug,
      v_client_name, v_proposal_title, v_proposal_id, v_version_id, ''::text;
    return;
  end if;

  return query select v_intent, true, null::text, v_kind, v_recipient_email, v_recipient_name, v_actor_name, v_workspace_name, v_workspace_slug,
    v_client_name, v_proposal_title, v_proposal_id, v_version_id, v_feedback;
end;
$$;

create function public.record_workflow_notification_status(
  p_org_id uuid,
  p_intent_id uuid,
  p_status text,
  p_error_code text default null,
  p_provider_message_id text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.current_verified_user_id();
  v_intent public.workflow_notification_intents%rowtype;
  v_action text;
begin
  if v_actor is null or not private.is_active_member(p_org_id) then
    raise exception 'workflow notification denied' using errcode = '42501';
  end if;
  if p_status not in ('accepted', 'failed', 'unknown') then
    raise exception 'workflow notification status invalid' using errcode = '22023';
  end if;
  select * into v_intent
    from public.workflow_notification_intents i
   where i.org_id = p_org_id and i.id = p_intent_id
   for update;
  if not found or v_intent.actor_id <> v_actor then
    raise exception 'workflow notification denied' using errcode = '42501';
  end if;
  if v_intent.status <> 'pending' then
    return;
  end if;
  update public.workflow_notification_intents
     set status = p_status,
         error_code = case when p_status = 'accepted' then null else left(coalesce(p_error_code, 'send_failed'), 80) end,
         provider_message_id = case when p_status = 'accepted' then left(p_provider_message_id, 200) else null end,
         updated_at = now()
   where id = v_intent.id;
  v_action := case p_status
    when 'accepted' then 'WORKFLOW_EMAIL_ACCEPTED'
    when 'unknown' then 'WORKFLOW_EMAIL_UNKNOWN'
    else 'WORKFLOW_EMAIL_FAILED'
  end;
  insert into public.audit_events (org_id, actor_id, action, resource_type, resource_id, metadata, proposal_id, version_id)
  values (
    p_org_id, v_actor, v_action, 'workflow_notification', v_intent.id,
    jsonb_build_object(
      'event_kind', v_intent.event_kind,
      'error_code', case when p_status = 'accepted' then null else left(coalesce(p_error_code, 'send_failed'), 80) end,
      'provider_message_id_present', p_status = 'accepted' and p_provider_message_id is not null
    ),
    v_intent.proposal_id, v_intent.version_id
  );
end;
$$;

revoke all on function public.prepare_workflow_notification(uuid, text, uuid) from public, anon;
revoke all on function public.record_workflow_notification_status(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.prepare_workflow_notification(uuid, text, uuid) to authenticated;
grant execute on function public.record_workflow_notification_status(uuid, uuid, text, text, text) to authenticated;
