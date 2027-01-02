// Supporting documents are optional from generation to PDF export.
// Runs in one rolled-back transaction on the local stack: no rows, emails or provider calls remain.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const container = "supabase_db_proposal-platform-phase1-local";
const label = execFileSync("docker", ["inspect", "--format", '{{index .Config.Labels "com.supabase.cli.project"}}', container], { encoding: "utf8" }).trim();
assert.equal(label, "proposal-platform-phase1-local", "tests only target the local database container");

const sql = String.raw`
begin;
create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub',p_user,'role','authenticated','aud','authenticated')::text, true);
$$;
create function pg_temp.codes(p_org uuid,p_proposal uuid,p_version uuid) returns text[] language sql as $$
  select coalesce(array_agg(b->>'code' order by b->>'code'),'{}') from jsonb_array_elements(private.proposal_submission_blockers(p_org,p_proposal,p_version)) b;
$$;
do $test$
declare
  owner_id uuid:=gen_random_uuid(); reviewer_id uuid:=gen_random_uuid(); org uuid; client uuid; prop uuid; ver uuid; other_prop uuid; other_ver uuid;
  inst uuid:=gen_random_uuid(); tok text:=repeat('a',64); fence bigint; epoch bigint; rev bigint; k text; path text;
  f_ok uuid; f_excluded uuid; f_failed uuid; f_busy uuid; f_late uuid; f_foreign uuid; op uuid:=gen_random_uuid(); ctx jsonb; snap jsonb; h text; st text; ver2 uuid; denied boolean;
  intake jsonb:='{"company_name":"Synthetic Co","client_name":"Synthetic Contact","client_email":"contact@example.test","date_of_call":"2027-01-02","salesperson_name":"Synthetic Owner","client_needs_summary":"Need","project_scope":"Scope","goals_and_objectives":"Goals","recommended_services":"Services","proposed_timeline":"TBD","estimated_pricing":"TBD"}';
begin
  insert into auth.users(id,email,email_confirmed_at,aud,role,raw_user_meta_data) values
    (owner_id,'docs-owner-'||owner_id||'@example.test',now(),'authenticated','authenticated','{"full_name":"Synthetic Owner"}'),
    (reviewer_id,'docs-reviewer-'||reviewer_id||'@example.test',now(),'authenticated','authenticated','{"full_name":"Synthetic Reviewer"}');
  perform pg_temp.login(owner_id);
  select organization_id into org from public.create_organization('Synthetic optional documents');
  insert into public.memberships(org_id,user_id,role) values(org,reviewer_id,'manager');
  client:=public.create_client(org,'Synthetic Co','Synthetic Contact','contact@example.test','Services');
  select c.proposal_id,c.version_id into other_prop,other_ver from public.create_proposal(org,client,'Other proposal',intake,'{"kind":"tbd","currency":"USD","items":[]}') c;
  select c.proposal_id,c.version_id into prop,ver from public.create_proposal(org,client,'Optional documents',intake,'{"kind":"tbd","currency":"USD","items":[]}') c;
  select l.fence,l.owner_epoch,l.revision into fence,epoch,rev from public.acquire_draft_lease(org,prop,ver,inst,tok,false) l;
  update public.proposal_versions set proposal_document=jsonb_build_object('schemaVersion','proposal-v1','sections',(
    select jsonb_agg(jsonb_build_object('key',s,'body','Synthetic '||s,'sourceRefs','[]'::jsonb) order by n)
    from unnest(array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps']) with ordinality e(s,n))) where id=ver;
  assert pg_temp.codes(org,prop,ver)='{}', 'a proposal without documents is ready: '||pg_temp.codes(org,prop,ver)::text;

  for k in select unnest(array['ok','excluded','failed','busy']) loop
    select r.file_id,r.object_path into f_late,path from public.reserve_supporting_file(org,prop,ver,inst,tok,fence,epoch,k||'.txt','text/plain',10,encode(extensions.digest(k,'sha256'),'hex')) r;
    insert into storage.objects(bucket_id,name) values('proposal-evidence',path);
    case k
      when 'ok' then f_ok:=f_late; perform public.finalize_supporting_file(org,f_late,'ready','Included text',null);
      when 'excluded' then f_excluded:=f_late; perform public.finalize_supporting_file(org,f_late,'ready','Excluded text',null);
        perform public.set_supporting_file_inclusion(org,f_late,prop,ver,inst,tok,fence,epoch,false);
      when 'failed' then f_failed:=f_late; perform public.finalize_supporting_file(org,f_late,'failed',null,'No readable text found.');
      else f_busy:=f_late;
    end case;
  end loop;
  assert (select include_in_generation from public.supporting_files where id=f_ok), 'a normal upload is included by default';
  ctx:=private.generation_context(org,prop,ver);
  assert jsonb_array_length(ctx->'evidence')=1 and ctx#>>'{evidence,0,name}'='ok.txt', 'generation uses only ready and included documents';

  assert pg_temp.codes(org,prop,ver)='{}', 'failed, excluded and processing documents must not block: '||pg_temp.codes(org,prop,ver)::text;

  -- Citations to documents that later became unavailable stay harmless; another proposal's document is still refused.
  update public.proposal_versions set proposal_document=jsonb_set(proposal_document,'{sections,0,sourceRefs}',jsonb_build_array('evidence:'||f_failed,'evidence:'||f_busy,'evidence:'||f_excluded,'evidence:'||gen_random_uuid())) where id=ver;
  assert pg_temp.codes(org,prop,ver)='{}', 'unavailable citations must not block: '||pg_temp.codes(org,prop,ver)::text;
  f_foreign:=gen_random_uuid();
  insert into public.supporting_files(org_id,proposal_id,version_id,id,object_path,original_name,mime_type,byte_size,sha256,state,extracted_text,created_by)
    values(org,other_prop,other_ver,f_foreign,org||'/'||other_prop||'/'||other_ver||'/'||f_foreign,'other.txt','text/plain',10,extensions.digest('other','sha256'),'ready','Other',owner_id);
  update public.proposal_versions set proposal_document=jsonb_set(proposal_document,'{sections,0,sourceRefs}',jsonb_build_array('evidence:'||f_foreign)) where id=ver;
  assert pg_temp.codes(org,prop,ver)='{source_not_ready}', 'a document of another proposal is still refused';
  update public.proposal_versions set proposal_document=jsonb_set(proposal_document,'{sections,0,sourceRefs}','["unknown:source"]') where id=ver;
  assert pg_temp.codes(org,prop,ver)='{source_not_ready}', 'an unknown source is still refused';
  update public.proposal_versions set proposal_document=jsonb_set(proposal_document,'{sections,0,sourceRefs}',jsonb_build_array('evidence:'||f_ok)) where id=ver;

  -- A document that finishes during a generation must not change that generation's context.
  insert into public.generation_operations(org_id,proposal_id,version_id,id,kind,requested_by,request_key,request_fingerprint,context_fingerprint,base_revision,owner_epoch,provider_mode,status)
    values(org,prop,ver,op,'generate_full',owner_id,gen_random_uuid(),repeat('b',64),repeat('c',64),rev,epoch,'mock','running');
  perform public.finalize_supporting_file(org,f_busy,'ready','Late text',null);
  assert private.generation_context(org,prop,ver)=jsonb_set(ctx,'{document}',private.generation_context(org,prop,ver)->'document'), 'a late document does not make a running generation stale';
  perform public.set_supporting_file_inclusion(org,f_busy,prop,ver,inst,tok,fence,epoch,true);
  assert jsonb_array_length(private.generation_context(org,prop,ver)->'evidence')=2, 'the user can still include the late document';
  perform public.set_supporting_file_inclusion(org,f_busy,prop,ver,inst,tok,fence,epoch,false);
  update public.generation_operations set status='failed' where id=op;
  select r.file_id into f_late from public.reserve_supporting_file(org,prop,ver,inst,tok,fence,epoch,'slow.txt','text/plain',10,encode(extensions.digest('slow','sha256'),'hex')) r;

  -- Safeguards stay: the owner cannot review, and the lease is required.
  denied:=false; begin perform public.submit_proposal_for_review(org,prop,ver,rev,epoch,inst,tok,fence,owner_id,gen_random_uuid()); exception when insufficient_privilege then denied:=true; end;
  assert denied, 'self review is refused';
  denied:=false; begin perform public.submit_proposal_for_review(org,prop,ver,rev,epoch,inst,repeat('d',64),fence,reviewer_id,gen_random_uuid()); exception when insufficient_privilege then denied:=true; end;
  assert denied, 'an invalid editing lease is refused';

  select s.status,s.snapshot_hash into st,h from public.submit_proposal_for_review(org,prop,ver,rev,epoch,inst,tok,fence,reviewer_id,gen_random_uuid()) s;
  assert st='in_review', 'submission succeeds with failed, excluded and processing documents';
  select frozen_snapshot into snap from public.proposal_versions where id=ver;
  assert jsonb_array_length(snap->'sources')=1 and snap#>>'{sources,0,fileName}'='ok.txt', 'the snapshot lists only ready and included documents: '||(snap->'sources')::text;
  denied:=false; begin perform public.create_proposal_pdf_export(org,prop,ver,gen_random_uuid()); exception when others then denied:=true; end;
  assert denied, 'export before approval is refused';
  perform pg_temp.login(reviewer_id);
  for k in select unnest(array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps']) loop perform public.save_section_review(org,prop,ver,h,k,'accepted',''); end loop;
  select d.proposal_status into st from public.decide_proposal_review(org,prop,ver,h,'approved','','Synthetic approval',gen_random_uuid()) d;
  assert st='approved', 'approval succeeds';
  perform pg_temp.login(owner_id);
  assert public.create_proposal_pdf_export(org,prop,ver,gen_random_uuid())->>'operationId' is not null, 'PDF export starts';

  select r.version_id into ver2 from public.start_proposal_revision(org,prop,ver,h,gen_random_uuid()) r;
  assert pg_temp.codes(org,prop,ver2)='{}', 'a revision does not require reattaching documents: '||pg_temp.codes(org,prop,ver2)::text;
  assert private.proposal_snapshot_hash((select frozen_snapshot from public.proposal_versions where id=ver))=decode(h,'hex'), 'the approved snapshot is unchanged';

  -- Approval, export and delivery functions never read document state.
  assert (select array_agg(distinct p.proname::text order by p.proname::text) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private') and p.prosrc ~ 'supporting_files')
    = array['begin_supporting_file_removal','begin_supporting_file_retry','build_proposal_approval_snapshot','delete_supporting_file','finalize_supporting_file','generation_context','proposal_submission_blockers','reserve_supporting_file','set_supporting_file_inclusion','valid_proposal_source_ref'], 'no other function depends on document state';
end $test$;
select 'optional supporting documents: passed';
rollback;
`;
const output = execFileSync("docker", ["exec", "-i", container, "psql", "-v", "ON_ERROR_STOP=1", "-At", "-U", "postgres", "-d", "postgres"], { input: sql, encoding: "utf8" });
assert.match(output, /optional supporting documents: passed/);
console.log("Optional supporting documents integration passed (rolled back; no provider or email calls).");
