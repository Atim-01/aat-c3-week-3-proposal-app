// Revising after requested changes: addressing, resubmission, carried acceptance and final approval.
// Runs in one rolled-back transaction on the local stack: no rows, emails or provider calls remain.
// Set SECTION_REVIEW_MIGRATION to a file path to try that migration inside the same transaction.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const container = "supabase_db_proposal-platform-phase1-local";
const label = execFileSync("docker", ["inspect", "--format", '{{index .Config.Labels "com.supabase.cli.project"}}', container], { encoding: "utf8" }).trim();
assert.equal(label, "proposal-platform-phase1-local", "tests only target the local database container");
const migration = process.env.SECTION_REVIEW_MIGRATION ? readFileSync(process.env.SECTION_REVIEW_MIGRATION, "utf8") : "";

const sql = String.raw`
create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub',p_user,'role','authenticated','aud','authenticated')::text, true);
$$;
create function pg_temp.denied(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return null; exception when others then return sqlstate; end $$;
create function pg_temp.status(p_context jsonb,p_section text) returns text language sql as $$
  select (e->>'decision')||':'||(e->>'changed')||':'||(e->>'addressed') from jsonb_array_elements(p_context->'sections') e where e->>'section'=p_section;
$$;
create function pg_temp.open_requests(p_org uuid,p_proposal uuid,p_version uuid) returns text language sql as $$
  select coalesce(string_agg(b->>'section',','),'') from jsonb_array_elements(private.proposal_submission_blockers(p_org,p_proposal,p_version)) b where b->>'code'='change_request_open';
$$;
do $test$
declare
  owner_id uuid:=gen_random_uuid(); reviewer uuid:=gen_random_uuid(); second uuid:=gen_random_uuid(); rep uuid:=gen_random_uuid(); u uuid; k text;
  org uuid; client uuid; prop uuid; ver uuid; ver2 uuid; ver3 uuid; old_prop uuid; old_ver uuid; h text; h2 text; ctx jsonb; reviews jsonb; r record; n integer; before_hash text;
  inst uuid:=gen_random_uuid(); tok text:=repeat('a',64); fence bigint; epoch bigint; rev bigint; address text; decide text; priced jsonb:='{"kind":"fixed","currency":"USD","items":[{"description":"Work","quantity":1,"unit_price_minor":"100000"}],"discount_minor":"0","tax_bps":"0","subtotal_minor":"100000","tax_minor":"0","total_minor":"100000"}';
  keys text[]:=array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps'];
  doc jsonb:=jsonb_build_object('schemaVersion','proposal-v1','sections',(select jsonb_agg(jsonb_build_object('key',s,'body','Synthetic '||s,'sourceRefs','[]'::jsonb) order by o) from unnest(array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps']) with ordinality e(s,o)));
  intake jsonb:='{"company_name":"Synthetic Co","client_name":"Synthetic Contact","client_email":"contact@example.test","date_of_call":"2027-01-02","salesperson_name":"Synthetic Owner","client_needs_summary":"Need","project_scope":"Scope","goals_and_objectives":"Goals","recommended_services":"Services","proposed_timeline":"TBD","estimated_pricing":"TBD"}';
begin
  foreach u in array array[owner_id,reviewer,second,rep] loop
    insert into auth.users(id,email,email_confirmed_at,aud,role,raw_user_meta_data) values(u,'revision-'||u||'@example.test',now(),'authenticated','authenticated',jsonb_build_object('full_name',case when u=reviewer then 'Synthetic Reviewer' else 'Synthetic User' end));
  end loop;
  perform pg_temp.login(owner_id);
  select organization_id into org from public.create_organization('Synthetic revision');
  insert into public.memberships(org_id,user_id,role) values(org,reviewer,'manager'),(org,second,'manager'),(org,rep,'sales_rep');
  client:=public.create_client(org,'Synthetic Co','Synthetic Contact','contact@example.test','Services');
  select c.proposal_id,c.version_id into prop,ver from public.create_proposal(org,client,'Revision',intake,'{"kind":"tbd","currency":"USD","items":[]}') c;
  select l.fence,l.owner_epoch,l.revision into fence,epoch,rev from public.acquire_draft_lease(org,prop,ver,inst,tok,false) l;
  update public.proposal_versions set proposal_document=doc where id=ver;
  assert public.get_section_revision_context(org,prop,ver) is null and pg_temp.open_requests(org,prop,ver)='', 'a first version has no earlier feedback';
  select s.snapshot_hash into h from public.submit_proposal_for_review(org,prop,ver,rev,epoch,inst,tok,fence,reviewer,gen_random_uuid()) s;

  -- Accept all but three sections: two need changes and one is left unreviewed.
  perform pg_temp.login(reviewer);
  foreach k in array keys loop
    if k not in ('scope','timeline','terms') then perform public.save_section_review(org,prop,ver,h,k,'accepted',''); end if;
  end loop;
  assert pg_temp.denied(format('select * from public.decide_proposal_review(%L,%L,%L,%L,''approved'','''','''',%L)',org,prop,ver,h,gen_random_uuid()))='55000', 'approval needs every section accepted';
  perform public.save_section_review(org,prop,ver,h,'scope','changes_requested','List the exclusions.');
  perform public.save_section_review(org,prop,ver,h,'timeline','changes_requested','Confirm the start date.');
  perform public.decide_proposal_review(org,prop,ver,h,'changes_requested','','',gen_random_uuid());

  -- The author revises.
  perform pg_temp.login(owner_id);
  select v.version_id into ver2 from public.start_proposal_revision(org,prop,ver,h,gen_random_uuid()) v;
  select l.fence,l.owner_epoch,l.revision into fence,epoch,rev from public.acquire_draft_lease(org,prop,ver2,inst,tok,false) l;
  ctx:=public.get_section_revision_context(org,prop,ver2);
  assert ctx->>'reviewerName'='Synthetic Reviewer' and (ctx->>'previousVersionNo')::int=1 and pg_temp.status(ctx,'scope')='changes_requested:false:false' and pg_temp.status(ctx,'objectives')='accepted:false:false', 'the author sees the feedback per section: '||ctx::text;
  assert pg_temp.open_requests(org,prop,ver2)='scope,timeline', 'open requests block resubmission';
  assert pg_temp.denied(format('select * from public.submit_proposal_for_review(%L,%L,%L,%s,%s,%L,%L,%s,%L,%L)',org,prop,ver2,rev,epoch,inst,tok,fence,reviewer,gen_random_uuid()))='P0001', 'direct submission is blocked too';
  address:=format('select public.set_change_request_addressed(%L,%L,%L,%L,%L,%s,%s,',org,prop,ver2,inst,tok,fence,epoch);
  assert pg_temp.denied(address||'''scope'',true)')='55000', 'an unrevised section cannot be marked as addressed';
  assert pg_temp.denied(address||'''objectives'',true)')='22023', 'only requested changes can be addressed';
  assert pg_temp.denied(format('select public.set_change_request_addressed(%L,%L,%L,%L,%L,%s,%s,''scope'',true)',org,prop,ver2,inst,repeat('b',64),fence,epoch))='42501', 'an editing lease is required';

  -- Revise through the existing section versions, as the AI chat does.
  perform public.ensure_proposal_section_versions(org,prop,ver2);
  n:=public.record_proposal_section_revision(org,prop,ver2,inst,tok,fence,epoch,'scope','Scope with exclusions.','',null);
  assert pg_temp.status(public.get_section_revision_context(org,prop,ver2),'scope')='changes_requested:false:false', 'an unselected version does not count as revised';
  rev:=public.select_proposal_section_version(org,prop,ver2,inst,tok,fence,epoch,rev,'scope',n);
  ctx:=public.set_change_request_addressed(org,prop,ver2,inst,tok,fence,epoch,'scope',true);
  assert pg_temp.status(ctx,'scope')='changes_requested:true:true' and pg_temp.open_requests(org,prop,ver2)='timeline', 'the request is addressed';
  ctx:=public.set_change_request_addressed(org,prop,ver2,inst,tok,fence,epoch,'scope',false);
  assert pg_temp.open_requests(org,prop,ver2)='scope,timeline', 'an addressed request can be reopened';
  perform public.set_change_request_addressed(org,prop,ver2,inst,tok,fence,epoch,'scope',true);
  rev:=public.select_proposal_section_version(org,prop,ver2,inst,tok,fence,epoch,rev,'scope',1);
  assert pg_temp.open_requests(org,prop,ver2)='scope,timeline', 'returning to the reviewed text opens the request again';
  rev:=public.select_proposal_section_version(org,prop,ver2,inst,tok,fence,epoch,rev,'scope',n);
  rev:=public.refresh_canonical_proposal_sections(org,prop,ver2,inst,tok,fence,epoch,rev,'Starts on 1 March.','Synthetic investment','Synthetic terms');
  assert (select v.body from public.proposal_section_selections s join public.proposal_section_versions v on v.version_id=s.version_id and v.section_key=s.section_key and v.version_no=s.selected_version_no where s.version_id=ver2 and s.section_key='timeline')='Starts on 1 March.', 'the refreshed timeline is the selected version';
  perform public.set_change_request_addressed(org,prop,ver2,inst,tok,fence,epoch,'timeline',true);
  n:=public.record_proposal_section_revision(org,prop,ver2,inst,tok,fence,epoch,'solution','A different solution.','',null);
  rev:=public.select_proposal_section_version(org,prop,ver2,inst,tok,fence,epoch,rev,'solution',n);
  assert pg_temp.open_requests(org,prop,ver2)='', 'all requests are addressed';
  assert (select count(*) from public.audit_events where version_id=ver2 and action='proposal.change_request_addressed')=3 and (select count(*) from public.audit_events where version_id=ver2 and action='proposal.change_request_reopened')=1, 'addressing and reopening are audited';
  select s.snapshot_hash into h2 from public.submit_proposal_for_review(org,prop,ver2,rev,epoch,inst,tok,fence,reviewer,gen_random_uuid()) s;
  assert pg_temp.denied(address||'''scope'',false)')='42501', 'requests are closed once resubmitted';
  for i in 1..2 loop
    select * into r from public.prepare_workflow_notification(org,'proposal.submitted',ver2);
    assert r.event_kind='proposal.resubmitted' and r.should_send=(i=1), 'one resubmission notification';
  end loop;

  -- Only changed, requested and previously unreviewed sections need review, also for a replacement reviewer.
  foreach u in array array[reviewer,second] loop
    if u=second then perform pg_temp.login(owner_id); perform public.reassign_proposal_reviewer(org,prop,ver2,second,'Synthetic reassignment'); end if;
    perform pg_temp.login(u);
    reviews:=public.get_proposal_review_detail(org,prop,ver2)->'sectionReviews';
    assert (select string_agg(e->>'section',',') from jsonb_array_elements(reviews) e)='executive_summary,objectives,deliverables,investment,assumptions,next_steps'
      and not exists(select 1 from jsonb_array_elements(reviews) e where e->>'decision'<>'accepted' or (e->>'carriedFrom')::int<>1), 'unchanged accepted sections stay accepted: '||reviews::text;
  end loop;
  ctx:=public.get_section_revision_context(org,prop,ver2);
  assert (select e->>'previousBody'='Synthetic scope' and e->>'feedback'='List the exclusions.' from jsonb_array_elements(ctx->'sections') e where e->>'section'='scope'), 'the reviewer can compare with the earlier text';
  decide:=format('select * from public.decide_proposal_review(%L,%L,%L,%L,''approved'','''','''',',org,prop,ver2,h2);
  perform public.save_section_review(org,prop,ver2,h2,'scope','accepted','');
  perform public.save_section_review(org,prop,ver2,h2,'timeline','accepted','');
  perform public.save_section_review(org,prop,ver2,h2,'terms','accepted','');
  assert pg_temp.denied(decide||format('%L)',gen_random_uuid()))='55000', 'a modified section needs a fresh review';
  perform public.save_section_review(org,prop,ver2,h2,'solution','accepted','');
  select * into r from public.decide_proposal_review(org,prop,ver2,h2,'approved','','',gen_random_uuid());
  assert r.proposal_status='approved', 'the complete proposal is approved';
  u:=r.decision_id;
  for i in 1..2 loop
    select * into r from public.prepare_workflow_notification(org,'proposal.approved',u);
    assert r.should_send=(i=1), 'one decision notification';
  end loop;
  assert (select jsonb_array_length(section_reviews) from public.approval_decisions where version_id=ver2)=10, 'the approval records every section';
  assert private.proposal_snapshot_hash((select frozen_snapshot from public.proposal_versions where id=ver))=decode(h,'hex') and private.proposal_snapshot_hash((select frozen_snapshot from public.proposal_versions where id=ver2))=decode(h2,'hex'), 'frozen versions are unchanged';

  -- Revising an approved proposal keeps acceptance, including the original version number. Changed pricing needs review.
  perform pg_temp.login(owner_id);
  select v.version_id into ver3 from public.start_proposal_revision(org,prop,ver2,h2,gen_random_uuid()) v;
  update public.proposal_versions set commercial=priced where id=ver3;
  ctx:=public.get_section_revision_context(org,prop,ver3);
  assert pg_temp.status(ctx,'investment')='accepted:true:false' and pg_temp.status(ctx,'terms')='accepted:true:false' and pg_temp.status(ctx,'scope')='accepted:false:false', 'changed pricing affects only its sections';
  assert (select e->>'acceptedIn' from jsonb_array_elements(ctx->'sections') e where e->>'section'='objectives')='1' and (select e->>'acceptedIn' from jsonb_array_elements(ctx->'sections') e where e->>'section'='scope')='2', 'acceptance keeps its original version';

  -- Feedback recorded before section reviews existed has no section requests, so it cannot block its author.
  select c.proposal_id,c.version_id into old_prop,old_ver from public.create_proposal(org,client,'Earlier review',intake,'{"kind":"tbd","currency":"USD","items":[]}') c;
  select l.fence,l.owner_epoch,l.revision into fence,epoch,rev from public.acquire_draft_lease(org,old_prop,old_ver,inst,tok,false) l;
  update public.proposal_versions set proposal_document=doc where id=old_ver;
  select s.snapshot_hash into h from public.submit_proposal_for_review(org,old_prop,old_ver,rev,epoch,inst,tok,fence,reviewer,gen_random_uuid()) s;
  perform pg_temp.login(reviewer);
  assert public.get_proposal_review_detail(org,old_prop,old_ver)->'sectionReviews'='[]' and (public.get_proposal_review_detail(org,old_prop,old_ver)->>'canDecide')::boolean, 'a proposal already in review opens normally';
  perform public.decide_proposal_review(org,old_prop,old_ver,h,'changes_requested','Overall feedback only.','',gen_random_uuid());
  perform pg_temp.login(owner_id);
  select v.version_id into ver3 from public.start_proposal_revision(org,old_prop,old_ver,h,gen_random_uuid()) v;
  assert private.proposal_submission_blockers(org,old_prop,ver3)='[]' and public.get_section_revision_context(org,old_prop,ver3)->>'reason'='Overall feedback only.', 'overall feedback does not block resubmission';
  select l.fence,l.owner_epoch,l.revision into fence,epoch,rev from public.acquire_draft_lease(org,old_prop,ver3,inst,tok,false) l;
  perform public.submit_proposal_for_review(org,old_prop,ver3,rev,epoch,inst,tok,fence,reviewer,gen_random_uuid());
  perform pg_temp.login(reviewer);
  assert public.get_proposal_review_detail(org,old_prop,ver3)->'sectionReviews'='[]', 'sections never accepted are not treated as accepted';
  perform pg_temp.login(rep);
  assert pg_temp.denied(format('select public.get_section_revision_context(%L,%L,%L)',org,prop,ver2))='42501', 'unrelated sales reps cannot read feedback';
  assert not has_table_privilege('authenticated','public.proposal_addressed_changes','select,insert,update,delete') and not has_function_privilege('anon','public.get_section_revision_context(uuid,uuid,uuid)','execute')
    and not has_function_privilege('anon','public.set_change_request_addressed(uuid,uuid,uuid,uuid,text,bigint,bigint,text,boolean)','execute'), 'there is no direct access';
end $test$;
select 'revision change requests: passed';
`;
const output = execFileSync("docker", ["exec", "-i", container, "psql", "-v", "ON_ERROR_STOP=1", "-At", "-U", "postgres", "-d", "postgres"], { input: `begin;\n${migration}\n${sql}\nrollback;\n`, encoding: "utf8" });
assert.match(output, /revision change requests: passed/);
console.log("Revision change request integration passed (rolled back; no provider or email calls).");
