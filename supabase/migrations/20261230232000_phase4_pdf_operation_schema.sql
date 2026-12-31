-- Phase 4 PDF export uses the Phase 3 durable operation and outbox tables.
alter table public.generation_operations drop constraint generation_operations_kind_check;
alter table public.generation_operations add constraint generation_operations_kind_check check (kind in ('generate_full','regenerate_section','export_pdf'));
alter table public.generation_operations drop constraint generation_operations_section_ck;
alter table public.generation_operations add constraint generation_operations_section_ck check (
  (kind='generate_full' and section_key is null)
  or (kind='regenerate_section' and section_key in ('executive_summary','objectives','solution','scope','deliverables','assumptions','next_steps'))
  or (kind='export_pdf' and section_key is null)
);
alter table public.generation_operations drop constraint generation_operations_provider_mode_check;
alter table public.generation_operations add constraint generation_operations_provider_mode_check check (provider_mode in ('mock','anthropic','system'));

alter table public.approval_decisions add constraint approval_decisions_tenant_id_uq unique(org_id,proposal_id,version_id,id);

create table public.proposal_pdf_export_details (
  org_id uuid not null,
  proposal_id uuid not null,
  version_id uuid not null,
  operation_id uuid not null,
  requested_by uuid not null,
  approved_content_hash bytea not null check (octet_length(approved_content_hash)=32),
  renderer_version text not null check (renderer_version ~ '^pdfkit-[0-9]+\.[0-9]+\.[0-9]+\+template-[0-9]+$'),
  template_version text not null check (template_version='proposal-template-v1'),
  state text not null default 'queued' check (state in ('queued','running','ready','failed','unknown','stale')),
  artifact_id uuid,
  attempt_count integer not null default 0 check (attempt_count between 0 and 20),
  retryable boolean not null default false,
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z0-9_]{1,80}$'),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz,
  primary key (org_id,operation_id),
  unique (operation_id),
  unique (org_id,proposal_id,version_id,approved_content_hash,renderer_version,template_version),
  foreign key (org_id,proposal_id,version_id) references public.proposal_versions(org_id,proposal_id,id) on delete restrict,
  foreign key (org_id,operation_id) references public.generation_operations(org_id,id) on delete restrict,
  foreign key (org_id,requested_by) references public.memberships(org_id,user_id) on delete restrict
);
create index proposal_pdf_exports_state_idx on public.proposal_pdf_export_details(org_id,state,updated_at desc);

create table public.proposal_pdf_artifacts (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null,
  proposal_id uuid not null,
  version_id uuid not null,
  export_operation_id uuid not null,
  approval_decision_id uuid not null,
  approved_content_hash bytea not null check (octet_length(approved_content_hash)=32),
  renderer_version text not null,
  template_version text not null,
  storage_path text not null unique,
  pdf_sha256 bytea not null check (octet_length(pdf_sha256)=32),
  byte_size bigint not null check (byte_size between 1 and 20971520),
  state text not null default 'reserved' check (state in ('reserved','ready','stale','failed')),
  created_at timestamptz not null default clock_timestamp(),
  ready_at timestamptz,
  unique (org_id,id),
  unique (org_id,proposal_id,version_id,approved_content_hash,renderer_version,template_version),
  foreign key (org_id,proposal_id,version_id) references public.proposal_versions(org_id,proposal_id,id) on delete restrict,
  foreign key (org_id,export_operation_id) references public.proposal_pdf_export_details(org_id,operation_id) on delete restrict,
  foreign key (org_id,proposal_id,version_id,approval_decision_id) references public.approval_decisions(org_id,proposal_id,version_id,id) on delete restrict
);
create index proposal_pdf_artifacts_version_idx on public.proposal_pdf_artifacts(org_id,proposal_id,version_id,created_at desc);
alter table public.proposal_pdf_export_details add constraint proposal_pdf_export_artifact_fk foreign key(org_id,artifact_id) references public.proposal_pdf_artifacts(org_id,id) on delete restrict;

alter table public.proposal_pdf_export_details enable row level security;
alter table public.proposal_pdf_artifacts enable row level security;
revoke all on public.proposal_pdf_export_details,public.proposal_pdf_artifacts from public,anon,authenticated,service_role;
-- Metadata is only returned from guarded, no-store RPCs; direct table reads would
-- expose internal storage paths and are therefore intentionally unavailable.

do $$
begin
  if exists(select 1 from storage.buckets b where b.id='proposal-artifacts'
      and (b.public is distinct from false or b.file_size_limit is distinct from 20971520 or b.allowed_mime_types is distinct from array['application/pdf']::text[])) then
    raise exception 'proposal-artifacts bucket already exists with unreviewed configuration';
  end if;
  insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
    values('proposal-artifacts','proposal-artifacts',false,20971520,array['application/pdf']::text[])
    on conflict(id) do nothing;
