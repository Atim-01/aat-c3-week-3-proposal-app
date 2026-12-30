-- The earlier Phase 2 migrations conditionally skipped Storage setup when the
-- local Storage schema was unavailable. This follow-up is intentionally strict:
-- fail instead of recording a migration that silently leaves file access open.
do $$
begin
  if to_regclass('storage.objects') is null or to_regclass('storage.buckets') is null then
    raise exception 'Supabase Storage schema is required for Phase 2 evidence policies';
  end if;
end $$;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values (
  'proposal-evidence',
  'proposal-evidence',
  false,
  10485760,
  array[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain',
    'text/markdown'
  ]
)
on conflict (id) do update set
  name = excluded.name,
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Storage API evaluates object policies as the authenticated caller. Keep the
-- lease table private and expose only this narrowly-scoped current-lease test.
create or replace function private.storage_draft_lease_valid(
  p_org_id uuid,
  p_proposal_id uuid,
  p_version_id uuid,
  p_lease_fence bigint,
  p_owner_epoch bigint
)
returns boolean
language sql volatile security definer set search_path = '' as $$
  select private.current_verified_user_id() = (select auth.uid())
    and private.is_active_member(p_org_id)
    and exists (
      select 1
      from public.proposals p
      join public.draft_edit_leases l
        on l.org_id = p.org_id and l.proposal_id = p.id and l.version_id = p_version_id
      where p.org_id = p_org_id
        and p.id = p_proposal_id
        and p.owner_id = (select auth.uid())
        and p.status = 'draft'
        and p.current_version_id = p_version_id
        and p.archived_at is null
        and p.owner_epoch = p_owner_epoch
        and l.holder_id = (select auth.uid())
        and l.fence = p_lease_fence
        and l.owner_epoch = p_owner_epoch
        and l.revoked_at is null
        and l.expires_at > pg_catalog.clock_timestamp()
    )
$$;
revoke all on function private.storage_draft_lease_valid(uuid,uuid,uuid,bigint,bigint) from public, anon, authenticated;
grant execute on function private.storage_draft_lease_valid(uuid,uuid,uuid,bigint,bigint) to authenticated;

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
        or (f.state = 'removing'
          and f.created_by = (select auth.uid())
          and private.storage_draft_lease_valid(f.org_id, f.proposal_id, f.version_id, f.lease_fence, f.lease_owner_epoch))
      )
      and private.is_active_member(f.org_id)
  )
);

drop policy if exists proposal_evidence_insert on storage.objects;
create policy proposal_evidence_insert on storage.objects for insert to authenticated
with check (
  bucket_id = 'proposal-evidence'
  and exists (
    select 1
    from public.supporting_files f
    where f.object_path = name
      and f.state = 'reserved'
      and f.created_by = (select auth.uid())
      and private.storage_draft_lease_valid(f.org_id, f.proposal_id, f.version_id, f.lease_fence, f.lease_owner_epoch)
  )
);

drop policy if exists proposal_evidence_delete on storage.objects;
create policy proposal_evidence_delete on storage.objects for delete to authenticated
using (
  bucket_id = 'proposal-evidence'
  and exists (
    select 1
    from public.supporting_files f
    where f.object_path = name
      and f.state = 'removing'
      and f.created_by = (select auth.uid())
      and private.storage_draft_lease_valid(f.org_id, f.proposal_id, f.version_id, f.lease_fence, f.lease_owner_epoch)
  )
);
