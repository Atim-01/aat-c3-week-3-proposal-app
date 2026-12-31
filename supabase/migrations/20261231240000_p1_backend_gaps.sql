-- P1 Backend Gaps: Workspace Settings, Dashboard Stats, Audit Filtering
-- Extends Phase 1 organization_settings and adds RPCs for dashboard/audit

-- =============================================================================
-- 1. WORKSPACE SETTINGS SCHEMA (Branding + AI Budget)
-- =============================================================================

alter table public.organization_settings 
  add column if not exists brand_name text,
  add column if not exists brand_tagline text,
  add column if not exists brand_color text check (brand_color is null or brand_color ~ '^#[0-9A-Fa-f]{6}$'),
  add column if not exists logo_url text,
  add column if not exists ai_enabled boolean not null default true,
  add column if not exists ai_org_monthly_cap_usd numeric(10,2) check (ai_org_monthly_cap_usd is null or ai_org_monthly_cap_usd >= 0),
  add column if not exists ai_user_monthly_cap_usd numeric(10,2) check (ai_user_monthly_cap_usd is null or ai_user_monthly_cap_usd >= 0);

comment on column public.organization_settings.brand_name is 'Display name for client-facing proposals';
comment on column public.organization_settings.brand_tagline is 'Optional tagline for proposals';
comment on column public.organization_settings.brand_color is 'Primary brand color in hex format';
comment on column public.organization_settings.logo_url is 'URL to organization logo';
comment on column public.organization_settings.ai_enabled is 'Master toggle for AI generation in this workspace';
comment on column public.organization_settings.ai_org_monthly_cap_usd is 'Monthly AI budget cap for entire organization';
comment on column public.organization_settings.ai_user_monthly_cap_usd is 'Monthly AI budget cap per user';

-- RPC to update workspace settings (owner/admin only)
create or replace function public.update_workspace_settings(
  p_org_id uuid,
  p_currency_default text default null,
  p_brand_name text default null,
  p_brand_tagline text default null,
  p_brand_color text default null,
  p_logo_url text default null,
  p_ai_enabled boolean default null,
  p_ai_org_monthly_cap_usd numeric default null,
  p_ai_user_monthly_cap_usd numeric default null
)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := private.current_verified_user_id();
begin
  if v_actor is null then 
    raise exception using errcode = '42501', message = 'VERIFIED_EMAIL_REQUIRED';
  end if;
  
  if not private.can_manage_org(p_org_id) then
    raise exception using errcode = '42501', message = 'FORBIDDEN';
  end if;

  -- Validate inputs
  if p_currency_default is not null and p_currency_default !~ '^[A-Z]{3}$' then
    raise exception using errcode = '22023', message = 'INVALID_CURRENCY_CODE';
  end if;
  
  if p_brand_color is not null and p_brand_color !~ '^#[0-9A-Fa-f]{6}$' then
    raise exception using errcode = '22023', message = 'INVALID_COLOR_FORMAT';
  end if;
  
  if p_brand_name is not null and char_length(btrim(p_brand_name)) not between 2 and 100 then
    raise exception using errcode = '22023', message = 'INVALID_BRAND_NAME';
  end if;

  -- Update only provided fields
  update public.organization_settings
  set
    currency_default = coalesce(p_currency_default, currency_default),
    brand_name = case when p_brand_name = '' then null else coalesce(btrim(p_brand_name), brand_name) end,
    brand_tagline = case when p_brand_tagline = '' then null else coalesce(btrim(p_brand_tagline), brand_tagline) end,
    brand_color = coalesce(p_brand_color, brand_color),
    logo_url = case when p_logo_url = '' then null else coalesce(p_logo_url, logo_url) end,
    ai_enabled = coalesce(p_ai_enabled, ai_enabled),
    ai_org_monthly_cap_usd = coalesce(p_ai_org_monthly_cap_usd, ai_org_monthly_cap_usd),
    ai_user_monthly_cap_usd = coalesce(p_ai_user_monthly_cap_usd, ai_user_monthly_cap_usd),
    updated_at = now()
  where org_id = p_org_id;

  if not found then
    raise exception using errcode = 'P0001', message = 'WORKSPACE_SETTINGS_NOT_FOUND';
  end if;

  insert into public.audit_events (org_id, actor_id, action, resource_type, resource_id)
  values (p_org_id, v_actor, 'WORKSPACE_SETTINGS_UPDATED', 'organization_settings', p_org_id);
