// Section decisions stay private drafts until the reviewer finalises the whole version.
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
do $test$
declare
  owner_id uuid:=gen_random_uuid(); reviewer uuid:=gen_random_uuid(); second uuid:=gen_random_uuid(); adm uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); u uuid;
  org uuid; client uuid; prop uuid; ver uuid; h text; reviews jsonb; detail jsonb; hist jsonb; r record; key uuid:=gen_random_uuid(); events bigint; i integer;
  inst uuid:=gen_random_uuid(); tok text:=repeat('a',64); fence bigint; epoch bigint; rev bigint; save text; decide text;
  intake jsonb:='{"company_name":"Synthetic Co","client_name":"Synthetic Contact","client_email":"contact@example.test","date_of_call":"2027-01-02","salesperson_name":"Synthetic Owner","client_needs_summary":"Need","project_scope":"Scope","goals_and_objectives":"Goals","recommended_services":"Services","proposed_timeline":"TBD","estimated_pricing":"TBD"}';
begin
  foreach u in array array[owner_id,reviewer,second,adm,outsider] loop
    insert into auth.users(id,email,email_confirmed_at,aud,role,raw_user_meta_data) values(u,'section-'||u||'@example.test',now(),'authenticated','authenticated','{"full_name":"Synthetic User"}');
  end loop;
  perform pg_temp.login(owner_id);
  select organization_id into org from public.create_organization('Synthetic section review');
  insert into public.memberships(org_id,user_id,role) values(org,reviewer,'manager'),(org,second,'manager'),(org,adm,'admin');
  client:=public.create_client(org,'Synthetic Co','Synthetic Contact','contact@example.test','Services');
  select c.proposal_id,c.version_id into prop,ver from public.create_proposal(org,client,'Section review',intake,'{"kind":"tbd","currency":"USD","items":[]}') c;
  select l.fence,l.owner_epoch,l.revision into fence,epoch,rev from public.acquire_draft_lease(org,prop,ver,inst,tok,false) l;
  update public.proposal_versions set proposal_document=jsonb_build_object('schemaVersion','proposal-v1','sections',(
    select jsonb_agg(jsonb_build_object('key',s,'body','Synthetic '||s,'sourceRefs','[]'::jsonb) order by n)
    from unnest(array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps']) with ordinality e(s,n))) where id=ver;
  select s.snapshot_hash into h from public.submit_proposal_for_review(org,prop,ver,rev,epoch,inst,tok,fence,reviewer,gen_random_uuid()) s;
  select count(*) into events from public.audit_events where org_id=org;
  save:=format('select public.save_section_review(%L,%L,%L,%L,',org,prop,ver,h);

  foreach u in array array[owner_id,second,adm,outsider] loop
    perform pg_temp.login(u);
    assert pg_temp.denied(save||'''scope'',''accepted'','''')')='42501', 'only the assigned independent reviewer can save section decisions';
  end loop;

  perform pg_temp.login(reviewer);
  perform public.save_section_review(org,prop,ver,h,'timeline','changes_requested','  Confirm the start date.  ');
  perform public.save_section_review(org,prop,ver,h,'objectives','changes_requested','Make this measurable.');
  perform public.save_section_review(org,prop,ver,h,'scope','changes_requested','List the exclusions.');
  reviews:=public.save_section_review(org,prop,ver,h,'objectives','accepted','ignored');
  assert reviews='[{"section":"objectives","decision":"accepted","feedback":""},{"section":"scope","decision":"changes_requested","feedback":"List the exclusions."},{"section":"timeline","decision":"changes_requested","feedback":"Confirm the start date."}]', 'each section keeps its own decision and feedback: '||reviews::text;
  assert pg_temp.denied(save||'''scope'',''changes_requested'',''short'')')='23514' and pg_temp.denied(save||'''unknown'',''accepted'','''')')='23514', 'feedback and section are validated';
  assert pg_temp.denied(replace(save,h,repeat('0',64))||'''scope'',''accepted'','''')')='40001', 'a different snapshot is refused';
  assert (select status from public.proposals where id=prop)='in_review' and not exists(select 1 from public.approval_decisions where proposal_id=prop)
    and (select count(*) from public.audit_events where org_id=org)=events, 'drafts do not finalise the review';
  detail:=public.get_proposal_review_detail(org,prop,ver);
  assert detail->'sectionReviews'=reviews, 'the reviewer can resume';
  foreach u in array array[owner_id,second,adm] loop
    perform pg_temp.login(u);
    assert public.get_proposal_review_detail(org,prop,ver)->'sectionReviews'='[]', 'drafts are private to the reviewer';
  end loop;
  assert not has_table_privilege('authenticated','public.proposal_section_reviews','select,insert,update,delete') and not has_table_privilege('anon','public.proposal_section_reviews','select')
    and not has_function_privilege('anon','public.save_section_review(uuid,uuid,uuid,text,text,text,text)','execute'), 'there is no direct access';

  -- A replacement reviewer starts again and the former reviewer loses access.
  perform pg_temp.login(owner_id);
  perform public.reassign_proposal_reviewer(org,prop,ver,second,'Synthetic reassignment');
  perform pg_temp.login(reviewer);
  assert pg_temp.denied(save||'''scope'',''accepted'','''')')='42501', 'the former reviewer is refused';
  perform pg_temp.login(second);
  assert public.get_proposal_review_detail(org,prop,ver)->'sectionReviews'='[]', 'a new reviewer starts without the earlier drafts';
  decide:=format('select * from public.decide_proposal_review(%L,%L,%L,%L,',org,prop,ver,h);
  assert pg_temp.denied(decide||format('''changes_requested'','''','''',%L)',gen_random_uuid()))='22023', 'submitting nothing is refused';
  perform public.save_section_review(org,prop,ver,h,'executive_summary','accepted','');
  perform public.save_section_review(org,prop,ver,h,'next_steps','changes_requested','Name the owner.');
  reviews:=public.save_section_review(org,prop,ver,h,'scope','changes_requested','List the exclusions.');
  assert pg_temp.denied(decide||format('''approved'','''','''',%L)',gen_random_uuid()))='P0001', 'approval is refused while sections need changes';
  assert pg_temp.denied(decide||format('''rejected'','''','''',%L)',gen_random_uuid()))='22023', 'rejection still needs a reason';

  for i in 1..2 loop
    select * into r from public.decide_proposal_review(org,prop,ver,h,'changes_requested','','',key);
    assert r.proposal_status='changes_requested' and r.idempotent=(i=2), 'feedback is submitted once and can be replayed';
  end loop;
  assert pg_temp.denied(save||'''scope'',''accepted'','''')')='40001', 'section decisions are closed after submission';
  select * into r from public.approval_decisions where proposal_id=prop;
  assert r.section_reviews=reviews and r.reason='Changes requested in: scope, next steps.', 'the final record keeps every section decision: '||r.reason;
  assert pg_temp.denied(format('update public.approval_decisions set section_reviews=''[]'' where id=%L',r.id))='42501', 'the final record is append-only';
  assert (select count(*) from public.audit_events where proposal_id=prop and action='proposal.review_decided' and metadata->'sections'='{"executive_summary":"accepted","scope":"changes_requested","next_steps":"changes_requested"}')=1, 'one audit event records the section outcomes';
  perform pg_temp.login(owner_id);
  hist:=public.list_proposal_version_history(org,prop,10);
  assert hist#>'{0,decision,sectionReviews}'=reviews, 'the author sees the submitted feedback';
  assert private.proposal_snapshot_hash((select frozen_snapshot from public.proposal_versions where id=ver))=decode(h,'hex'), 'the frozen version is unchanged';

end $test$;
select 'section review drafts: passed';
`;
const output = execFileSync("docker", ["exec", "-i", container, "psql", "-v", "ON_ERROR_STOP=1", "-At", "-U", "postgres", "-d", "postgres"], { input: `begin;\n${migration}\n${sql}\nrollback;\n`, encoding: "utf8" });
assert.match(output, /section review drafts: passed/);
console.log("Section review integration passed (rolled back; no provider or email calls).");
