-- Phase 2 correction: only finalize uploaded bytes that exist in private Storage,
-- and delete metadata only after the object has been removed through its RLS path.
create or replace function public.finalize_supporting_file(p_org_id uuid,p_file_id uuid,p_state text,p_extracted_text text,p_error text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_object_exists boolean:=false;
begin
  if p_state not in ('ready','failed') or (p_extracted_text is not null and octet_length(p_extracted_text)>262144) or char_length(coalesce(p_error,''))>300 then raise exception 'invalid extraction result' using errcode='22023'; end if;
  if p_state='ready' then
    if to_regclass('storage.objects') is null then raise exception 'private storage is unavailable' using errcode='55000'; end if;
    execute 'select exists(select 1 from storage.objects o join public.supporting_files f on f.object_path=o.name where o.bucket_id=$1 and f.org_id=$2 and f.id=$3)'
      into v_object_exists using 'proposal-evidence',p_org_id,p_file_id;
    if not v_object_exists then raise exception 'uploaded object is unavailable' using errcode='P0002'; end if;
  end if;
  update public.supporting_files f set state=p_state,extracted_text=case when p_state='ready' then p_extracted_text else null end,
    extraction_error=case when p_state='failed' then p_error else null end,updated_at=clock_timestamp()
    where f.org_id=p_org_id and f.id=p_file_id and f.created_by=(select auth.uid()) and f.state='reserved' and private.is_active_member(p_org_id)
      and exists(select 1 from public.proposals p where p.org_id=f.org_id and p.id=f.proposal_id and p.owner_id=(select auth.uid()) and p.status='draft' and p.current_version_id=f.version_id);
  if not found then raise exception 'file reservation unavailable' using errcode='42501'; end if;
end $$;

-- 140000 introduced this signature; replace it with the lifecycle-safe body.
create or replace function public.delete_supporting_file(p_org_id uuid,p_file_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_exists boolean;
begin
  if to_regclass('storage.objects') is not null then
    execute 'select exists(select 1 from storage.objects o join public.supporting_files f on f.object_path=o.name where o.bucket_id=$1 and f.org_id=$2 and f.id=$3)'
      into v_exists using 'proposal-evidence',p_org_id,p_file_id;
    if v_exists then raise exception 'remove private object before deleting its record' using errcode='55000'; end if;
  end if;
  delete from public.supporting_files f using public.proposals p
    where f.org_id=p_org_id and f.id=p_file_id and p.org_id=f.org_id and p.id=f.proposal_id
      and p.status='draft' and p.archived_at is null and (p.owner_id=(select auth.uid()) or private.can_manage_org(p_org_id))
      and private.is_active_member(p_org_id);
  if not found then raise exception 'file unavailable or not authorized' using errcode='42501'; end if;
end $$;
revoke all on function public.finalize_supporting_file(uuid,uuid,text,text,text),public.delete_supporting_file(uuid,uuid) from public,anon;
grant execute on function public.finalize_supporting_file(uuid,uuid,text,text,text),public.delete_supporting_file(uuid,uuid) to authenticated;

do $$
begin
  if to_regclass('storage.objects') is not null then
    drop policy if exists proposal_evidence_delete on storage.objects;
    create policy proposal_evidence_delete on storage.objects for delete to authenticated
    using (bucket_id='proposal-evidence' and exists(
      select 1 from public.supporting_files f join public.proposals p on p.org_id=f.org_id and p.id=f.proposal_id
      where f.object_path=name and p.status='draft' and p.archived_at is null and private.is_active_member(f.org_id)
        and (p.owner_id=(select auth.uid()) or private.can_manage_org(f.org_id))
    ));
  end if;
end $$;
