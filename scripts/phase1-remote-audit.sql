select jsonb_pretty(jsonb_build_object(
  'tables', (
    select jsonb_agg(jsonb_build_object(
      'table', c.relname,
      'rls_enabled', c.relrowsecurity,
      'rls_forced', c.relforcerowsecurity
    ) order by c.relname)
    from pg_class as c
    join pg_namespace as n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname in ('profiles', 'organizations', 'memberships', 'organization_settings', 'invitations', 'audit_events')
      and c.relkind = 'r'
  ),
  'columns', (
    select jsonb_agg(jsonb_build_object(
      'table', table_name,
      'column', column_name,
      'type', data_type,
      'nullable', is_nullable,
      'default', column_default
    ) order by table_name, ordinal_position)
    from information_schema.columns
    where table_schema = 'public'
      and table_name in ('profiles', 'organizations', 'memberships', 'organization_settings', 'invitations', 'audit_events')
  ),
  'constraints', (
    select jsonb_agg(jsonb_build_object(
      'table', c.relname,
      'name', con.conname,
      'type', con.contype,
      'definition', pg_get_constraintdef(con.oid)
    ) order by c.relname, con.conname)
    from pg_constraint as con
    join pg_class as c on c.oid = con.conrelid
    join pg_namespace as n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname in ('profiles', 'organizations', 'memberships', 'organization_settings', 'invitations', 'audit_events')
  ),
  'indexes', (
    select jsonb_agg(jsonb_build_object('table', tablename, 'name', indexname, 'definition', indexdef) order by tablename, indexname)
    from pg_indexes
    where schemaname = 'public'
      and tablename in ('profiles', 'organizations', 'memberships', 'organization_settings', 'invitations', 'audit_events')
  ),
  'policies', (
    select jsonb_agg(jsonb_build_object(
      'table', tablename,
      'policy', policyname,
      'command', cmd,
      'roles', roles,
      'using', qual,
      'check', with_check
    ) order by tablename, policyname)
    from pg_policies where schemaname = 'public'
  ),
  'function_privileges', (
    select jsonb_agg(jsonb_build_object(
      'schema', n.nspname,
      'function', p.proname,
      'signature', pg_get_function_identity_arguments(p.oid),
      'security_definer', p.prosecdef,
      'function_config', p.proconfig,
      'anon_execute', has_function_privilege('anon', p.oid, 'EXECUTE'),
      'authenticated_execute', has_function_privilege('authenticated', p.oid, 'EXECUTE')
    ) order by n.nspname, p.proname)
    from pg_proc as p
    join pg_namespace as n on n.oid = p.pronamespace
    where (n.nspname = 'public' and p.proname in (
      'handle_new_auth_user', 'create_organization', 'create_invitation',
      'list_team_members', 'list_open_invitations', 'revoke_invitation',
      'accept_invitation', 'update_member_access', 'transfer_ownership'
    )) or (n.nspname = 'private' and p.proname in (
      'current_verified_user_id', 'is_active_member', 'current_role',
      'can_manage_org', 'can_read_profile'
    ))
  ),
  'table_privileges', (
    select jsonb_agg(jsonb_build_object(
      'table', table_name,
      'anon_select', has_table_privilege('anon', 'public.' || table_name, 'SELECT'),
      'anon_insert', has_table_privilege('anon', 'public.' || table_name, 'INSERT'),
      'auth_select', has_table_privilege('authenticated', 'public.' || table_name, 'SELECT'),
      'auth_insert', has_table_privilege('authenticated', 'public.' || table_name, 'INSERT'),
      'auth_update', has_table_privilege('authenticated', 'public.' || table_name, 'UPDATE'),
      'auth_delete', has_table_privilege('authenticated', 'public.' || table_name, 'DELETE')
    ) order by table_name)
    from unnest(array['profiles', 'organizations', 'memberships', 'organization_settings', 'invitations', 'audit_events']) as x(table_name)
  ),
  'auth_triggers', (
    select jsonb_agg(jsonb_build_object('name', t.tgname, 'enabled', t.tgenabled) order by t.tgname)
    from pg_trigger as t
    join pg_class as c on c.oid = t.tgrelid
    join pg_namespace as n on n.oid = c.relnamespace
    where n.nspname = 'auth' and c.relname = 'users'
      and t.tgname in ('on_auth_user_created', 'on_auth_user_email_updated')
      and not t.tgisinternal
  ),
  'enum_usage', jsonb_build_object(
    'anon_role', has_type_privilege('anon', 'public.membership_role', 'USAGE'),
    'authenticated_role', has_type_privilege('authenticated', 'public.membership_role', 'USAGE'),
    'anon_status', has_type_privilege('anon', 'public.membership_status', 'USAGE'),
    'authenticated_status', has_type_privilege('authenticated', 'public.membership_status', 'USAGE')
  )
));
