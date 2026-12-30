-- Phase 3 core schema and atomic generation request. Additive; Phase 1/2 files stay immutable.
alter table public.proposal_versions add column proposal_document jsonb not null default '{"schemaVersion":"proposal-v1","sections":[]}'::jsonb;
alter table public.audit_events add column proposal_id uuid, add column version_id uuid, add column correlation_id uuid;
create index audit_events_proposal_idx on public.audit_events(org_id,proposal_id,created_at desc) where proposal_id is not null;

create table public.project_ai_budget(
 singleton boolean primary key default true check(singleton),generation_enabled boolean not null default true,
 provider_mode text not null default 'mock' check(provider_mode in ('mock','anthropic')),
 cap_micros bigint not null default 0 check(cap_micros>=0),max_operation_micros bigint not null default 0 check(max_operation_micros>=0),
 reserved_micros bigint not null default 0 check(reserved_micros>=0),committed_micros bigint not null default 0 check(committed_micros>=0),updated_at timestamptz not null default clock_timestamp()
);
insert into public.project_ai_budget(singleton) values(true) on conflict do nothing;
create table public.organization_ai_budgets(
 org_id uuid primary key references public.organizations(id) on delete restrict,generation_enabled boolean not null default true,
 monthly_cap_micros bigint not null default 0 check(monthly_cap_micros>=0),max_operation_micros bigint not null default 0 check(max_operation_micros>=0),
  reserved_micros bigint not null default 0 check(reserved_micros>=0),committed_micros bigint not null default 0 check(committed_micros>=0),period_start date not null default date_trunc('month',clock_timestamp() at time zone 'UTC')::date,
 max_active_operations integer not null default 3 check(max_active_operations between 1 and 100),max_active_operations_per_user integer not null default 1 check(max_active_operations_per_user between 1 and 20),
 updated_at timestamptz not null default clock_timestamp()
);
insert into public.organization_ai_budgets(org_id) select id from public.organizations on conflict do nothing;
create function private.initialize_org_ai_budget() returns trigger language plpgsql security definer set search_path='' as $$ begin insert into public.organization_ai_budgets(org_id) values(new.id) on conflict do nothing;return new;end $$;
create trigger organizations_initialize_ai_budget after insert on public.organizations for each row execute function private.initialize_org_ai_budget();

create table public.generation_operations(
 id uuid primary key default gen_random_uuid(),org_id uuid not null,proposal_id uuid not null,version_id uuid not null,
 kind text not null check(kind in ('generate_full','regenerate_section')),section_key text,
 requested_by uuid not null references public.profiles(id) on delete restrict,request_key uuid not null,
 request_fingerprint text not null check(request_fingerprint ~ '^[0-9a-f]{64}$'),context_fingerprint text not null check(context_fingerprint ~ '^[0-9a-f]{64}$'),
 base_revision bigint not null check(base_revision>=0),owner_epoch bigint not null check(owner_epoch>0),reserved_micros bigint not null default 0 check(reserved_micros>=0),
 editorial_instruction text not null default '' check(char_length(editorial_instruction)<=2000),
 status text not null default 'queued' check(status in ('queued','running','succeeded','failed','unknown','stale','accepted','discarded')),
 provider_mode text not null check(provider_mode in ('mock','anthropic')),model_id text,prompt_version text not null default 'proposal-prompt-v1',schema_version text not null default 'proposal-v1',
 attempt_count integer not null default 0 check(attempt_count between 0 and 20),worker_claim_id uuid,worker_claim_expires_at timestamptz,provider_started_at timestamptz,
 retryable boolean not null default false,last_error_code text,candidate_id uuid,created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),completed_at timestamptz,
 constraint generation_operations_section_ck check((kind='generate_full' and section_key is null) or (kind='regenerate_section' and section_key in ('executive_summary','objectives','solution','scope','deliverables','assumptions','next_steps'))),
 constraint generation_operations_proposal_fk foreign key(org_id,proposal_id) references public.proposals(org_id,id) on delete restrict,
 constraint generation_operations_version_fk foreign key(org_id,proposal_id,version_id) references public.proposal_versions(org_id,proposal_id,id) on delete restrict,
 constraint generation_operations_request_uq unique(org_id,requested_by,kind,request_key),constraint generation_operations_tenant_uq unique(org_id,id)
);
create unique index generation_operations_one_active_per_version on public.generation_operations(org_id,proposal_id,version_id) where status in ('queued','running','unknown');
create unique index generation_operations_request_fingerprint_uq on public.generation_operations(org_id,proposal_id,version_id,requested_by,request_fingerprint,context_fingerprint) where status in ('queued','running','unknown','succeeded');
create index generation_operations_status_idx on public.generation_operations(org_id,status,updated_at);
create index generation_operations_claim_idx on public.generation_operations(status,worker_claim_expires_at) where status='running';

