-- Supporting files are draft edits: reserve and remove only under the same live
-- per-tab lease/fence that protects the version body. Keep an explicit 5-file cap.
alter table public.supporting_files add column if not exists lease_fence bigint not null default 1 check (lease_fence > 0);
alter table public.supporting_files add column if not exists lease_owner_epoch bigint not null default 1 check (lease_owner_epoch > 0);

create or replace function public.reserve_supporting_file(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_client_instance_id uuid,p_token_hash_hex text,p_fence bigint,p_owner_epoch bigint,p_original_name text,p_mime_type text,p_byte_size bigint,p_sha256_hex text)
returns table(file_id uuid,object_path text) language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id(); v_id uuid:=extensions.gen_random_uuid(); v_path text; v_count integer;
begin
  if not private.can_edit_draft(p_org_id,p_proposal_id,p_version_id) or p_byte_size not between 1 and 10485760
    or p_mime_type not in ('application/pdf','application/vnd.openxmlformats-officedocument.wordprocessingml.document','text/plain','text/markdown')
    or p_sha256_hex !~ '^[0-9a-f]{64}$' or char_length(p_original_name) not between 1 and 255 then raise exception 'invalid upload or editor lease' using errcode='22023'; end if;
  perform 1 from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id and p.owner_id=v_actor and p.owner_epoch=p_owner_epoch and p.current_version_id=p_version_id and p.status='draft' and p.archived_at is null for update;
  if not found then raise exception 'draft is no longer editable' using errcode='42501'; end if;
  if not exists(select 1 from public.draft_edit_leases l where l.org_id=p_org_id and l.proposal_id=p_proposal_id and l.version_id=p_version_id and l.holder_id=v_actor and l.client_instance_id=p_client_instance_id and l.token_hash=decode(p_token_hash_hex,'hex') and l.fence=p_fence and l.owner_epoch=p_owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp()) then raise exception 'editing lease required' using errcode='42501'; end if;
  select count(*) into v_count from public.supporting_files f where f.org_id=p_org_id and f.proposal_id=p_proposal_id and f.version_id=p_version_id;
  if v_count>=5 then raise exception 'maximum supporting file count reached' using errcode='22023'; end if;
  v_path:=p_org_id::text||'/'||p_proposal_id::text||'/'||p_version_id::text||'/'||v_id::text;
  insert into public.supporting_files(org_id,proposal_id,version_id,id,object_path,original_name,mime_type,byte_size,sha256,state,created_by)
    values(p_org_id,p_proposal_id,p_version_id,v_id,v_path,p_original_name,p_mime_type,p_byte_size,decode(p_sha256_hex,'hex'),'reserved',v_actor);
  update public.supporting_files set lease_fence=p_fence,lease_owner_epoch=p_owner_epoch where org_id=p_org_id and id=v_id;
  return query select v_id,v_path;
end $$;

create function public.begin_supporting_file_removal(p_org_id uuid,p_file_id uuid,p_proposal_id uuid,p_version_id uuid,p_client_instance_id uuid,p_token_hash_hex text,p_fence bigint,p_owner_epoch bigint)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.can_edit_draft(p_org_id,p_proposal_id,p_version_id) or not exists(
    select 1 from public.draft_edit_leases l where l.org_id=p_org_id and l.proposal_id=p_proposal_id and l.version_id=p_version_id
      and l.holder_id=(select auth.uid()) and l.client_instance_id=p_client_instance_id and l.token_hash=decode(p_token_hash_hex,'hex')
      and l.fence=p_fence and l.owner_epoch=p_owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp()
  ) then raise exception 'editing lease required' using errcode='42501'; end if;
  update public.supporting_files f set state='removing',lease_fence=p_fence,lease_owner_epoch=p_owner_epoch,updated_at=clock_timestamp()
    where f.org_id=p_org_id and f.proposal_id=p_proposal_id and f.version_id=p_version_id and f.id=p_file_id and f.state in ('ready','failed','reserved','removing');
  if not found then raise exception 'file unavailable' using errcode='P0002'; end if;
end $$;

