# Hosted and final-release validation gates

## Current boundary

No hosted project was intentionally queried or modified in this Phase 5 task. No hosted migration, live Claude request, real email, Inngest Cloud event, or deployment was performed. The last owner-reported hosted state was Phase 1 and Phase 2 only; that is historical evidence and is not a current preflight. Treat the hosted project as unknown until an owner-authorized, read-only check is run.

The approved HTML reference remains a separate owner deliverable. The final deployed/browser acceptance pass belongs after that UI is integrated; it is not part of this local implementation.

## Hosted Supabase preflight (read-only, owner-run after approval)

Before any hosted migration procedure is considered, confirm the intended `proposal-platform` ref `aqzcckdcstatiqhqqdmp` in the Supabase dashboard/CLI, inspect current migration history, compare the exact local migration fingerprints in `docs/phase5-evidence-matrix.md`, and check the complete pending set. The expected local repository contains 22 ordered versions from `20261229100000` through `20261231235000`. Never infer current hosted history from the Phase 2 result or from local replay.

Run read-only catalog queries in the SQL editor. Do not run a write/DDL query from this checklist.

```sql
-- Exact recorded migration versions.
select version
from supabase_migrations.schema_migrations
order by version;

-- Tenant tables and RLS state. draft_edit_leases is intentionally RLS-enabled
-- without FORCE RLS: its postgres-owned SECURITY DEFINER lease RPCs are the
-- guarded access boundary; authenticated and anon still have no direct SELECT.
select n.nspname as schema_name, c.relname as table_name,
       c.relrowsecurity as rls_enabled, c.relforcerowsecurity as force_rls,
       pg_get_userbyid(c.relowner) as owner,
       has_table_privilege('authenticated', c.oid, 'SELECT') as authenticated_select,
       has_table_privilege('anon', c.oid, 'SELECT') as anon_select
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
  and c.relname in (
    'organizations','memberships','clients','proposals','proposal_versions',
    'supporting_files','draft_edit_leases','generation_operations',
    'generation_outbox','generation_candidates','generation_usage_ledger',
    'proposal_delivery_preferences','proposal_delivery_operations',
    'proposal_delivery_dispatch_outbox','proposal_delivery_events'
  )
order by c.relname;

-- Phase 5 table policies. Internal intent/outbox/event tables are expected to
-- have RLS enabled and no direct authenticated/anon table access.
select schemaname, tablename, policyname, roles, cmd, qual, with_check
from pg_policies
where schemaname = 'public'
  and tablename in (
    'proposal_delivery_preferences','proposal_delivery_operations',
    'proposal_delivery_dispatch_outbox','proposal_delivery_events'
  )
order by tablename, policyname;

-- Guarded Phase 3–5 public RPC definitions and direct execute grants.
select n.nspname as schema_name, p.proname as function_name,
       pg_get_function_identity_arguments(p.oid) as arguments,
       p.prosecdef as security_definer, p.proconfig as function_settings,
       pg_get_userbyid(p.proowner) as owner,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute,
       has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_execute
from pg_proc p
join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public'
  and p.proname in (
    'save_proposal_delivery_preferences','get_proposal_delivery_preferences',
    'record_external_proposal_delivery_verified','create_proposal_email_delivery_intent',
    'get_proposal_delivery_preview','list_proposal_delivery_history',
    'claim_proposal_delivery_outbox','finish_proposal_delivery_outbox',
    'claim_proposal_email_delivery','mark_proposal_email_provider_started',
    'finish_proposal_email_delivery','reconcile_proposal_delivery_operations',
    'resolve_proposal_email_unknown','retry_proposal_email_delivery',
    'get_phase5_operations_overview'
  )
order by p.proname, pg_get_function_identity_arguments(p.oid);

-- Private bucket configuration; do not inspect or export real object names.
select id, public, file_size_limit, allowed_mime_types
from storage.buckets
where id in ('proposal-evidence','proposal-artifacts')
order by id;

-- Expected private Storage policy names and commands.
select schemaname, tablename, policyname, roles, cmd, qual, with_check
from pg_policies
where schemaname = 'storage' and tablename = 'objects'
  and policyname in (
    'proposal_evidence_select','proposal_evidence_insert','proposal_evidence_delete',
    'proposal_artifacts_select','proposal_artifacts_insert'
  )
order by policyname;
```