create table public.generation_dispatch_outbox(
 id uuid primary key default gen_random_uuid(),org_id uuid not null,operation_id uuid not null,event_kind text not null default 'proposal/generation.requested',
 state text not null default 'pending' check(state in ('pending','dispatching','sent','failed')),attempts integer not null default 0 check(attempts between 0 and 100),
 next_attempt_at timestamptz not null default clock_timestamp(),claim_id uuid,claim_expires_at timestamptz,sent_at timestamptz,last_error_code text,
 created_at timestamptz not null default clock_timestamp(),updated_at timestamptz not null default clock_timestamp(),
 constraint generation_dispatch_operation_fk foreign key(org_id,operation_id) references public.generation_operations(org_id,id) on delete restrict,
 constraint generation_dispatch_event_uq unique(operation_id,event_kind),constraint generation_dispatch_tenant_uq unique(org_id,id)
);
create index generation_dispatch_due_idx on public.generation_dispatch_outbox(state,next_attempt_at,created_at);

create table public.generation_candidates(
 id uuid primary key default gen_random_uuid(),org_id uuid not null,operation_id uuid not null,proposal_id uuid not null,version_id uuid not null,
 requested_by uuid not null references public.profiles(id) on delete restrict,kind text not null check(kind in ('generate_full','regenerate_section')),section_key text,
 base_revision bigint not null,owner_epoch bigint not null,context_fingerprint text not null check(context_fingerprint ~ '^[0-9a-f]{64}$'),
 document jsonb not null,gaps jsonb not null default '[]'::jsonb check(jsonb_typeof(gaps)='array'),warnings jsonb not null default '[]'::jsonb check(jsonb_typeof(warnings)='array'),
 state text not null default 'pending' check(state in ('pending','accepted','discarded','stale')),model_id text,input_tokens integer,output_tokens integer,created_at timestamptz not null default clock_timestamp(),resolved_at timestamptz,
 constraint generation_candidate_operation_uq unique(operation_id),
 constraint generation_candidate_operation_fk foreign key(org_id,operation_id) references public.generation_operations(org_id,id) on delete restrict,
 constraint generation_candidate_proposal_fk foreign key(org_id,proposal_id) references public.proposals(org_id,id) on delete restrict,
 constraint generation_candidate_version_fk foreign key(org_id,proposal_id,version_id) references public.proposal_versions(org_id,proposal_id,id) on delete restrict,
 constraint generation_candidate_tenant_uq unique(org_id,id)
);
create index generation_candidates_proposal_idx on public.generation_candidates(org_id,proposal_id,created_at desc);

