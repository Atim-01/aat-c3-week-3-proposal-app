with rels(name,oid) as (
  select c.relname,c.oid from pg_class c join pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relname=any(array['clients','proposals','proposal_versions','proposal_contributors','draft_edit_leases','supporting_files'])
), signatures(sig) as (select unnest(array[
  'public.create_client(uuid,text,text,text,text,uuid)','public.create_proposal(uuid,uuid,text,jsonb,jsonb)',
  'public.acquire_draft_lease(uuid,uuid,uuid,uuid,text,boolean)','public.heartbeat_draft_lease(uuid,uuid,uuid,uuid,text,bigint,bigint,integer)',
  'public.release_draft_lease(uuid,uuid,uuid,uuid,text,bigint)','public.save_draft(uuid,uuid,uuid,uuid,text,bigint,bigint,bigint,jsonb,jsonb)',
  'public.reassign_draft_owner(uuid,uuid,uuid,text)','public.archive_proposal(uuid,uuid)',
  'public.reserve_supporting_file(uuid,uuid,uuid,uuid,text,bigint,bigint,text,text,bigint,text)',
  'public.finalize_supporting_file(uuid,uuid,text,text,text)','public.begin_supporting_file_removal(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint)',
  'public.delete_supporting_file(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint)',
  'public.update_client(uuid,uuid,text,text,text,text,uuid,boolean)','public.archive_client(uuid,uuid)'
]))
select
  (select count(*)=6 and bool_and((select relrowsecurity from pg_class where oid=rels.oid)) from rels) as all_phase2_tables_have_rls,
  (select bool_and(not has_table_privilege('anon',oid,'SELECT') and not has_table_privilege('authenticated',oid,'INSERT') and not has_table_privilege('authenticated',oid,'UPDATE') and not has_table_privilege('authenticated',oid,'DELETE')) from rels) as direct_client_writes_denied,
  not has_table_privilege('authenticated','public.draft_edit_leases','SELECT') as lease_table_hidden,
  (select count(*)=14 and bool_and(to_regprocedure(sig) is not null and not has_function_privilege('anon',to_regprocedure(sig),'EXECUTE') and has_function_privilege('authenticated',to_regprocedure(sig),'EXECUTE')) from signatures) as guarded_rpc_grants_correct,
  not has_function_privilege('authenticated','public.delete_supporting_file(uuid,uuid)','EXECUTE') as legacy_unfenced_delete_denied,
  has_function_privilege('authenticated','private.current_role(uuid)','EXECUTE') as rls_role_helper_available,
  case when to_regclass('storage.objects') is null then false else
    (select count(*)=3 from pg_policies where schemaname='storage' and tablename='objects' and policyname=any(array['proposal_evidence_select','proposal_evidence_insert','proposal_evidence_delete'])) end as storage_policies_present;
