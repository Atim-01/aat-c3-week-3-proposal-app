-- Phase 5 immutable release records, draft email preferences, and durable mock/live-disabled delivery operations.
-- No existing Phase 1-4 table is dropped or rewritten.

create table public.proposal_delivery_preferences (
  org_id uuid not null,
  proposal_id uuid not null,
  version_id uuid not null,
  delivery_mode text not null default 'export_only' check (delivery_mode in ('export_only','email')),
  recipient_email text,
  email_confirmed boolean not null default false,
  email_subject text,
  email_body text,
  confirmed_by uuid,
  confirmed_at timestamptz,
  updated_by uuid not null,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (org_id,proposal_id,version_id),
  foreign key (org_id,proposal_id,version_id) references public.proposal_versions(org_id,proposal_id,id) on delete restrict,
  foreign key (org_id,updated_by) references public.memberships(org_id,user_id) on delete restrict,
  foreign key (org_id,confirmed_by) references public.memberships(org_id,user_id) on delete restrict,
  constraint proposal_delivery_preferences_email_pair check (
    (delivery_mode='export_only' and recipient_email is null and not email_confirmed and email_subject is null and email_body is null and confirmed_by is null and confirmed_at is null)
    or (delivery_mode='email' and recipient_email is not null and email_confirmed and email_subject is not null and email_body is not null and confirmed_by is not null and confirmed_at is not null)
  ),
  constraint proposal_delivery_preferences_email_format check (recipient_email is null or (recipient_email=lower(btrim(recipient_email)) and recipient_email ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$' and char_length(recipient_email)<=320)),
  constraint proposal_delivery_preferences_subject_bounds check (email_subject is null or (char_length(btrim(email_subject)) between 1 and 180 and email_subject !~ '[[:cntrl:]]')),
  constraint proposal_delivery_preferences_body_bounds check (email_body is null or (char_length(btrim(email_body)) between 1 and 12000 and email_body !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'))
);

create table public.proposal_delivery_operations (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null,
  proposal_id uuid not null,
  version_id uuid not null,
  artifact_id uuid not null,
  requested_by uuid not null,
  channel text not null check (channel in ('email','external_recorded')),
  status text not null default 'queued' check (status in ('queued','sending','accepted','delivered','confirmed','failed','bounced','unknown','external_recorded','stale','cancelled')),
  request_key uuid not null,
  request_fingerprint text not null check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  approved_content_hash bytea not null check (octet_length(approved_content_hash)=32),
  pdf_sha256 bytea not null check (octet_length(pdf_sha256)=32),
  byte_size bigint not null check (byte_size between 1 and 20971520),
  recipient_email text,
  email_subject text,
  email_body text,
  provider_mode text check (provider_mode is null or provider_mode in ('mock','resend')),
  external_method text check (external_method is null or external_method in ('existing_email','secure_portal','in_person','paper','other')),
  external_reported_at timestamptz,
  external_reason text,
  external_note text,
  provider_call_started_at timestamptz,
  provider_message_id text,
  provider_accepted_at timestamptz,
  provider_delivered_at timestamptz,
  attempt_count integer not null default 0 check (attempt_count between 0 and 20),
  worker_claim_id uuid,
  worker_claim_expires_at timestamptz,
  retryable boolean not null default false,
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z0-9_]{1,80}$'),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz,
  unique (org_id,id),
  unique (org_id,request_key),
  unique (provider_message_id),
  foreign key (org_id,proposal_id,version_id) references public.proposal_versions(org_id,proposal_id,id) on delete restrict,
  foreign key (org_id,artifact_id) references public.proposal_pdf_artifacts(org_id,id) on delete restrict,
  foreign key (org_id,requested_by) references public.memberships(org_id,user_id) on delete restrict,
  constraint proposal_delivery_email_snapshot_ck check (
    (channel='email' and recipient_email is not null and email_subject is not null and email_body is not null and provider_mode is not null and external_method is null and external_reported_at is null)
    or (channel='external_recorded' and recipient_email is null and email_subject is null and email_body is null and provider_mode is null and external_method is not null and external_reported_at is not null and external_reason is not null)
  ),
  constraint proposal_delivery_worker_claim_pair_ck check ((worker_claim_id is null)=(worker_claim_expires_at is null)),
  constraint proposal_delivery_provider_receipt_ck check (provider_message_id is null or (channel='email' and provider_call_started_at is not null)),
  constraint proposal_delivery_email_text_ck check (
    (recipient_email is null or (recipient_email=lower(btrim(recipient_email)) and recipient_email ~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$' and char_length(recipient_email)<=320))
    and (email_subject is null or (char_length(btrim(email_subject)) between 1 and 180 and email_subject !~ '[[:cntrl:]]'))
    and (email_body is null or (char_length(btrim(email_body)) between 1 and 12000 and email_body !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'))
  ),
  constraint proposal_delivery_external_text_ck check (
    (external_method is null or external_reason is not null and char_length(btrim(external_reason)) between 8 and 500)
    and (external_note is null or (char_length(external_note)<=1000 and external_note !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'))
  )
);

create unique index proposal_delivery_one_release_per_version
  on public.proposal_delivery_operations(org_id,proposal_id,version_id)
  where status in ('queued','sending','accepted','delivered','confirmed','bounced','unknown','external_recorded');
create index proposal_delivery_operations_status_idx on public.proposal_delivery_operations(org_id,status,updated_at desc);
create index proposal_delivery_operations_actor_idx on public.proposal_delivery_operations(org_id,requested_by,created_at desc);

create table public.proposal_delivery_dispatch_outbox (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null,
  operation_id uuid not null,
  event_kind text not null check (event_kind='proposal/delivery.email.requested'),
  state text not null default 'pending' check (state in ('pending','dispatching','sent','failed')),
  attempts integer not null default 0 check (attempts between 0 and 10),
  next_attempt_at timestamptz not null default clock_timestamp(),
  claim_id uuid,
  claim_expires_at timestamptz,
  sent_at timestamptz,
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z0-9_]{1,80}$'),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (org_id,operation_id),
  foreign key (org_id,operation_id) references public.proposal_delivery_operations(org_id,id) on delete restrict,
  constraint proposal_delivery_outbox_claim_pair_ck check ((claim_id is null)=(claim_expires_at is null))
);
create index proposal_delivery_outbox_dispatch_idx on public.proposal_delivery_dispatch_outbox(state,next_attempt_at,created_at);

create table public.proposal_delivery_events (
  id uuid primary key default extensions.gen_random_uuid(),
  org_id uuid not null,
  operation_id uuid not null,
  actor_id uuid,
  event_kind text not null check (event_kind in ('intent_created','external_recorded','provider_started','provider_accepted','provider_delivered','provider_bounced','provider_failed','outcome_unknown','resolved_no_effect','resolved_accepted','retry_requested','cancelled','stale')),
  event_key text,
  provider_message_id text,
  occurred_at timestamptz not null default clock_timestamp(),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata)='object' and pg_column_size(metadata)<=8192),
  unique (org_id,id),
  foreign key (org_id,operation_id) references public.proposal_delivery_operations(org_id,id) on delete restrict,
  foreign key (org_id,actor_id) references public.memberships(org_id,user_id) on delete restrict
);
create unique index proposal_delivery_provider_event_uq on public.proposal_delivery_events(event_key) where event_key is not null;
create index proposal_delivery_events_history_idx on public.proposal_delivery_events(org_id,operation_id,occurred_at desc,id);

alter table public.proposal_delivery_preferences enable row level security;
alter table public.proposal_delivery_operations enable row level security;
alter table public.proposal_delivery_dispatch_outbox enable row level security;
alter table public.proposal_delivery_events enable row level security;
revoke all on public.proposal_delivery_preferences,public.proposal_delivery_operations,public.proposal_delivery_dispatch_outbox,public.proposal_delivery_events from public,anon,authenticated,service_role;

create trigger proposal_delivery_events_append_only before update or delete on public.proposal_delivery_events for each row execute function private.guard_append_only_review_record();

comment on table public.proposal_delivery_preferences is 'Lease-fenced mutable draft-only recipient and plain-text email snapshot. It is frozen through the Phase 4 approval envelope.';
comment on table public.proposal_delivery_operations is 'Durable, tenant-scoped release/email operation. Worker claims are independent of human draft leases.';
comment on table public.proposal_delivery_dispatch_outbox is 'Transactional email event outbox. Event data contains only operation IDs.';
comment on table public.proposal_delivery_events is 'Append-only delivery/release history; event metadata excludes raw message payloads and credentials.';