create table public.generation_usage_ledger(
 id uuid primary key default gen_random_uuid(),org_id uuid not null,operation_id uuid not null,user_id uuid not null references public.profiles(id) on delete restrict,
 attempt_no integer not null check(attempt_no>=0),provider_mode text not null check(provider_mode in ('mock','anthropic')),model_id text,
 input_tokens integer check(input_tokens is null or input_tokens>=0),output_tokens integer check(output_tokens is null or output_tokens>=0),
 reserved_micros bigint not null default 0 check(reserved_micros>=0),estimate_micros bigint check(estimate_micros is null or estimate_micros>=0),
 state text not null check(state in ('reserved','in_flight','settled','released','unknown','synthetic')),pricing_version text,created_at timestamptz not null default clock_timestamp(),settled_at timestamptz,
 constraint generation_usage_operation_fk foreign key(org_id,operation_id) references public.generation_operations(org_id,id) on delete restrict,
 constraint generation_usage_attempt_uq unique(operation_id,attempt_no)
);
create index generation_usage_org_idx on public.generation_usage_ledger(org_id,created_at desc);

alter table public.project_ai_budget enable row level security;
alter table public.organization_ai_budgets enable row level security;
alter table public.generation_operations enable row level security;
alter table public.generation_dispatch_outbox enable row level security;
alter table public.generation_candidates enable row level security;
alter table public.generation_usage_ledger enable row level security;
revoke all on public.project_ai_budget,public.organization_ai_budgets,public.generation_operations,public.generation_dispatch_outbox,public.generation_candidates,public.generation_usage_ledger from public,anon,authenticated;
grant select on public.generation_operations,public.generation_candidates,public.generation_usage_ledger to authenticated;
-- Match Phase 2 proposal visibility: tenant membership alone must not expose a
-- salesperson's operation, candidate text, or usage metadata for another owner.
create policy generation_operations_authorized_proposal_read on public.generation_operations for select to authenticated using(
 private.is_active_member(org_id) and exists(
  select 1 from public.proposals p where p.org_id=generation_operations.org_id and p.id=generation_operations.proposal_id
   and (private.current_role(p.org_id) in ('owner','admin','manager') or p.owner_id=(select auth.uid()) or p.created_by=(select auth.uid()))
 )
);
create policy generation_candidates_authorized_proposal_read on public.generation_candidates for select to authenticated using(
 private.is_active_member(org_id) and exists(
  select 1 from public.proposals p where p.org_id=generation_candidates.org_id and p.id=generation_candidates.proposal_id
   and (private.current_role(p.org_id) in ('owner','admin','manager') or p.owner_id=(select auth.uid()) or p.created_by=(select auth.uid()))
 )
);
create policy generation_usage_authorized_proposal_read on public.generation_usage_ledger for select to authenticated using(
 private.is_active_member(org_id) and exists(
  select 1 from public.generation_operations g join public.proposals p on p.org_id=g.org_id and p.id=g.proposal_id
  where g.org_id=generation_usage_ledger.org_id and g.id=generation_usage_ledger.operation_id
   and (private.current_role(p.org_id) in ('owner','admin','manager') or p.owner_id=(select auth.uid()) or p.created_by=(select auth.uid()))
 )
);