Expected catalog behavior must be compared with the exact current migrations, not guessed from this checklist. In particular, Phase 5 internal tables deliberately have no direct client grants; worker RPCs are `service_role` only; user RPCs have least-privilege authenticated grants and authorization checks. Verify `SECURITY DEFINER` functions use an empty `search_path`. Verify the Phase 1/2 policies, legacy delete denial, Phase 3 lease/operation protections, and Phase 4 approval/artifact protections remain present.

After the catalog output is reviewed, any future migration apply requires all of the following as a separate owner-approved action:

1. A fresh, exact project-target verification with no other linked project selected.
2. Fingerprints for all reviewed Phase 3, 4, and 5 migration files; already-applied files remain byte-identical.
3. A fresh CLI history/dry-run whose pending list matches the exact expected next phase set in order. If Phase 3 history differs, stop before Phase 4/5. Do not repair history or retry on ambiguous output.
4. A fresh database backup/restore point and a reviewed recovery plan. Do not use a hosted reset or destructive rollback. Make additive compatible fixes forward-only.
5. Masked database-password entry only if the approved CLI path requires it. Use a temporary process environment variable, clear it in `finally`, and never put it in arguments, chat, logs, scripts, or repository files.
6. Explicit typed approval for the exact migration set, entered only after target, fingerprints and pending versions are displayed.
7. After application, exact migration-history verification, the same catalog checks above, Storage settings/policies, then controlled authenticated synthetic smoke checks.

Do not use the local disposable test wrapper for hosted work. Its hard-coded target must remain the local project and it must fail closed if status differs.

## Future hosted functional smoke (not run)

After migrations are separately approved and catalog checks pass, an owner must provide authorized synthetic test sessions and a synthetic inbox. The minimal smoke should verify: authenticated workspace/member access; one synthetic proposal and exact approved snapshot; current ownership/independent approval; approved PDF export/download with hash; unauthorized and cross-tenant HTTP denial; external-delivery recording on synthetic data; and no live email unless a provider, sender, recipient allowlist and separate explicit send approval exist. Do not use client records or send a message to a real client.

## Real Claude gate (not run)

All Phase 5 local work and CI use `AI_PROVIDER=mock`. Real-Claude evidence is separate and requires fresh owner approval for the current supported model, a maximum call count, token limits, and a hard cost ceiling. Re-estimate current pricing from official Anthropic documentation at that time, including a safety buffer. A proposed two-call, `$0.15` ceiling from earlier planning is not current authorization. Use only small synthetic data; do not call during health checks, startup, tests, build or retries. Verify actual model/usage and never convert mock usage to a billed charge.

## Optional real email gate (not run)

There is no Resend/SMTP proposal adapter configured in this implementation. To add a live adapter, first obtain an owner-selected provider, verified sender/domain, current provider terms and cost, idempotency/webhook behavior, secure server-side credentials, allowlisted synthetic recipient, and approved spending cap. Keep live email off until a separate implementation and integration review passes. Supabase Auth SMTP is not a proposal email provider. A provider `accepted` status must remain distinct from `delivered`/`confirmed`; unknown outcomes must not be automatically resent.

## Inngest and final release gate (not run)

Local Inngest Dev Server is isolated on port `8289`; event data contains only operation IDs. No Inngest Cloud event or production signature check was run. Before deployment, configure production event/signing keys server-side, keep `INNGEST_DEV` off, verify the deployed `/api/inngest` endpoint rejects an invalid signature and accepts a separately authorized signed synthetic event once, and verify exactly one durable operation/effect. Do not deploy or register/sync the endpoint from this checkout.

The final release/browser pass is deferred until the approved UI is integrated. It must test all roles, read-only and stale states, release/export/download/revocation, unknown outcomes, accessibility/responsive behavior, and the seven official tests with separate local mock versus live/deployed evidence. No deployed acceptance claim is made here.
