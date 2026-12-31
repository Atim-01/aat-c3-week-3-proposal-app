-- Phase 5 keeps Phase 4 approval immutable and adds a new draft-only recipient/message snapshot.

create function private.can_access_final_proposal_pdf(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_actor_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(
    select 1
    from public.proposals p
    join public.proposal_versions v on v.org_id=p.org_id and v.proposal_id=p.id and v.id=p.current_version_id
    join public.memberships m on m.org_id=p.org_id and m.user_id=p_actor_id and m.status='active'
    join public.approval_decisions d on d.org_id=v.org_id and d.proposal_id=v.proposal_id and d.version_id=v.id and d.decision='approved'
    where p.org_id=p_org_id and p.id=p_proposal_id and v.id=p_version_id
      and p.status in ('approved','released') and p.archived_at is null
      and v.submitted_at is not null and v.snapshot_hash is not null
      and v.snapshot_hash=private.proposal_snapshot_hash(v.frozen_snapshot)
      and d.content_hash=v.snapshot_hash
      and (m.role in ('owner','admin','manager') or (m.role='sales_rep' and p.owner_id=p_actor_id))
  )
$$;

create or replace function private.guard_proposal_lifecycle_transition()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_transition text;
begin
  v_transition:=coalesce(current_setting('proposal.lifecycle_transition',true),'');
  if new.status is distinct from old.status then
    if old.status='draft' and new.status='archived' and new.archived_at is not null then return new; end if;
    if old.status='draft' and new.status='in_review' and v_transition='submit'
      and new.current_version_id=old.current_version_id and exists(select 1 from public.proposal_versions v where v.org_id=new.org_id and v.proposal_id=new.id and v.id=new.current_version_id and v.submitted_at is not null and v.snapshot_hash is not null) then return new; end if;
    if old.status='in_review' and new.status in ('approved','changes_requested','rejected') and v_transition='decision'
      and new.current_version_id=old.current_version_id and exists(select 1 from public.approval_decisions d where d.org_id=new.org_id and d.proposal_id=new.id and d.version_id=new.current_version_id and d.decision=new.status::text) then return new; end if;
    if old.status='approved' and new.status='released' and v_transition='release'
      and new.current_version_id=old.current_version_id and exists(select 1 from public.proposal_delivery_operations d where d.org_id=new.org_id and d.proposal_id=new.id and d.version_id=new.current_version_id and d.status in ('accepted','external_recorded')) then return new; end if;
    if old.status in ('approved','released','changes_requested','rejected') and new.status='draft' and v_transition='new_revision'
      and new.current_version_id is distinct from old.current_version_id and exists(select 1 from public.proposal_versions v where v.org_id=new.org_id and v.proposal_id=new.id and v.id=new.current_version_id and v.submitted_at is null) then return new; end if;
    raise exception 'invalid proposal lifecycle transition' using errcode='42501';
  elsif new.current_version_id is distinct from old.current_version_id then
    if v_transition<>'new_revision' or old.status not in ('approved','released','changes_requested','rejected') or new.status<>'draft' then raise exception 'invalid current proposal version change' using errcode='42501'; end if;
  end if;
  if old.archived_at is not null and new.archived_at is distinct from old.archived_at then raise exception 'archived proposal is immutable' using errcode='42501'; end if;
  return new;
end $$;

create function private.guard_pending_proposal_delivery_transition()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (new.owner_id is distinct from old.owner_id or new.current_version_id is distinct from old.current_version_id
      or new.archived_at is distinct from old.archived_at or new.status='archived')
    and exists(select 1 from public.proposal_delivery_operations d
      where d.org_id=old.org_id and d.proposal_id=old.id and d.version_id=old.current_version_id
        and d.status in ('queued','sending','unknown')) then
    raise exception 'an unresolved delivery operation must be reconciled before reassignment, revision, or archive' using errcode='55000';
  end if;
  return new;
end $$;
create trigger proposals_pending_delivery_guard before update on public.proposals for each row execute function private.guard_pending_proposal_delivery_transition();

create or replace function private.build_proposal_approval_snapshot(p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_reviewer_id uuid,p_submitted_at timestamptz)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype; v_o public.organizations%rowtype;
  v_profile public.profiles%rowtype; v_org_settings public.organization_settings%rowtype;
  v_delivery public.proposal_delivery_preferences%rowtype;
  v_branding jsonb; v_sections jsonb; v_sources jsonb; v_facts jsonb; v_review_warnings jsonb; v_recipient jsonb; v_email jsonb;
begin
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id;
  select * into v_o from public.organizations o where o.id=p_org_id;
  select * into v_profile from public.profiles pr where pr.id=v_p.owner_id;
  select * into v_org_settings from public.organization_settings s where s.org_id=p_org_id;
  select * into v_delivery from public.proposal_delivery_preferences d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id;
  v_branding:=coalesce(v_v.branding_snapshot,jsonb_build_object('organizationName',v_o.display_name,'logoPath',null,'templateVersion','proposal-template-v1','primaryColor','#14324a','accentColor','#187e83'));
  select coalesce(jsonb_agg(jsonb_build_object('key',s->>'key','body',s->>'body') order by array_position(array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps'],s->>'key')),'[]'::jsonb)
    into v_sections from jsonb_array_elements(v_v.proposal_document->'sections') s;
  select coalesce(jsonb_agg(jsonb_build_object('fileName',f.original_name,'mimeType',f.mime_type,'sha256',encode(f.sha256,'hex')) order by f.original_name,encode(f.sha256,'hex')),'[]'::jsonb)
    into v_sources from public.supporting_files f where f.org_id=p_org_id and f.proposal_id=p_proposal_id and f.version_id=p_version_id and f.state='ready';
  v_facts:=jsonb_build_object('dateOfCall',nullif(v_v.intake->>'date_of_call',''),'clientNeedsSummary',v_v.intake->>'client_needs_summary','projectScope',v_v.intake->>'project_scope','goalsAndObjectives',v_v.intake->>'goals_and_objectives','recommendedServices',v_v.intake->>'recommended_services','proposedTimeline',v_v.intake->>'proposed_timeline','timelineConfirmed',not (coalesce(v_v.intake->>'proposed_timeline','') ~* '^(tbd|to be confirmed|not confirmed)$'));
  v_review_warnings:=private.proposal_submission_warnings(p_org_id,p_proposal_id,p_version_id);
  if v_delivery.delivery_mode='email' and v_delivery.email_confirmed then
    v_recipient:=jsonb_build_object('deliveryMode','email','email',v_delivery.recipient_email,'emailConfirmed',true);
    v_email:=jsonb_build_object('subject',v_delivery.email_subject,'body',v_delivery.email_body,'bodyFormat','text/plain');
  else
    v_recipient:=jsonb_build_object('deliveryMode','export_only','email',null,'emailConfirmed',false);
    v_email:=null;
  end if;
  return jsonb_build_object(
    'schemaVersion','proposal-approval-v1',
    'organization',jsonb_build_object('id',p_org_id,'displayName',v_branding->>'organizationName','branding',v_branding,'defaultCurrency',coalesce(v_org_settings.currency_default,v_v.commercial->>'currency')),
    'proposal',jsonb_build_object('id',v_p.id,'title',v_p.title,'versionId',v_v.id,'versionNo',v_v.version_no,'revision',v_v.revision),
    'client',jsonb_build_object('companyName',v_v.client_snapshot->>'companyName','contactName',v_v.client_snapshot->>'contactName','industry',coalesce(v_v.client_snapshot->>'industry','')),
    'recipient',v_recipient,'email',v_email,
    'salesperson',jsonb_build_object('userId',v_p.owner_id,'displayName',coalesce(nullif(v_profile.full_name,''),v_v.intake->>'salesperson_name','Sales representative')),
    'facts',v_facts,'commercial',v_v.commercial,'sections',v_sections,'sources',v_sources,
    'documentGaps',coalesce(v_v.document_gaps,'[]'::jsonb),'documentWarnings',coalesce(v_v.document_warnings,'[]'::jsonb),
    'template',jsonb_build_object('id','proposal-template-v1','schemaVersion','proposal-v1','sectionOrder',jsonb_build_array('executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps')),
    'reviewWarnings',v_review_warnings,
    'submittedAtUtc',to_char(p_submitted_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
end $$;

create function public.save_proposal_delivery_preferences(
  p_org_id uuid,p_proposal_id uuid,p_version_id uuid,p_client_instance_id uuid,p_token_hash_hex text,
  p_fence bigint,p_owner_epoch bigint,p_expected_revision bigint,p_delivery_mode text,
  p_recipient_email text,p_subject text,p_body text,p_confirmed boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid:=private.current_verified_user_id(); v_p public.proposals%rowtype; v_v public.proposal_versions%rowtype;
  v_old public.proposal_delivery_preferences%rowtype; v_email text; v_subject text; v_body text; v_changed boolean;
begin
  if v_actor is null or p_delivery_mode not in ('export_only','email') or p_token_hash_hex !~ '^[0-9a-f]{64}$'
    or p_fence<1 or p_owner_epoch<0 or p_expected_revision<0 then raise exception 'delivery preferences are invalid' using errcode='22023'; end if;
  v_email:=case when p_delivery_mode='email' then lower(btrim(coalesce(p_recipient_email,''))) else null end;
  v_subject:=case when p_delivery_mode='email' then btrim(coalesce(p_subject,'')) else null end;
  v_body:=case when p_delivery_mode='email' then btrim(replace(coalesce(p_body,''),E'\r\n',E'\n')) else null end;
  if p_delivery_mode='email' and (p_confirmed is distinct from true or v_email !~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$' or char_length(v_email)>320
    or char_length(v_subject) not between 1 and 180 or v_subject ~ '[[:cntrl:]]'
    or char_length(v_body) not between 1 and 12000 or replace(v_body,E'\n','') ~ '[[:cntrl:]]') then raise exception 'confirmed recipient or plain-text email snapshot is invalid' using errcode='22023'; end if;
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
  if not found then raise exception 'active workspace membership required' using errcode='42501'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
  if not found or v_p.owner_id<>v_actor or v_p.archived_at is not null or v_p.current_version_id<>p_version_id or v_p.status<>'draft' or v_p.owner_epoch<>p_owner_epoch then raise exception 'current assigned draft is unavailable' using errcode='42501'; end if;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id for update;
  if not found or v_v.submitted_at is not null or v_v.revision<>p_expected_revision then raise exception 'draft revision changed' using errcode='40001'; end if;
  perform 1 from public.draft_edit_leases l where l.org_id=p_org_id and l.proposal_id=p_proposal_id and l.version_id=p_version_id
    and l.holder_id=v_actor and l.client_instance_id=p_client_instance_id and l.token_hash=decode(p_token_hash_hex,'hex')
    and l.fence=p_fence and l.owner_epoch=p_owner_epoch and l.revoked_at is null and l.expires_at>clock_timestamp() for update;
  if not found then raise exception 'active editing lease required' using errcode='42501'; end if;
  if p_delivery_mode='email' and lower(btrim(coalesce(v_v.client_snapshot->>'contactEmail','')))<>v_email then raise exception 'delivery recipient must match the saved proposal contact' using errcode='42501'; end if;
  select * into v_old from public.proposal_delivery_preferences d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id for update;
  if not found and p_delivery_mode='export_only' then return jsonb_build_object('changed',false,'revision',v_v.revision,'deliveryMode','export_only'); end if;
  v_changed:=not found or v_old.delivery_mode is distinct from p_delivery_mode or v_old.recipient_email is distinct from v_email
    or v_old.email_confirmed is distinct from (p_delivery_mode='email') or v_old.email_subject is distinct from v_subject or v_old.email_body is distinct from v_body;
  if not v_changed then return jsonb_build_object('changed',false,'revision',v_v.revision,'deliveryMode',p_delivery_mode); end if;
  insert into public.proposal_delivery_preferences(org_id,proposal_id,version_id,delivery_mode,recipient_email,email_confirmed,email_subject,email_body,confirmed_by,confirmed_at,updated_by,updated_at)
    values(p_org_id,p_proposal_id,p_version_id,p_delivery_mode,v_email,p_delivery_mode='email',v_subject,v_body,case when p_delivery_mode='email' then v_actor else null end,case when p_delivery_mode='email' then clock_timestamp() else null end,v_actor,clock_timestamp())
    on conflict(org_id,proposal_id,version_id) do update set delivery_mode=excluded.delivery_mode,recipient_email=excluded.recipient_email,email_confirmed=excluded.email_confirmed,email_subject=excluded.email_subject,email_body=excluded.email_body,confirmed_by=excluded.confirmed_by,confirmed_at=excluded.confirmed_at,updated_by=excluded.updated_by,updated_at=excluded.updated_at;
  update public.proposal_versions set revision=revision+1,updated_at=clock_timestamp() where org_id=p_org_id and proposal_id=p_proposal_id and id=p_version_id returning * into v_v;
  update public.proposals set updated_at=clock_timestamp() where org_id=p_org_id and id=p_proposal_id;
  insert into public.proposal_contributors(org_id,proposal_id,user_id,first_contributed_at,last_contributed_at) values(p_org_id,p_proposal_id,v_actor,clock_timestamp(),clock_timestamp())
    on conflict(org_id,proposal_id,user_id) do update set last_contributed_at=excluded.last_contributed_at;
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id)
    values(p_org_id,v_actor,'proposal.delivery_preferences_updated','proposal_version',p_version_id,jsonb_build_object('delivery_mode',p_delivery_mode,'recipient_confirmed',p_delivery_mode='email','revision',v_v.revision),p_proposal_id,p_version_id);
  return jsonb_build_object('changed',true,'revision',v_v.revision,'deliveryMode',p_delivery_mode);
end $$;

create function public.get_proposal_delivery_preferences(p_org_id uuid,p_proposal_id uuid,p_version_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id(); v_p public.proposals%rowtype; v_d public.proposal_delivery_preferences%rowtype;
begin
  if v_actor is null or not private.can_read_proposal(p_org_id,p_proposal_id) then raise exception 'delivery preferences unavailable' using errcode='42501'; end if;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id;
  if v_p.current_version_id<>p_version_id then raise exception 'delivery preferences unavailable' using errcode='42501'; end if;
  select * into v_d from public.proposal_delivery_preferences d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_version_id;
  return jsonb_build_object('deliveryMode',coalesce(v_d.delivery_mode,'export_only'),'recipientEmail',v_d.recipient_email,'emailConfirmed',coalesce(v_d.email_confirmed,false),'subject',v_d.email_subject,'body',v_d.email_body,'revision',(select v.revision from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_version_id));
end $$;

create or replace function public.start_proposal_revision(p_org_id uuid,p_proposal_id uuid,p_expected_version_id uuid,p_expected_hash_hex text,p_request_key uuid)
returns table(version_id uuid,version_no integer,revision bigint,owner_epoch bigint)
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=private.current_verified_user_id();v_p public.proposals%rowtype;v_v public.proposal_versions%rowtype;v_version uuid:=extensions.gen_random_uuid();v_no integer;v_document jsonb;v_client_snapshot jsonb;v_sources jsonb;v_existing public.proposal_versions%rowtype;v_request public.proposal_revision_requests%rowtype;
begin
  if v_actor is null or p_expected_hash_hex !~ '^[0-9a-f]{64}$' then raise exception 'revision request invalid' using errcode='22023'; end if;
  perform 1 from public.organizations o where o.id=p_org_id and o.state='active' for key share;
  perform 1 from public.memberships m where m.org_id=p_org_id and m.user_id=v_actor and m.status='active' for share;
  select * into v_p from public.proposals p where p.org_id=p_org_id and p.id=p_proposal_id for update;
  if not found or v_p.owner_id<>v_actor or v_p.archived_at is not null then raise exception 'revision request denied or stale' using errcode='42501'; end if;
  select * into v_request from public.proposal_revision_requests r where r.org_id=p_org_id and r.proposal_id=p_proposal_id and r.request_key=p_request_key;
  if found then
    if v_request.requested_by<>v_actor or v_request.source_version_id<>p_expected_version_id or encode(v_request.source_content_hash,'hex')<>p_expected_hash_hex then raise exception 'revision request key was reused with different input' using errcode='23505'; end if;
    select * into v_existing from public.proposal_versions v2 where v2.org_id=p_org_id and v2.proposal_id=p_proposal_id and v2.id=v_request.new_version_id;
    return query select v_existing.id,v_existing.version_no,v_existing.revision,v_p.owner_epoch; return;
  end if;
  if v_p.current_version_id<>p_expected_version_id then raise exception 'revision request is stale' using errcode='40001'; end if;
  select * into v_v from public.proposal_versions v where v.org_id=p_org_id and v.proposal_id=p_proposal_id and v.id=p_expected_version_id for update;
  if not found or v_v.submitted_at is null or encode(v_v.snapshot_hash,'hex')<>p_expected_hash_hex or v_v.snapshot_hash is distinct from private.proposal_snapshot_hash(v_v.frozen_snapshot) then raise exception 'approved snapshot changed' using errcode='40001'; end if;
  if v_p.status not in ('approved','released','changes_requested','rejected') then raise exception 'proposal state does not allow a new revision' using errcode='40001'; end if;
  if exists(select 1 from public.proposal_delivery_operations d where d.org_id=p_org_id and d.proposal_id=p_proposal_id and d.version_id=p_expected_version_id and d.status in ('queued','sending','unknown')) then raise exception 'delivery outcome must be resolved before a new revision' using errcode='55000'; end if;
  select coalesce(max(v2.version_no),0)+1 into v_no from public.proposal_versions v2 where v2.org_id=p_org_id and v2.proposal_id=p_proposal_id;
  v_document:=jsonb_set(v_v.proposal_document,'{sections}',coalesce((select jsonb_agg(jsonb_set(s,'{sourceRefs}','[]'::jsonb,true) order by n) from jsonb_array_elements(v_v.proposal_document->'sections') with ordinality e(s,n)),'[]'::jsonb),true);
  v_client_snapshot:=coalesce(v_v.frozen_snapshot->'client',v_v.client_snapshot);
  v_sources:=coalesce(v_v.frozen_snapshot->'sources','[]'::jsonb);
  insert into public.proposal_versions(org_id,proposal_id,id,version_no,revision,intake,commercial,proposal_document,created_by,client_snapshot,required_source_digests,branding_snapshot,document_gaps,document_warnings)
    values(p_org_id,p_proposal_id,v_version,v_no,0,v_v.intake,v_v.commercial,v_document,v_actor,v_client_snapshot,v_sources,v_v.frozen_snapshot#>'{organization,branding}','[]'::jsonb,'[]'::jsonb);
  insert into public.proposal_contributors(org_id,proposal_id,user_id,first_contributed_at,last_contributed_at) values(p_org_id,p_proposal_id,v_actor,clock_timestamp(),clock_timestamp())
    on conflict(org_id,proposal_id,user_id) do update set last_contributed_at=excluded.last_contributed_at;
  perform set_config('proposal.lifecycle_transition','new_revision',true);
  update public.proposals set current_version_id=v_version,status='draft',updated_at=clock_timestamp() where org_id=p_org_id and id=p_proposal_id;
  insert into public.proposal_revision_requests(org_id,proposal_id,request_key,requested_by,source_version_id,source_content_hash,new_version_id)
    values(p_org_id,p_proposal_id,p_request_key,v_actor,p_expected_version_id,v_v.snapshot_hash,v_version);
  insert into public.audit_events(org_id,actor_id,action,resource_type,resource_id,metadata,proposal_id,version_id)
    values(p_org_id,v_actor,'proposal.revision_started','proposal_version',v_version,jsonb_build_object('from_version_id',p_expected_version_id,'from_version_no',v_v.version_no,'version_no',v_no,'request_key',p_request_key,'source_reattachment_required',jsonb_array_length(v_sources)>0),p_proposal_id,v_version);
  return query select v_version,v_no,0::bigint,v_p.owner_epoch;
end $$;

revoke all on function private.can_access_final_proposal_pdf(uuid,uuid,uuid,uuid),private.guard_proposal_lifecycle_transition(),private.guard_pending_proposal_delivery_transition(),private.build_proposal_approval_snapshot(uuid,uuid,uuid,uuid,timestamptz) from public,anon,authenticated;
revoke all on function public.save_proposal_delivery_preferences(uuid,uuid,uuid,uuid,text,bigint,bigint,bigint,text,text,text,text,boolean),public.get_proposal_delivery_preferences(uuid,uuid,uuid) from public,anon;
grant execute on function public.save_proposal_delivery_preferences(uuid,uuid,uuid,uuid,text,bigint,bigint,bigint,text,text,text,text,boolean),public.get_proposal_delivery_preferences(uuid,uuid,uuid) to authenticated;