create function private.generation_context(p_org_id uuid,p_proposal_id uuid,p_version_id uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('organization',jsonb_build_object('name',o.display_name,'currency_default',(select s.currency_default from public.organization_settings s where s.org_id=p_org_id)),'template',jsonb_build_object('name','proposal-template','schema_version','proposal-v1','section_keys',jsonb_build_array('executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps')),'client',jsonb_build_object('company_name',c.company_name,'contact_name',c.contact_name,'industry',c.industry),
 'proposal',jsonb_build_object('title',p.title,'owner_epoch',p.owner_epoch,'version_id',v.id,'revision',v.revision),'intake',v.intake,'commercial',v.commercial,'document',v.proposal_document,
 'evidence',coalesce((select jsonb_agg(jsonb_build_object('source_id','evidence:'||f.id::text,'name',f.original_name,'text',left(f.extracted_text,12000)) order by f.id) from public.supporting_files f where f.org_id=p_org_id and f.proposal_id=p_proposal_id and f.version_id=p_version_id and f.state='ready' and f.extracted_text is not null),'[]'::jsonb))
 from public.proposals p join public.proposal_versions v on v.org_id=p.org_id and v.proposal_id=p.id and v.id=p_version_id
 join public.clients c on c.org_id=p.org_id and c.id=p.client_id join public.organizations o on o.id=p_org_id where p.org_id=p_org_id and p.id=p_proposal_id
$$;

create function public.create_generation_operation(
 p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_kind text,p_section_key text,p_client_instance_id uuid,p_token_hash_hex text,p_fence bigint,p_owner_epoch bigint,p_expected_revision bigint,p_request_key uuid,p_request_fingerprint text,p_editorial_instruction text default ''
) returns table(operation_id uuid,status text,context_fingerprint text,provider_mode text)
language plpgsql security definer set search_path='' as $$
 declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_project public.project_ai_budget%rowtype;v_budget public.organization_ai_budgets%rowtype;v_ctx jsonb;v_fp text;v_existing public.generation_operations%rowtype;v_cost bigint;v_org_count integer;v_user_count integer;v_operation_id uuid;v_month date:=date_trunc('month',clock_timestamp() at time zone 'UTC')::date;
begin
 if v_actor is null or not private.is_active_member(p_org_id) then raise exception 'generation access denied' using errcode='42501';end if;
 if p_kind not in ('generate_full','regenerate_section') or (p_kind='generate_full' and p_section_key is not null) or (p_kind='regenerate_section' and p_section_key not in ('executive_summary','objectives','solution','scope','deliverables','assumptions','next_steps')) or p_request_fingerprint !~ '^[0-9a-f]{64}$' or char_length(coalesce(p_editorial_instruction,''))>2000 then raise exception 'invalid generation request' using errcode='22023';end if;
 -- Architecture lock order: organization/membership -> proposal -> version -> human lease -> operation -> budgets.
 perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
 perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
 select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
 if not found or v_p.status<>'draft' or v_p.archived_at is not null or v_p.owner_id<>v_actor or v_p.owner_epoch<>p_owner_epoch or v_p.current_version_id<>p_version_id then raise exception 'proposal is not editable by this user' using errcode='42501';end if;
 select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
 if not found or v_v.revision<>p_expected_revision then raise exception 'draft revision changed' using errcode='40001';end if;
 perform 1 from public.draft_edit_leases l where l.org_id=p_org_id and l.proposal_id=p_proposal_id and l.version_id=p_version_id and l.holder_id=v_actor and l.client_instance_id=p_client_instance_id and l.token_hash=decode(p_token_hash_hex,'hex') and l.fence=p_fence and l.owner_epoch=p_owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp() for update;
 if not found then raise exception 'editing lease required' using errcode='42501';end if;
 v_ctx:=private.generation_context(p_org_id,p_proposal_id,p_version_id);
  if v_ctx is null or (not exists(select 1 from jsonb_each_text(case when jsonb_typeof(v_ctx->'intake')='object' then v_ctx->'intake' else '{}'::jsonb end) i where i.key in ('client_needs_summary','project_scope','goals_and_objectives','recommended_services') and nullif(btrim(i.value),'') is not null) and jsonb_array_length(coalesce(v_ctx->'evidence','[]'::jsonb))=0) then raise exception 'add meaningful intake or supporting evidence before generation' using errcode='22023';end if;
 if char_length(v_ctx::text)>50000 then raise exception 'generation context exceeds configured limit' using errcode='22001';end if;
 v_fp:=encode(extensions.digest(convert_to(v_ctx::text,'UTF8'),'sha256'),'hex');
  select * into v_existing from public.generation_operations g where g.org_id=p_org_id and g.requested_by=v_actor and g.kind=p_kind and g.request_key=p_request_key;
  if found then if v_existing.request_fingerprint<>p_request_fingerprint or v_existing.context_fingerprint<>v_fp then raise exception 'idempotency key reused with different request or context' using errcode='23505';end if;return query select v_existing.id,v_existing.status,v_existing.context_fingerprint,v_existing.provider_mode;return;end if;
  select * into v_existing from public.generation_operations g where g.org_id=p_org_id and g.proposal_id=p_proposal_id and g.version_id=p_version_id and g.requested_by=v_actor and g.request_fingerprint=p_request_fingerprint and g.context_fingerprint=v_fp and g.status in ('queued','running','unknown','succeeded') order by g.created_at desc limit 1;
  if found then return query select v_existing.id,v_existing.status,v_existing.context_fingerprint,v_existing.provider_mode;return;end if;
 select * into v_project from public.project_ai_budget b where b.singleton for update;
 select * into v_budget from public.organization_ai_budgets b where b.org_id=p_org_id for update;
  if not found then raise exception 'organization budget unavailable' using errcode='55000';end if;
  if v_budget.period_start<v_month then update public.organization_ai_budgets set committed_micros=0,period_start=v_month,updated_at=clock_timestamp() where org_id=p_org_id returning * into v_budget;end if;
 if not found or not v_project.generation_enabled or not v_budget.generation_enabled then raise exception 'AI generation disabled' using errcode='55000';end if;
 select count(*) into v_org_count from public.generation_operations g where g.org_id=p_org_id and g.status in ('queued','running','unknown');
 select count(*) into v_user_count from public.generation_operations g where g.org_id=p_org_id and g.requested_by=v_actor and g.status in ('queued','running','unknown');
 if v_org_count>=v_budget.max_active_operations or v_user_count>=v_budget.max_active_operations_per_user then raise exception 'generation concurrency limit reached' using errcode='53300';end if;
 v_cost:=0;
 if v_project.provider_mode='anthropic' then v_cost:=least(v_project.max_operation_micros,v_budget.max_operation_micros);if v_cost<=0 or v_project.cap_micros<=0 or v_budget.monthly_cap_micros<=0 or v_project.committed_micros+v_project.reserved_micros+v_cost>v_project.cap_micros or v_budget.committed_micros+v_budget.reserved_micros+v_cost>v_budget.monthly_cap_micros then raise exception 'AI budget unavailable or exhausted' using errcode='P0001';end if;end if;
 insert into public.generation_operations(org_id,proposal_id,version_id,kind,section_key,requested_by,request_key,request_fingerprint,context_fingerprint,base_revision,owner_epoch,editorial_instruction,provider_mode,reserved_micros)
  values(p_org_id,p_proposal_id,p_version_id,p_kind,p_section_key,v_actor,p_request_key,p_request_fingerprint,v_fp,v_v.revision,v_p.owner_epoch,coalesce(p_editorial_instruction,''),v_project.provider_mode,v_cost) returning id into v_operation_id;
  operation_id:=v_operation_id;
 status:='queued';context_fingerprint:=v_fp;provider_mode:=v_project.provider_mode;
  insert into public.generation_dispatch_outbox(org_id,operation_id) values(p_org_id,v_operation_id);
 if v_cost>0 then update public.project_ai_budget set reserved_micros=reserved_micros+v_cost where singleton;update public.organization_ai_budgets set reserved_micros=reserved_micros+v_cost where org_id=p_org_id;end if;
  insert into public.generation_usage_ledger(org_id,operation_id,user_id,attempt_no,provider_mode,reserved_micros,state) values(p_org_id,v_operation_id,v_actor,0,v_project.provider_mode,v_cost,case when v_project.provider_mode='mock' then 'synthetic' else 'reserved' end);
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id) values(p_org_id,v_actor,'generation.queued','generation_operation',v_operation_id,jsonb_build_object('kind',p_kind,'request_key',p_request_key),p_proposal_id,p_version_id,v_operation_id);
 return next;
end $$;

