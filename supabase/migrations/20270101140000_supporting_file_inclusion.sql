-- Persist supporting-file inclusion, keep failed uploads from blocking retries,
-- and send only ready, included, non-empty extracts into generation context.
alter table public.supporting_files
  add column if not exists include_in_generation boolean not null default true;

update public.supporting_files
  set include_in_generation = false
  where state <> 'ready' or coalesce(extracted_text, '') !~ '[^[:space:]]';

update public.supporting_files
  set state = 'failed', extracted_text = null, include_in_generation = false,
      extraction_error = 'No readable text found. Upload a text-based version.'
  where state = 'ready' and coalesce(extracted_text, '') !~ '[^[:space:]]';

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
  select count(*) into v_count from public.supporting_files f where f.org_id=p_org_id and f.proposal_id=p_proposal_id and f.version_id=p_version_id and f.state <> 'failed';
  if v_count>=5 then raise exception 'maximum supporting file count reached' using errcode='22023'; end if;
  v_path:=p_org_id::text||'/'||p_proposal_id::text||'/'||p_version_id::text||'/'||v_id::text;
  insert into public.supporting_files(org_id,proposal_id,version_id,id,object_path,original_name,mime_type,byte_size,sha256,state,created_by,lease_fence,lease_owner_epoch,include_in_generation)
    values(p_org_id,p_proposal_id,p_version_id,v_id,v_path,p_original_name,p_mime_type,p_byte_size,decode(p_sha256_hex,'hex'),'reserved',v_actor,p_fence,p_owner_epoch,false);
  return query select v_id,v_path;
end $$;

