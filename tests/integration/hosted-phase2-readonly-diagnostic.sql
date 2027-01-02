-- Read-only hosted catalog checks for proposal-platform
-- Project ref: aqzcckdcstatiqhqqdmp
-- Run each SELECT separately in Supabase Dashboard > SQL Editor.
-- These queries inspect metadata only; none writes application data.

-- 1. Exact migration history: expect nine rows, 100000 and 140000-210000.
select version
from supabase_migrations.schema_migrations
where version in (
  '20261229100000','20261229140000','20261229150000','20261229160000',
  '20261229170000','20261229180000','20261229190000','20261229200000','20261229210000'
)
order by version;

-- 2. Phase 2 schema and RLS. Expect all six rows with relrowsecurity=true.
-- draft_edit_leases intentionally has relforcerowsecurity=false: direct ACLs
-- are revoked and there is no client-facing policy; guarded SECURITY DEFINER
-- RPCs owned by the migration/database owner perform lease operations.
select c.relname,c.relrowsecurity,c.relforcerowsecurity,
       has_table_privilege('authenticated',c.oid,'SELECT') as authenticated_select_granted
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname in
 ('clients','proposals','proposal_versions','proposal_contributors','draft_edit_leases','supporting_files')
order by c.relname;

-- 3. Phase 2 columns/constraints that enforce revision, lease fencing,
-- owner epoch, file state/size/hash. Expect each listed object to be present.
select table_name,column_name,data_type,is_nullable
from information_schema.columns
where table_schema='public' and (
 (table_name='proposals' and column_name in ('owner_epoch','current_version_id','status','archived_at')) or
 (table_name='proposal_versions' and column_name in ('revision','intake','commercial')) or
 (table_name='draft_edit_leases' and column_name in ('token_hash','fence','owner_epoch','expires_at','revoked_at')) or
 (table_name='supporting_files' and column_name in ('object_path','byte_size','sha256','state','created_by'))
)
order by table_name,column_name;

-- 4. Guarded Phase 2 RPC privileges. For every listed function expect
-- exists=true, authenticated_execute=true, anon_execute=false, SECURITY DEFINER,
-- and an empty search_path in security_configuration. (The legacy 2-arg delete
-- overload is intentionally denied to authenticated after migration 160000.)
with expected(signature,legacy_delete) as (values
 ('public.create_client(uuid,text,text,text,text,uuid)',false),
 ('public.create_proposal(uuid,uuid,text,jsonb,jsonb)',false),
 ('public.acquire_draft_lease(uuid,uuid,uuid,uuid,text,boolean)',false),
 ('public.heartbeat_draft_lease(uuid,uuid,uuid,uuid,text,bigint,bigint,integer)',false),
 ('public.release_draft_lease(uuid,uuid,uuid,uuid,text,bigint)',false),
 ('public.save_draft(uuid,uuid,uuid,uuid,text,bigint,bigint,bigint,jsonb,jsonb)',false),
 ('public.reassign_draft_owner(uuid,uuid,uuid,text)',false),
 ('public.archive_proposal(uuid,uuid)',false),
 ('public.reserve_supporting_file(uuid,uuid,uuid,uuid,text,bigint,bigint,text,text,bigint,text)',false),
 ('public.finalize_supporting_file(uuid,uuid,text,text,text)',false),
 ('public.begin_supporting_file_removal(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint)',false),
 ('public.delete_supporting_file(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint)',false),
 ('public.update_client(uuid,uuid,text,text,text,text,uuid,boolean)',false),
 ('public.archive_client(uuid,uuid)',false),
 ('public.delete_supporting_file(uuid,uuid)',true)
), resolved as (
 select e.signature,e.legacy_delete,to_regprocedure(e.signature) as oid from expected e
)
select signature,oid is not null as function_exists,
       case when oid is null then false else has_function_privilege('authenticated',oid,'EXECUTE') end as authenticated_execute,
       case when oid is null then false else has_function_privilege('anon',oid,'EXECUTE') end as anon_execute,
       coalesce((select p.prosecdef from pg_proc p where p.oid=r.oid),false) as security_definer,
       (select p.proconfig from pg_proc p where p.oid=r.oid) as security_configuration,
       legacy_delete