end $$;
comment on table public.proposal_pdf_artifacts is 'Private, immutable PDF artifact metadata. Downloads use a guarded server stream; no client Storage policy exists for proposal-artifacts.';
comment on column public.proposal_pdf_artifacts.approved_content_hash is 'Hash of the exact frozen proposal envelope; distinct from pdf_sha256.';

create function private.can_export_approved_version(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_actor_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(
    select 1 from public.proposals p
    join public.proposal_versions v on v.org_id=p.org_id and v.proposal_id=p.id and v.id=p.current_version_id
    join public.memberships m on m.org_id=p.org_id and m.user_id=p_actor_id and m.status='active'
    join public.approval_decisions d on d.org_id=v.org_id and d.proposal_id=v.proposal_id and d.version_id=v.id and d.decision='approved'
    where p.org_id=p_org_id and p.id=p_proposal_id and v.id=p_version_id and p.status='approved' and p.archived_at is null
      and v.submitted_at is not null and v.snapshot_hash is not null and v.snapshot_hash=private.proposal_snapshot_hash(v.frozen_snapshot)
      and d.content_hash=v.snapshot_hash
      and (m.role in ('owner','admin','manager') or (m.role='sales_rep' and p.owner_id=p_actor_id))
  )
$$;
revoke all on function private.can_export_approved_version(uuid,uuid,uuid,uuid) from public,anon;

-- The common outbox dispatcher must retain event_kind so both generation and PDF
-- events use the existing durable operation/outbox path.
drop function public.claim_generation_outbox(integer);
create function public.claim_generation_outbox(p_limit integer default 25)
returns table(outbox_id uuid,operation_id uuid,claim_id uuid,event_kind text)
language plpgsql security definer set search_path='' as $$
declare v_row record;v_claim uuid;
begin
  if p_limit<1 or p_limit>100 then raise exception 'invalid batch size' using errcode='22023'; end if;
  for v_row in
    select d.id,d.operation_id,d.event_kind
    from public.generation_dispatch_outbox d
    join public.generation_operations g on g.org_id=d.org_id and g.id=d.operation_id
    where d.attempts<10 and ((d.state in ('pending','failed') and d.next_attempt_at<=clock_timestamp()) or (d.state='dispatching' and d.claim_expires_at<=clock_timestamp())) and g.status='queued'
    order by d.created_at for update of d skip locked limit p_limit
  loop
    v_claim:=extensions.gen_random_uuid();
    update public.generation_dispatch_outbox set state='dispatching',claim_id=v_claim,claim_expires_at=clock_timestamp()+interval '1 minute',attempts=attempts+1,updated_at=clock_timestamp() where id=v_row.id;
    outbox_id:=v_row.id;operation_id:=v_row.operation_id;claim_id:=v_claim;event_kind:=v_row.event_kind;return next;
  end loop;
end $$;
revoke all on function public.claim_generation_outbox(integer) from public,anon,authenticated;
grant execute on function public.claim_generation_outbox(integer) to service_role;

-- Reuse the Phase 3 worker claim while adding a separate approved-export guard.
create or replace function public.claim_generation_operation(p_operation_id uuid,p_claim_id uuid)
returns table(operation_id uuid,org_id uuid,proposal_id uuid,version_id uuid,claim_id uuid)
language plpgsql security definer set search_path='' as $$
declare v_hint public.generation_operations%rowtype;v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_m public.memberships%rowtype;v_project public.project_ai_budget%rowtype;v_budget public.organization_ai_budgets%rowtype;v_export public.proposal_pdf_export_details%rowtype;
begin
  select * into v_hint from public.generation_operations g where g.id=p_operation_id;
  if not found then return; end if;
  perform 1 from public.organizations o where o.id=v_hint.org_id and o.state='active' for key share;
  select * into v_m from public.memberships m where m.org_id=v_hint.org_id and m.user_id=v_hint.requested_by and m.status='active' for share;
  select * into v_p from public.proposals p where p.org_id=v_hint.org_id and p.id=v_hint.proposal_id for update;
  select * into v_v from public.proposal_versions v where v.org_id=v_hint.org_id and v.proposal_id=v_hint.proposal_id and v.id=v_hint.version_id for update;
  select * into v_hint from public.generation_operations g where g.id=p_operation_id for update;
  if v_hint.kind='export_pdf' then
    select * into v_export from public.proposal_pdf_export_details e where e.org_id=v_hint.org_id and e.operation_id=v_hint.id for update;
    if v_m.user_id is null or v_export.operation_id is null or v_p.id is null or v_v.id is null
      or v_export.requested_by<>v_hint.requested_by or v_export.state not in ('queued','running')
      or v_p.current_version_id<>v_hint.version_id or v_v.revision<>v_hint.base_revision
      or v_export.approved_content_hash is distinct from v_v.snapshot_hash
      or not private.can_export_approved_version(v_hint.org_id,v_hint.proposal_id,v_hint.version_id,v_hint.requested_by) then
      update public.generation_operations as go set status='stale',retryable=false,last_error_code='approved_export_authorization_changed',completed_at=clock_timestamp(),updated_at=clock_timestamp() where go.id=p_operation_id and go.status in ('queued','running');
      update public.proposal_pdf_export_details as e set state='stale',retryable=false,last_error_code='approved_export_authorization_changed',completed_at=clock_timestamp(),updated_at=clock_timestamp() where e.org_id=v_hint.org_id and e.operation_id=p_operation_id and e.state in ('queued','running');
      insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id,correlation_id)
        values(v_hint.org_id,null,'proposal.pdf_export_stale','pdf_export_operation',p_operation_id,jsonb_build_object('reason','authorization_or_version_changed'),v_hint.proposal_id,v_hint.version_id,p_operation_id);
      return;
    end if;
  else
    if v_m.user_id is null or v_p.id is null or v_v.id is null or v_p.status<>'draft' or v_p.archived_at is not null or v_p.owner_id<>v_hint.requested_by or v_p.owner_epoch<>v_hint.owner_epoch or v_p.current_version_id<>v_hint.version_id or v_v.revision<>v_hint.base_revision or encode(extensions.digest(convert_to(private.generation_context(v_hint.org_id,v_hint.proposal_id,v_hint.version_id)::text,'UTF8'),'sha256'),'hex')<>v_hint.context_fingerprint then
      if v_hint.provider_started_at is not null then
        update public.generation_operations as go set status='unknown',retryable=false,last_error_code='provider_outcome_unknown_after_context_change',updated_at=clock_timestamp() where go.id=p_operation_id and go.status in ('queued','running');
        update public.generation_usage_ledger gl set state='unknown' where gl.operation_id=p_operation_id and gl.state='in_flight';
      else
        update public.generation_operations as go set status='stale',retryable=false,last_error_code='authorization_or_context_changed',completed_at=clock_timestamp(),updated_at=clock_timestamp() where go.id=p_operation_id and go.status in ('queued','running');
        if v_hint.provider_mode='anthropic' then
          select * into v_project from public.project_ai_budget where singleton for update;
          select * into v_budget from public.organization_ai_budgets as b where b.org_id=v_hint.org_id for update;
          update public.project_ai_budget as b set reserved_micros=greatest(0,b.reserved_micros-v_hint.reserved_micros) where b.singleton;
          update public.organization_ai_budgets as b set reserved_micros=greatest(0,b.reserved_micros-v_hint.reserved_micros) where b.org_id=v_hint.org_id;
        end if;
        update public.generation_usage_ledger gl set state=case when gl.provider_mode='mock' then 'synthetic' else 'released' end,settled_at=clock_timestamp() where gl.operation_id=p_operation_id and gl.state in ('reserved','in_flight');
      end if;
      return;
    end if;
    if v_hint.provider_started_at is not null then
      update public.generation_operations as go set status='unknown',retryable=false,last_error_code='provider_outcome_unknown',updated_at=clock_timestamp() where go.id=p_operation_id and go.status='running';
      update public.generation_usage_ledger gl set state='unknown' where gl.operation_id=p_operation_id and gl.state='in_flight';
      return;
    end if;
  end if;
  if not (v_hint.status='queued' or (v_hint.status='running' and v_hint.worker_claim_expires_at<clock_timestamp())) then return; end if;
  update public.generation_operations as go set status='running',attempt_count=go.attempt_count+1,worker_claim_id=p_claim_id,worker_claim_expires_at=clock_timestamp()+interval '3 minutes',updated_at=clock_timestamp()
    where go.id=p_operation_id and (go.status='queued' or (go.status='running' and go.worker_claim_expires_at<clock_timestamp()));
  if not found then return; end if;
  if v_hint.kind='export_pdf' then update public.proposal_pdf_export_details as e set state='running',attempt_count=e.attempt_count+1,updated_at=clock_timestamp() where e.org_id=v_hint.org_id and e.operation_id=p_operation_id; end if;
  operation_id:=p_operation_id;org_id:=v_hint.org_id;proposal_id:=v_hint.proposal_id;version_id:=v_hint.version_id;claim_id:=p_claim_id;return next;
end $$;

revoke all on function public.claim_generation_operation(uuid,uuid) from public,anon,authenticated;
grant execute on function public.claim_generation_operation(uuid,uuid) to service_role;
