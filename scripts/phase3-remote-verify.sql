-- Read-only Phase 3 hosted catalog checks. Run only in Supabase SQL Editor after
-- the owner has separately approved/applied both Phase 3 migrations.
-- No application records or configuration are changed by these queries.

-- 1) Migration history: expect exactly the eleven versions listed here.
select version, name
from supabase_migrations.schema_migrations
where version in (
  '20261229100000','20261229140000','20261229150000','20261229160000','20261229170000',
  '20261229180000','20261229190000','20261229200000','20261229210000',
  '20261230220000','20261230221000'
)
order by version;

-- 2) New tables plus extended Phase 2 tables: all six Phase 3 tables should
-- exist with relrowsecurity=true. The budget/outbox tables intentionally have
-- no authenticated direct grants; the three read surfaces have RLS policies.
select c.relname as table_name, c.relrowsecurity as rls_enabled,
       c.relforcerowsecurity as force_rls, pg_get_userbyid(c.relowner) as owner,
       has_table_privilege('anon', c.oid, 'SELECT') as anon_select,
       has_table_privilege('authenticated', c.oid, 'SELECT') as authenticated_select,
       has_table_privilege('authenticated', c.oid, 'INSERT') as authenticated_insert,
       has_table_privilege('authenticated', c.oid, 'UPDATE') as authenticated_update,
       has_table_privilege('authenticated', c.oid, 'DELETE') as authenticated_delete
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relkind='r' and c.relname in (
  'project_ai_budget','organization_ai_budgets','generation_operations',
  'generation_dispatch_outbox','generation_candidates','generation_usage_ledger'
)
order by c.relname;

-- 3) Full column inventory for Phase 3 tables and additive Phase 2 columns.
select table_name, ordinal_position, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema='public' and (
  table_name in ('project_ai_budget','organization_ai_budgets','generation_operations',
                 'generation_dispatch_outbox','generation_candidates','generation_usage_ledger')
  or (table_name='proposal_versions' and column_name='proposal_document')
  or (table_name='audit_events' and column_name in ('proposal_id','version_id','correlation_id'))
)
order by table_name, ordinal_position;

-- 4) RLS policies: expect proposal-aware SELECT on operations, candidates and
-- usage; no direct-write policy on worker/outbox/budget tables.
select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_policies
where schemaname='public' and tablename in (
  'project_ai_budget','organization_ai_budgets','generation_operations',
  'generation_dispatch_outbox','generation_candidates','generation_usage_ledger'
)
order by tablename, policyname;

-- 5) Constraints and indexes: inspect composite tenant FKs, idempotency,
-- one-active-operation and operation/candidate/usage uniqueness.
select n.nspname as schema_name, r.relname as table_name, c.conname,
       c.contype, pg_get_constraintdef(c.oid) as definition
from pg_constraint c join pg_class r on r.oid=c.conrelid
join pg_namespace n on n.oid=r.relnamespace
where n.nspname='public' and r.relname in (
  'project_ai_budget','organization_ai_budgets','generation_operations',
  'generation_dispatch_outbox','generation_candidates','generation_usage_ledger'
)
order by r.relname, c.conname;

select schemaname, tablename, indexname, indexdef
from pg_indexes
where schemaname='public' and tablename in (
  'generation_operations','generation_dispatch_outbox','generation_candidates','generation_usage_ledger'
)
order by tablename, indexname;

-- 6) Guarded RPC inventory. Every listed function should have an empty
-- search_path setting and postgres ownership. Public functions are SECURITY
-- DEFINER. Internal worker/reconciliation functions are service_role-only;
-- request, candidate and organization-budget actions are authenticated-only.
select n.nspname as schema_name, p.proname,
       pg_get_function_identity_arguments(p.oid) as arguments,
       pg_get_userbyid(p.proowner) as owner, p.prosecdef as security_definer,
       p.proconfig as function_settings,
       has_function_privilege('anon', p.oid, 'EXECUTE') as anon_execute,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated_execute,
       has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where (n.nspname='public' and p.proname in (
  'create_generation_operation','save_proposal_section','claim_generation_operation',
  'load_generation_context','mark_generation_provider_started','finish_generation_operation',
  'accept_generation_candidate','discard_generation_candidate','reconcile_generation_operations',
  'claim_generation_outbox','finish_generation_outbox','configure_organization_ai_budget',
  'configure_project_ai_budget'
)) or (n.nspname='private' and p.proname in ('generation_context','merge_generation_document','initialize_org_ai_budget'))
order by n.nspname, p.proname, arguments;

-- 6b) Private schema helpers must not be directly exposed through PostgREST.
select n.nspname as schema_name,
       has_schema_privilege('anon', n.oid, 'USAGE') as anon_usage,
       has_schema_privilege('authenticated', n.oid, 'USAGE') as authenticated_usage,
       has_schema_privilege('service_role', n.oid, 'USAGE') as service_role_usage
from pg_namespace n where n.nspname='private';

-- 7) Phase 2 private proposal-evidence bucket remains private and unchanged by
-- Phase 3 (expect one row, public=false, 10485760 bytes, four approved types).
select id, public, file_size_limit, allowed_mime_types
from storage.buckets where id='proposal-evidence';

-- 8) Storage policies remain the Phase 2 policy set; Phase 3 adds none.
select schemaname, tablename, policyname, roles, cmd, qual, with_check
from pg_policies
where schemaname='storage' and tablename='objects' and policyname like 'proposal_evidence_%'
order by policyname;