from resolved r order by signature;

-- 5. Lease table must not be directly readable by authenticated or anon.
-- Expected: both privilege flags=false, RLS=true, FORCE RLS=false.
select has_table_privilege('authenticated','public.draft_edit_leases','SELECT') as authenticated_can_select,
       has_table_privilege('anon','public.draft_edit_leases','SELECT') as anon_can_select,
       (select relrowsecurity from pg_class where oid='public.draft_edit_leases'::regclass) as rls_enabled,
       (select relforcerowsecurity from pg_class where oid='public.draft_edit_leases'::regclass) as force_rls;

-- 5a. Read-only ownership check for the privileged lease boundary. The table
-- and SECURITY DEFINER lease RPCs should be owned by the trusted migration
-- role (normally postgres), not authenticated/anon. FORCE RLS remains off so
-- those owner-context functions can access the private rows; client roles
-- have no direct table privilege and no lease-table policy.
select 'table' as object_kind,'public.draft_edit_leases' as object_name,
       pg_get_userbyid(c.relowner) as owner,null::boolean as security_definer,c.relrowsecurity,c.relforcerowsecurity
from pg_class c where c.oid='public.draft_edit_leases'::regclass
union all
select 'function',p.oid::regprocedure::text,pg_get_userbyid(p.proowner),p.prosecdef,null::boolean,null::boolean
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in
 ('acquire_draft_lease','heartbeat_draft_lease','release_draft_lease','save_draft','reassign_draft_owner');

-- 6. Phase 2 RLS policies. Expect the named policies to exist, only apply to
-- authenticated, and preserve tenant membership/owner/manager scope.
select schemaname,tablename,policyname,cmd,roles,qual,with_check
from pg_policies
where schemaname='public' and tablename in
 ('clients','proposals','proposal_versions','proposal_contributors','supporting_files','draft_edit_leases')
order by tablename,policyname;

-- 7. Bucket configuration. Expect exactly one row, public=false,
-- file_size_limit=10485760 and these four MIME types.
select id,name,public,file_size_limit,allowed_mime_types
from storage.buckets where id='proposal-evidence';

-- 8. Storage policy definitions. Expect select/insert/delete policies for the
-- proposal-evidence bucket; lease-bound insert and owner/member-bound access.
select policyname,cmd,roles,qual,with_check
from pg_policies
where schemaname='storage' and tablename='objects'
  and policyname in ('proposal_evidence_select','proposal_evidence_insert','proposal_evidence_delete')
order by policyname;

-- 9. Phase 1 schema and policy regression. Expect core identity/tenancy tables
-- present with RLS enabled and the named tenant policies present.
select c.relname,c.relrowsecurity,c.relforcerowsecurity
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname in ('profiles','organizations','memberships','organization_settings','invitations','audit_events')
order by c.relname;

select schemaname,tablename,policyname,cmd,roles,qual,with_check
from pg_policies where schemaname='public' and tablename in
 ('profiles','organizations','memberships','organization_settings','invitations','audit_events')
order by tablename,policyname;

-- 10. Phase 1 permission RPCs should remain callable only by authenticated
-- users (except the auth trigger, which must not be client executable).
with expected(signature,trigger_only) as (values
 ('public.create_organization(text)',false),
 ('public.create_invitation(uuid,text,public.membership_role,text)',false),
 ('public.list_team_members(uuid)',false),
 ('public.list_open_invitations(uuid)',false),
 ('public.revoke_invitation(uuid,uuid)',false),
 ('public.accept_invitation(text)',false),
 ('public.update_member_access(uuid,uuid,public.membership_role,public.membership_status)',false),
 ('public.transfer_ownership(uuid,uuid)',false),
 ('public.handle_new_auth_user()',true)
), resolved as (select signature,trigger_only,to_regprocedure(signature) as oid from expected)
select signature,oid is not null as function_exists,
       case when oid is null then false else has_function_privilege('authenticated',oid,'EXECUTE') end as authenticated_execute,
       case when oid is null then false else has_function_privilege('anon',oid,'EXECUTE') end as anon_execute,
       trigger_only
from resolved order by signature;
