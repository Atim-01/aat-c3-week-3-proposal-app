-- Workspace settings can enable generation and set a monthly cap without writing
-- organization_ai_budgets.max_operation_micros. New workspaces default that
-- reservation ceiling to 0. Anthropic generation then computes
-- least(project.max_operation_micros, 0) = 0 and raises P0001 even when the
-- monthly cap and remaining balance are unused. Copy the already configured
-- project per-operation maximum onto unset workspace rows. Do not raise caps.

update public.organization_ai_budgets b
set max_operation_micros = p.max_operation_micros,
    updated_at = clock_timestamp()
from public.project_ai_budget p
where p.singleton
  and b.max_operation_micros = 0
  and b.monthly_cap_micros > 0
  and p.max_operation_micros > 0;

create or replace function private.initialize_org_ai_budget()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.organization_ai_budgets(org_id, max_operation_micros)
  values (
    new.id,
    coalesce((select p.max_operation_micros from public.project_ai_budget p where p.singleton), 0)
  )
  on conflict do nothing;
  return new;
end
$$;

create or replace function public.update_workspace_settings(
  p_org_id uuid,
  p_currency_default text default null,
  p_brand_name text default null,
  p_brand_color text default null,
  p_ai_enabled boolean default null,
  p_ai_org_monthly_cap_usd numeric default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := private.current_verified_user_id();
  v_project_max bigint;
begin
  if v_actor is null then raise exception using errcode='42501', message='VERIFIED_EMAIL_REQUIRED'; end if;
  if not private.can_manage_org(p_org_id) then raise exception using errcode='42501', message='FORBIDDEN'; end if;
  if p_currency_default is not null and p_currency_default !~ '^[A-Z]{3}$' then raise exception using errcode='22023', message='INVALID_CURRENCY_CODE'; end if;
  if p_brand_color is not null and p_brand_color !~ '^#[0-9A-Fa-f]{6}$' then raise exception using errcode='22023', message='INVALID_COLOR_FORMAT'; end if;
  if p_brand_name is not null and p_brand_name<>'' and char_length(btrim(p_brand_name)) not between 2 and 100 then raise exception using errcode='22023', message='INVALID_BRAND_NAME'; end if;
  if p_ai_org_monthly_cap_usd is not null and (p_ai_org_monthly_cap_usd<0 or p_ai_org_monthly_cap_usd>99999999.99 or p_ai_org_monthly_cap_usd<>round(p_ai_org_monthly_cap_usd,2)) then raise exception using errcode='22023', message='INVALID_AI_MONTHLY_CAP'; end if;
  update public.organization_settings set currency_default=coalesce(p_currency_default,currency_default),brand_name=case when p_brand_name='' then null else coalesce(btrim(p_brand_name),brand_name) end,brand_color=coalesce(p_brand_color,brand_color),updated_at=clock_timestamp() where org_id=p_org_id;
  if not found then raise exception using errcode='P0001', message='WORKSPACE_SETTINGS_NOT_FOUND'; end if;
  select p.max_operation_micros into v_project_max from public.project_ai_budget p where p.singleton;
  update public.organization_ai_budgets
  set generation_enabled=coalesce(p_ai_enabled,generation_enabled),
      monthly_cap_micros=case when p_ai_org_monthly_cap_usd is null then monthly_cap_micros else round(p_ai_org_monthly_cap_usd*1000000)::bigint end,
      max_operation_micros=case
        when max_operation_micros > 0 then max_operation_micros
        when (case when p_ai_org_monthly_cap_usd is null then monthly_cap_micros else round(p_ai_org_monthly_cap_usd*1000000)::bigint end) > 0
          then coalesce(v_project_max, 0)
        else max_operation_micros
      end,
      updated_at=clock_timestamp()
  where org_id=p_org_id;
  if not found then raise exception using errcode='P0001', message='WORKSPACE_BUDGET_NOT_FOUND'; end if;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id) values(p_org_id,v_actor,'WORKSPACE_SETTINGS_UPDATED','organization_settings',p_org_id);
end
$$;

revoke all on function public.update_workspace_settings(uuid,text,text,text,boolean,numeric) from public,anon;
grant execute on function public.update_workspace_settings(uuid,text,text,text,boolean,numeric) to authenticated;

notify pgrst, 'reload schema';
