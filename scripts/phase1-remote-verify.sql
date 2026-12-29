with expected_tables(name) as (
  values ('profiles'), ('organizations'), ('memberships'),
         ('organization_settings'), ('invitations'), ('audit_events')
), expected_rpcs(name) as (
  values ('create_organization'), ('create_invitation'), ('list_team_members'),
         ('list_open_invitations'), ('revoke_invitation'), ('accept_invitation'),
         ('update_member_access'), ('transfer_ownership')
), table_state as (
  select e.name, c.relrowsecurity as rls
  from expected_tables as e
  left join pg_class as c on c.relname = e.name
  left join pg_namespace as n on n.oid = c.relnamespace and n.nspname = 'public'
  where c.oid is null or n.nspname = 'public'
), rpc_state as (
  select e.name,
         p.oid is not null as exists,
         case when p.oid is not null then has_function_privilege('anon', p.oid, 'EXECUTE') else true end as anon_execute,
         case when p.oid is not null then has_function_privilege('authenticated', p.oid, 'EXECUTE') else false end as auth_execute
  from expected_rpcs as e
  left join pg_proc as p on p.proname = e.name
  left join pg_namespace as n on n.oid = p.pronamespace and n.nspname = 'public'
  where p.oid is null or n.nspname = 'public'
), helper_state as (
  select p.proname, has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_execute
  from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
  where n.nspname = 'private' and p.proname in ('current_role', 'current_verified_user_id')
), definer_state as (
  select p.proname, p.prosecdef, coalesce(p.proconfig @> array['search_path=""']::text[], false) as empty_search_path
  from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace
  where (n.nspname = 'public' and p.proname in (
    'handle_new_auth_user', 'create_organization', 'create_invitation',
    'list_team_members', 'list_open_invitations', 'revoke_invitation',
    'accept_invitation', 'update_member_access', 'transfer_ownership'
  )) or (n.nspname = 'private' and p.proname in (
    'current_verified_user_id', 'is_active_member', 'current_role',
    'can_manage_org', 'can_read_profile'
  ))
), client_table_grants as (
  select e.name,
    has_table_privilege('anon', 'public.' || e.name, 'SELECT') as anon_select,
    has_table_privilege('anon', 'public.' || e.name, 'INSERT') as anon_insert,
    has_table_privilege('authenticated', 'public.' || e.name, 'SELECT') as auth_select,
    has_table_privilege('authenticated', 'public.' || e.name, 'INSERT') as auth_insert,
    has_table_privilege('authenticated', 'public.' || e.name, 'UPDATE') as auth_update,
    has_table_privilege('authenticated', 'public.' || e.name, 'DELETE') as auth_delete
  from expected_tables as e
)
select jsonb_pretty(jsonb_build_object(
  'expected_tables', (select count(*) from table_state where rls is not null),
  'all_tables_have_rls', (select count(*) = 6 and bool_and(rls) from table_state),
  'columns', (select count(*) from information_schema.columns where table_schema='public' and table_name in (select name from expected_tables)),
  'constraints', (select count(*) from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace where n.nspname='public' and t.relname in (select name from expected_tables)),
  'indexes', (select count(*) from pg_indexes where schemaname='public' and tablename in (select name from expected_tables)),
  'public_policies', (select count(*) from pg_policies where schemaname='public'),
  'invitation_has_no_direct_policy', not exists (select 1 from pg_policies where schemaname='public' and tablename='invitations'),
  'table_grants_safe', (select bool_and(not anon_select and not anon_insert and not auth_insert and not auth_update and not auth_delete and (auth_select = (name <> 'invitations'))) from client_table_grants),
  'guarded_public_rpcs', (select count(*) from rpc_state where exists and auth_execute and not anon_execute),
  'all_expected_rpcs_exist', (select count(*) = 8 and bool_and(exists) from rpc_state),
  'private_identity_role_helpers_not_client_executable', (select count(*) = 2 and bool_and(not auth_execute) from helper_state),
  'security_definer_empty_search_path', (select bool_and(prosecdef and empty_search_path) from definer_state),
  'enabled_auth_triggers', (select count(*) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='auth' and c.relname='users' and t.tgname in ('on_auth_user_created','on_auth_user_email_updated') and t.tgenabled='O' and not t.tgisinternal),
  'enum_grants', jsonb_build_object(
    'anon_role', has_type_privilege('anon','public.membership_role','USAGE'),
    'authenticated_role', has_type_privilege('authenticated','public.membership_role','USAGE'),
    'anon_status', has_type_privilege('anon','public.membership_status','USAGE'),
    'authenticated_status', has_type_privilege('authenticated','public.membership_status','USAGE')
  )
));
