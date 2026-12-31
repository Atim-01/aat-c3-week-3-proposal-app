-- Correct the P1 settings without modifying the already-reviewed migration.
-- Phase 3 organization_ai_budgets remains the single workspace budget source.

do $$
begin
  if exists (select 1 from information_schema.columns where table_schema='public' and table_name='organization_settings' and column_name='ai_enabled') then
    update public.organization_ai_budgets b
    set generation_enabled = case when s.ai_enabled is false then false else b.generation_enabled end,
        monthly_cap_micros = case when s.ai_org_monthly_cap_usd is not null then round(s.ai_org_monthly_cap_usd * 1000000)::bigint else b.monthly_cap_micros end,
        updated_at = clock_timestamp()
    from public.organization_settings s where s.org_id=b.org_id;
  end if;
end $$;

drop function if exists public.update_workspace_settings(uuid,text,text,text,text,text,boolean,numeric,numeric);

create function public.get_workspace_settings(p_org_id uuid)
returns table (org_id uuid,currency_default text,brand_name text,brand_color text,ai_enabled boolean,ai_org_monthly_cap_usd numeric,created_at timestamptz,updated_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v_actor uuid := private.current_verified_user_id();
begin
  if v_actor is null then raise exception using errcode='42501', message='VERIFIED_EMAIL_REQUIRED'; end if;
  if not private.is_active_member(p_org_id) then raise exception using errcode='42501', message='FORBIDDEN'; end if;
  return query select s.org_id,s.currency_default,s.brand_name,s.brand_color,b.generation_enabled,b.monthly_cap_micros::numeric/1000000,s.created_at,s.updated_at
    from public.organization_settings s join public.organization_ai_budgets b on b.org_id=s.org_id where s.org_id=p_org_id;
end $$;
revoke all on function public.get_workspace_settings(uuid) from public,anon;
grant execute on function public.get_workspace_settings(uuid) to authenticated;

create function public.update_workspace_settings(p_org_id uuid,p_currency_default text default null,p_brand_name text default null,p_brand_color text default null,p_ai_enabled boolean default null,p_ai_org_monthly_cap_usd numeric default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_actor uuid := private.current_verified_user_id();
begin
  if v_actor is null then raise exception using errcode='42501', message='VERIFIED_EMAIL_REQUIRED'; end if;
  if not private.can_manage_org(p_org_id) then raise exception using errcode='42501', message='FORBIDDEN'; end if;
  if p_currency_default is not null and p_currency_default !~ '^[A-Z]{3}$' then raise exception using errcode='22023', message='INVALID_CURRENCY_CODE'; end if;
  if p_brand_color is not null and p_brand_color !~ '^#[0-9A-Fa-f]{6}$' then raise exception using errcode='22023', message='INVALID_COLOR_FORMAT'; end if;
  if p_brand_name is not null and p_brand_name<>'' and char_length(btrim(p_brand_name)) not between 2 and 100 then raise exception using errcode='22023', message='INVALID_BRAND_NAME'; end if;
  if p_ai_org_monthly_cap_usd is not null and (p_ai_org_monthly_cap_usd<0 or p_ai_org_monthly_cap_usd>99999999.99 or p_ai_org_monthly_cap_usd<>round(p_ai_org_monthly_cap_usd,2)) then raise exception using errcode='22023', message='INVALID_AI_MONTHLY_CAP'; end if;
  update public.organization_settings set currency_default=coalesce(p_currency_default,currency_default),brand_name=case when p_brand_name='' then null else coalesce(btrim(p_brand_name),brand_name) end,brand_color=coalesce(p_brand_color,brand_color),updated_at=clock_timestamp() where org_id=p_org_id;
  if not found then raise exception using errcode='P0001', message='WORKSPACE_SETTINGS_NOT_FOUND'; end if;
  update public.organization_ai_budgets set generation_enabled=coalesce(p_ai_enabled,generation_enabled),monthly_cap_micros=case when p_ai_org_monthly_cap_usd is null then monthly_cap_micros else round(p_ai_org_monthly_cap_usd*1000000)::bigint end,updated_at=clock_timestamp() where org_id=p_org_id;
  if not found then raise exception using errcode='P0001', message='WORKSPACE_BUDGET_NOT_FOUND'; end if;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id) values(p_org_id,v_actor,'WORKSPACE_SETTINGS_UPDATED','organization_settings',p_org_id);
end $$;
revoke all on function public.update_workspace_settings(uuid,text,text,text,boolean,numeric) from public,anon;
grant execute on function public.update_workspace_settings(uuid,text,text,text,boolean,numeric) to authenticated;

alter table public.organization_settings drop column if exists brand_tagline,drop column if exists logo_url,drop column if exists ai_enabled,drop column if exists ai_org_monthly_cap_usd,drop column if exists ai_user_monthly_cap_usd;

create or replace function private.build_proposal_approval_snapshot(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_reviewer_id uuid,p_submitted_at timestamptz)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype; v_o public.organizations%rowtype;
  v_profile public.profiles%rowtype; v_org_settings public.organization_settings%rowtype;
  v_delivery public.proposal_delivery_preferences%rowtype;
  v_branding jsonb; v_sections jsonb; v_sources jsonb; v_facts jsonb; v_review_warnings jsonb; v_recipient jsonb; v_email jsonb;
begin
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id;
  select * into v_o from public.organizations o where o.id=p_org_id;
  select * into v_profile from public.profiles pr where pr.id=v_p.owner_id;
  select * into v_org_settings from public.organization_settings s where s.org_id=p_org_id;
  select * into v_delivery from public.proposal_delivery_preferences d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id;
  v_branding:=coalesce(v_v.branding_snapshot,jsonb_build_object('organizationName',v_o.display_name,'logoPath',null,'templateVersion','proposal-template-v1','primaryColor','#14324a','accentColor','#187e83')) || jsonb_build_object('organizationName',coalesce(nullif(v_org_settings.brand_name,''),v_o.display_name),'primaryColor',coalesce(v_org_settings.brand_color,v_v.branding_snapshot->>'primaryColor','#14324a'));
  select coalesce(jsonb_agg(jsonb_build_object('key',s->>'key','body',s->>'body') order by array_position(array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps'],s->>'key')),'[]'::jsonb) into v_sections from jsonb_array_elements(v_v.proposal_document->'sections') s;
  select coalesce(jsonb_agg(jsonb_build_object('fileName',f.original_name,'mimeType',f.mime_type,'sha256',encode(f.sha256,'hex')) order by f.original_name,encode(f.sha256,'hex')),'[]'::jsonb) into v_sources from public.supporting_files f where f.org_id=p_org_id and f.proposal_id=p_proposal_id and f.version_id=p_version_id and f.state='ready';
  v_facts:=jsonb_build_object('dateOfCall',nullif(v_v.intake->>'date_of_call',''),'clientNeedsSummary',v_v.intake->>'client_needs_summary','projectScope',v_v.intake->>'project_scope','goalsAndObjectives',v_v.intake->>'goals_and_objectives','recommendedServices',v_v.intake->>'recommended_services','proposedTimeline',v_v.intake->>'proposed_timeline','timelineConfirmed',not (coalesce(v_v.intake->>'proposed_timeline','') ~* '^(tbd|to be confirmed|not confirmed)$'));
  v_review_warnings:=private.proposal_submission_warnings(p_org_id,p_proposal_id,p_version_id);
  if v_delivery.delivery_mode='email' and v_delivery.email_confirmed then v_recipient:=jsonb_build_object('deliveryMode','email','email',v_delivery.recipient_email,'emailConfirmed',true); v_email:=jsonb_build_object('subject',v_delivery.email_subject,'body',v_delivery.email_body,'bodyFormat','text/plain');
  else v_recipient:=jsonb_build_object('deliveryMode','export_only','email',null,'emailConfirmed',false); v_email:=null; end if;
  return jsonb_build_object('schemaVersion','proposal-approval-v1','organization',jsonb_build_object('id',p_org_id,'displayName',v_branding->>'organizationName','branding',v_branding,'defaultCurrency',coalesce(v_org_settings.currency_default,v_v.commercial->>'currency')),
    'proposal',jsonb_build_object('id',v_p.id,'title',v_p.title,'versionId',v_v.id,'versionNo',v_v.version_no,'revision',v_v.revision),'client',jsonb_build_object('companyName',v_v.client_snapshot->>'companyName','contactName',v_v.client_snapshot->>'contactName','industry',coalesce(v_v.client_snapshot->>'industry','')),
    'recipient',v_recipient,'email',v_email,'salesperson',jsonb_build_object('userId',v_p.owner_id,'displayName',coalesce(nullif(v_profile.full_name,''),v_v.intake->>'salesperson_name','Sales representative')),
    'facts',v_facts,'commercial',v_v.commercial,'sections',v_sections,'sources',v_sources,'documentGaps',coalesce(v_v.document_gaps,'[]'::jsonb),'documentWarnings',coalesce(v_v.document_warnings,'[]'::jsonb),
    'template',jsonb_build_object('id','proposal-template-v1','schemaVersion','proposal-v1','sectionOrder',jsonb_build_array('executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps')),'reviewWarnings',v_review_warnings,'submittedAtUtc',to_char(p_submitted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
end $$;

create or replace function public.list_audit_events(p_org_id uuid,p_date_from timestamptz default null,p_date_to timestamptz default null,p_actor_id uuid default null,p_resource_type text default null,p_limit integer default 100,p_offset integer default 0)
returns table(id uuid,actor_id uuid,actor_name text,actor_email text,action text,resource_type text,resource_id uuid,metadata jsonb,created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();
begin
  if v_actor is null then raise exception using errcode='42501',message='VERIFIED_EMAIL_REQUIRED'; end if;
  if not private.can_manage_org(p_org_id) then raise exception using errcode='42501',message='FORBIDDEN'; end if;
  if p_limit is null or p_limit<1 or p_limit>500 then raise exception using errcode='22023',message='INVALID_LIMIT'; end if;
  if p_offset is null or p_offset<0 or p_offset>100000 then raise exception using errcode='22023',message='INVALID_OFFSET'; end if;
  if p_date_from is not null and p_date_to is not null and p_date_from>p_date_to then raise exception using errcode='22023',message='INVALID_DATE_RANGE'; end if;
  if p_resource_type is not null and p_resource_type !~ '^[A-Za-z0-9_.-]{1,80}$' then raise exception using errcode='22023',message='INVALID_RESOURCE_TYPE'; end if;
  return query select ae.id,ae.actor_id,p.full_name,p.email,ae.action,ae.resource_type,ae.resource_id,ae.metadata,ae.created_at
    from public.audit_events ae left join public.profiles p on p.id=ae.actor_id where ae.org_id=p_org_id
      and (p_date_from is null or ae.created_at>=p_date_from) and (p_date_to is null or ae.created_at<=p_date_to)
      and (p_actor_id is null or ae.actor_id=p_actor_id) and (p_resource_type is null or ae.resource_type=p_resource_type)
    order by ae.created_at desc,ae.id desc limit p_limit offset p_offset;
end $$;
revoke all on function public.list_audit_events(uuid,timestamptz,timestamptz,uuid,text,integer,integer) from public,anon;
grant execute on function public.list_audit_events(uuid,timestamptz,timestamptz,uuid,text,integer,integer) to authenticated;