create or replace function public.delete_supporting_file(p_org_id uuid,p_file_id uuid,p_proposal_id uuid,p_version_id uuid,p_client_instance_id uuid,p_token_hash_hex text,p_fence bigint,p_owner_epoch bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare v_exists boolean;
begin
  if not private.can_edit_draft(p_org_id,p_proposal_id,p_version_id) then raise exception 'draft is not editable' using errcode='42501'; end if;
  if not exists(select 1 from public.draft_edit_leases l where l.org_id=p_org_id and l.proposal_id=p_proposal_id and l.version_id=p_version_id
    and l.holder_id=(select auth.uid()) and l.client_instance_id=p_client_instance_id and l.token_hash=decode(p_token_hash_hex,'hex')
    and l.fence=p_fence and l.owner_epoch=p_owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp()) then raise exception 'editing lease required' using errcode='42501'; end if;
  if to_regclass('storage.objects') is not null then
    execute 'select exists(select 1 from storage.objects o join public.supporting_files f on f.object_path=o.name where o.bucket_id=$1 and f.org_id=$2 and f.id=$3)'
      into v_exists using 'proposal-evidence',p_org_id,p_file_id;
    if v_exists then raise exception 'remove private object before deleting its record' using errcode='55000'; end if;
  end if;
  delete from public.supporting_files f where f.org_id=p_org_id and f.proposal_id=p_proposal_id and f.version_id=p_version_id and f.id=p_file_id and f.state='removing'
    and f.lease_fence=p_fence and f.lease_owner_epoch=p_owner_epoch;
  if not found then raise exception 'file unavailable' using errcode='42501'; end if;
end $$;
revoke all on function public.reserve_supporting_file(uuid,uuid,uuid,uuid,text,bigint,bigint,text,text,bigint,text),
  public.begin_supporting_file_removal(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint),public.delete_supporting_file(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint) from public,anon;
revoke all on function public.delete_supporting_file(uuid,uuid) from public,anon,authenticated;
grant execute on function public.reserve_supporting_file(uuid,uuid,uuid,uuid,text,bigint,bigint,text,text,bigint,text),
  public.begin_supporting_file_removal(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint),public.delete_supporting_file(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint) to authenticated;
revoke all on function public.begin_supporting_file_removal(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint) from public,anon,authenticated;
grant execute on function public.begin_supporting_file_removal(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint) to authenticated;

do $$ begin
  if to_regclass('storage.objects') is not null then
    drop policy if exists proposal_evidence_insert on storage.objects;
    create policy proposal_evidence_insert on storage.objects for insert to authenticated
    with check (bucket_id='proposal-evidence' and exists(
      select 1 from public.supporting_files f join public.proposals p on p.org_id=f.org_id and p.id=f.proposal_id
      join public.draft_edit_leases l on l.org_id=f.org_id and l.proposal_id=f.proposal_id and l.version_id=f.version_id
      where f.object_path=name and f.state='reserved' and f.lease_fence=l.fence and f.lease_owner_epoch=l.owner_epoch
        and p.owner_id=(select auth.uid()) and p.status='draft' and p.current_version_id=f.version_id and p.archived_at is null
        and l.holder_id=(select auth.uid()) and l.owner_epoch=p.owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp()
        and private.is_active_member(f.org_id)
    ));
    drop policy if exists proposal_evidence_delete on storage.objects;
    create policy proposal_evidence_delete on storage.objects for delete to authenticated
    using (bucket_id='proposal-evidence' and exists(
      select 1 from public.supporting_files f join public.proposals p on p.org_id=f.org_id and p.id=f.proposal_id
      join public.draft_edit_leases l on l.org_id=f.org_id and l.proposal_id=f.proposal_id and l.version_id=f.version_id
      where f.object_path=name and f.state='removing' and f.lease_fence=l.fence and f.lease_owner_epoch=l.owner_epoch and p.owner_id=(select auth.uid()) and p.status='draft' and p.archived_at is null
        and l.holder_id=(select auth.uid()) and l.owner_epoch=p.owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp()
        and private.is_active_member(f.org_id)
    ));
  end if;
end $$;