create or replace function public.finalize_supporting_file(p_org_id uuid,p_file_id uuid,p_state text,p_extracted_text text,p_error text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_object_exists boolean:=false;
begin
  if p_state not in ('ready','failed') or (p_extracted_text is not null and octet_length(p_extracted_text)>262144) or char_length(coalesce(p_error,''))>300 then raise exception 'invalid extraction result' using errcode='22023'; end if;
  if p_state='ready' and coalesce(p_extracted_text,'') !~ '[^[:space:]]' then raise exception 'invalid extraction result' using errcode='22023'; end if;
  if p_state='ready' then
    if to_regclass('storage.objects') is null then raise exception 'private storage is unavailable' using errcode='55000'; end if;
    execute 'select exists(select 1 from storage.objects o join public.supporting_files f on f.object_path=o.name where o.bucket_id=$1 and f.org_id=$2 and f.id=$3)'
      into v_object_exists using 'proposal-evidence',p_org_id,p_file_id;
    if not v_object_exists then raise exception 'uploaded object is unavailable' using errcode='P0002'; end if;
  end if;
  update public.supporting_files f set state=p_state,
    extracted_text=case when p_state='ready' then p_extracted_text else null end,
    extraction_error=case when p_state='failed' then p_error else null end,
    include_in_generation=case when p_state='ready' then true else false end,
    updated_at=clock_timestamp()
    where f.org_id=p_org_id and f.id=p_file_id and f.created_by=(select auth.uid()) and f.state='reserved' and private.is_active_member(p_org_id)
      and exists(select 1 from public.proposals p where p.org_id=f.org_id and p.id=f.proposal_id and p.owner_id=(select auth.uid()) and p.status='draft' and p.current_version_id=f.version_id);
  if not found then raise exception 'file reservation unavailable' using errcode='42501'; end if;
end $$;

create or replace function public.set_supporting_file_inclusion(p_org_id uuid,p_file_id uuid,p_proposal_id uuid,p_version_id uuid,p_client_instance_id uuid,p_token_hash_hex text,p_fence bigint,p_owner_epoch bigint,p_include boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not private.can_edit_draft(p_org_id,p_proposal_id,p_version_id) or not exists(
    select 1 from public.draft_edit_leases l where l.org_id=p_org_id and l.proposal_id=p_proposal_id and l.version_id=p_version_id
      and l.holder_id=(select auth.uid()) and l.client_instance_id=p_client_instance_id and l.token_hash=decode(p_token_hash_hex,'hex')
      and l.fence=p_fence and l.owner_epoch=p_owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp()
  ) then raise exception 'editing lease required' using errcode='42501'; end if;
  update public.supporting_files f set include_in_generation=p_include, updated_at=clock_timestamp()
    where f.org_id=p_org_id and f.proposal_id=p_proposal_id and f.version_id=p_version_id and f.id=p_file_id
      and f.state='ready' and coalesce(f.extracted_text,'') ~ '[^[:space:]]';
  if not found then raise exception 'only ready supporting files can be included' using errcode='22023'; end if;
end $$;

create or replace function public.begin_supporting_file_retry(p_org_id uuid,p_file_id uuid,p_proposal_id uuid,p_version_id uuid,p_client_instance_id uuid,p_token_hash_hex text,p_fence bigint,p_owner_epoch bigint)
returns table(object_path text,mime_type text) language plpgsql security definer set search_path = '' as $$
declare v_object_exists boolean:=false;
begin
  if not private.can_edit_draft(p_org_id,p_proposal_id,p_version_id) or not exists(
    select 1 from public.draft_edit_leases l where l.org_id=p_org_id and l.proposal_id=p_proposal_id and l.version_id=p_version_id
      and l.holder_id=(select auth.uid()) and l.client_instance_id=p_client_instance_id and l.token_hash=decode(p_token_hash_hex,'hex')
      and l.fence=p_fence and l.owner_epoch=p_owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp()
  ) then raise exception 'editing lease required' using errcode='42501'; end if;
  if to_regclass('storage.objects') is not null then
    execute 'select exists(select 1 from storage.objects o join public.supporting_files f on f.object_path=o.name where o.bucket_id=$1 and f.org_id=$2 and f.id=$3)'
      into v_object_exists using 'proposal-evidence',p_org_id,p_file_id;
    if not v_object_exists then raise exception 'stored object unavailable' using errcode='P0002'; end if;
  end if;
  update public.supporting_files f set state='reserved', extraction_error=null, extracted_text=null, include_in_generation=false,
    lease_fence=p_fence, lease_owner_epoch=p_owner_epoch, updated_at=clock_timestamp()
    where f.org_id=p_org_id and f.proposal_id=p_proposal_id and f.version_id=p_version_id and f.id=p_file_id and f.state='failed';
  if not found then raise exception 'file unavailable' using errcode='P0002'; end if;
  return query select f.object_path, f.mime_type from public.supporting_files f where f.org_id=p_org_id and f.id=p_file_id;
end $$;

create or replace function private.generation_context(p_org_id uuid,p_proposal_id uuid,p_version_id uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('organization',jsonb_build_object('name',o.display_name,'currency_default',(select s.currency_default from public.organization_settings s where s.org_id=p_org_id)),'template',jsonb_build_object('name','proposal-template','schema_version','proposal-v1','section_keys',jsonb_build_array('executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps')),'client',jsonb_build_object('company_name',c.company_name,'contact_name',c.contact_name,'industry',c.industry),
 'proposal',jsonb_build_object('title',p.title,'owner_epoch',p.owner_epoch,'version_id',v.id,'revision',v.revision),'intake',v.intake,'commercial',v.commercial,'document',v.proposal_document,
 'evidence',coalesce((select jsonb_agg(jsonb_build_object('source_id','evidence:'||f.id::text,'name',f.original_name,'text',left(f.extracted_text,12000)) order by f.id) from public.supporting_files f where f.org_id=p_org_id and f.proposal_id=p_proposal_id and f.version_id=p_version_id and f.state='ready' and f.include_in_generation and coalesce(f.extracted_text,'') ~ '[^[:space:]]'),'[]'::jsonb))
 from public.proposals p join public.proposal_versions v on v.org_id=p.org_id and v.proposal_id=p.id and v.id=p_version_id
 join public.clients c on c.org_id=p.org_id and c.id=p.client_id join public.organizations o on o.id=p_org_id where p.org_id=p_org_id and p.id=p_proposal_id
$$;

revoke all on function public.set_supporting_file_inclusion(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint,boolean),
  public.begin_supporting_file_retry(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint) from public, anon;
grant execute on function public.set_supporting_file_inclusion(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint,boolean),
  public.begin_supporting_file_retry(uuid,uuid,uuid,uuid,uuid,text,bigint,bigint) to authenticated;

do $$ begin
  if to_regclass('storage.objects') is not null then
    drop policy if exists proposal_evidence_select on storage.objects;
    create policy proposal_evidence_select on storage.objects for select to authenticated
    using (
      bucket_id = 'proposal-evidence'
      and exists (
        select 1
        from public.supporting_files f
        join public.proposals p on p.org_id = f.org_id and p.id = f.proposal_id
        where f.object_path = name
          and (
            (f.state = 'ready' and (
              private.current_role(f.org_id) in ('owner', 'admin', 'manager')
              or p.owner_id = (select auth.uid())
              or p.created_by = (select auth.uid())
            ))
            or (f.state in ('failed', 'reserved', 'removing')
              and f.created_by = (select auth.uid())
              and private.storage_draft_lease_valid(f.org_id, f.proposal_id, f.version_id, f.lease_fence, f.lease_owner_epoch))
          )
          and private.is_active_member(f.org_id)
      )
    );
  end if;
end $$;