end;
$$;

revoke all on function public.update_workspace_settings from public, anon;
grant execute on function public.update_workspace_settings to authenticated;

-- =============================================================================
-- 2. DASHBOARD STATISTICS (Role-specific summary counts)
-- =============================================================================

create or replace function public.get_dashboard_stats(p_org_id uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  v_actor uuid := private.current_verified_user_id();
  v_role public.membership_role;
  v_stats jsonb;
begin
  if v_actor is null then
    raise exception using errcode = '42501', message = 'VERIFIED_EMAIL_REQUIRED';
  end if;

  if not private.is_active_member(p_org_id) then
    raise exception using errcode = '42501', message = 'FORBIDDEN';
  end if;

  v_role := private.current_role(p_org_id);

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
      'awaiting_my_review', count(*) filter (where status = 'in_review' and reviewer_id = v_actor and archived_at is null),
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
      'awaiting_my_review', count(*) filter (where status = 'in_review' and reviewer_id = v_actor and archived_at is null),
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

revoke all on function public.get_dashboard_stats from public, anon;
grant execute on function public.get_dashboard_stats to authenticated;

-- =============================================================================
-- 3. AUDIT LOG FILTERING (Date range, actor, category)
-- =============================================================================

create or replace function public.list_audit_events(
  p_org_id uuid,
  p_date_from timestamptz default null,
  p_date_to timestamptz default null,
  p_actor_id uuid default null,
  p_resource_type text default null,
  p_limit integer default 100,
  p_offset integer default 0
)
returns table (
  id uuid,
  actor_id uuid,
  actor_name text,
  actor_email text,
  action text,
  resource_type text,
  resource_id uuid,
  metadata jsonb,
  created_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_actor uuid := private.current_verified_user_id();
begin
  if v_actor is null then
    raise exception using errcode = '42501', message = 'VERIFIED_EMAIL_REQUIRED';
  end if;

  if not private.can_manage_org(p_org_id) then
    raise exception using errcode = '42501', message = 'FORBIDDEN';
  end if;

  -- Validate limit
  if p_limit < 1 or p_limit > 500 then
    raise exception using errcode = '22023', message = 'INVALID_LIMIT';
  end if;

  return query
  select 
    ae.id,
    ae.actor_id,
    p.full_name as actor_name,
    p.email as actor_email,
    ae.action,
    ae.resource_type,
    ae.resource_id,
    ae.metadata,
    ae.created_at
  from public.audit_events ae
  left join public.profiles p on p.id = ae.actor_id
  where ae.org_id = p_org_id
    and (p_date_from is null or ae.created_at >= p_date_from)
    and (p_date_to is null or ae.created_at <= p_date_to)
    and (p_actor_id is null or ae.actor_id = p_actor_id)
    and (p_resource_type is null or ae.resource_type = p_resource_type)
  order by ae.created_at desc, ae.id desc
  limit p_limit
  offset p_offset;
end;
$$;

revoke all on function public.list_audit_events from public, anon;
grant execute on function public.list_audit_events to authenticated;

-- =============================================================================
-- 4. HELPER: Get distinct audit categories for filtering UI
-- =============================================================================

create or replace function public.get_audit_categories(p_org_id uuid)
returns table (resource_type text, event_count bigint)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_actor uuid := private.current_verified_user_id();
begin
  if v_actor is null or not private.can_manage_org(p_org_id) then
    raise exception using errcode = '42501', message = 'FORBIDDEN';
  end if;

  return query
  select ae.resource_type, count(*) as event_count
  from public.audit_events ae
  where ae.org_id = p_org_id
  group by ae.resource_type
  order by event_count desc, ae.resource_type;
end;
$$;

revoke all on function public.get_audit_categories from public, anon;
grant execute on function public.get_audit_categories to authenticated;

-- =============================================================================
-- VERIFICATION: Confirm client update RPC already exists
-- =============================================================================

-- The update_client RPC was already created in phase2_client_management.sql
-- Verification query:
-- select routine_name from information_schema.routines 
-- where routine_schema = 'public' and routine_name = 'update_client';
