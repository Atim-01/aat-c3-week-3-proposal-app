// The reviewer chosen by a Sales Rep is the one stored, notified, queued, allowed to decide and named in the PDF.
// Uses distinct Owner, Sales Manager and Sales Rep accounts in one rolled-back transaction on the local stack.
// No rows, emails or provider calls remain.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const container = "supabase_db_proposal-platform-phase1-local";
const label = execFileSync("docker", ["inspect", "--format", '{{index .Config.Labels "com.supabase.cli.project"}}', container], { encoding: "utf8" }).trim();
assert.equal(label, "proposal-platform-phase1-local", "tests only target the local database container");

const sql = String.raw`
create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub',p_user,'role','authenticated','aud','authenticated')::text, true);
$$;
create function pg_temp.denied(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return null; exception when others then return sqlstate||' '||sqlerrm; end $$;
do $test$
declare
  own uuid:=gen_random_uuid(); mgr uuid:=gen_random_uuid(); rep uuid:=gen_random_uuid(); adm uuid:=gen_random_uuid(); gone uuid:=gen_random_uuid();
  u uuid; chosen uuid; other uuid; bad uuid; s text; h text; i integer; r record; org uuid; client uuid; prop uuid; ver uuid; op uuid; claim uuid; ctx jsonb; submit text;
  inst uuid; tok text:=repeat('a',64); fence bigint; epoch bigint; rev bigint;
  names jsonb:=jsonb_build_object(own,'Aaron Owner',mgr,'Zoe Manager',rep,'Riley Rep',adm,'Ada Admin',gone,'Gale Former');
  sections text[]:=array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps'];
  intake jsonb:='{"company_name":"Synthetic Co","client_name":"Synthetic Contact","client_email":"contact@example.test","date_of_call":"2027-01-02","salesperson_name":"Riley Rep","client_needs_summary":"Need","project_scope":"Scope","goals_and_objectives":"Goals","recommended_services":"Services","proposed_timeline":"TBD","estimated_pricing":"TBD"}';
begin
  foreach u in array array[own,mgr,rep,adm,gone] loop
    insert into auth.users(id,email,email_confirmed_at,aud,role,raw_user_meta_data) values(u,'reviewer-'||u||'@example.test',now(),'authenticated','authenticated',jsonb_build_object('full_name',names->>u::text));
  end loop;
  perform pg_temp.login(own);
  select organization_id into org from public.create_organization('Synthetic reviewer assignment');
  insert into public.memberships(org_id,user_id,role,status) values(org,mgr,'manager','active'),(org,rep,'sales_rep','active'),(org,adm,'admin','active'),(org,gone,'manager','deactivated');

  -- The owner sorts first, which is the case that used to replace the selected manager.
  foreach chosen in array array[mgr,own] loop
    other:=case when chosen=mgr then own else mgr end;
    perform pg_temp.login(rep);
    client:=public.create_client(org,'Synthetic Co '||left(chosen::text,8),'Synthetic Contact','contact@example.test','Services');
    select c.proposal_id,c.version_id into prop,ver from public.create_proposal(org,client,'Reviewer assignment',intake,'{"kind":"tbd","currency":"USD","items":[]}') c;
    for i in 1..2 loop
      perform pg_temp.login(rep); inst:=gen_random_uuid();
      select l.fence,l.owner_epoch,l.revision into fence,epoch,rev from public.acquire_draft_lease(org,prop,ver,inst,tok,false) l;
      if i=1 then
        update public.proposal_versions set proposal_document=jsonb_build_object('schemaVersion','proposal-v1','sections',(select jsonb_agg(jsonb_build_object('key',e.k,'body','Synthetic '||e.k,'sourceRefs','[]'::jsonb) order by n) from unnest(sections) with ordinality e(k,n))) where id=ver;
      end if;
      assert public.get_proposal_submission_readiness(org,prop,ver)#>>'{eligibleReviewers,0,userId}'=own::text, 'the owner is listed first';
      submit:=format('select * from public.submit_proposal_for_review(%L,%L,%L,%s,%s,%L,%L,%s,',org,prop,ver,rev,epoch,inst,tok,fence);
      foreach bad in array array[rep,adm,gone,gen_random_uuid()] loop
        s:=pg_temp.denied(submit||format('%L,%L)',bad,gen_random_uuid()));
        assert s='42501 independent reviewer is unavailable', 'an ineligible reviewer is refused with its own reason: '||coalesce(s,'accepted');
      end loop;
      assert (select status from public.proposals where id=prop)='draft' and not exists(select 1 from public.proposal_review_assignments where version_id=ver), 'a refused reviewer is never replaced by the owner';

      select x.snapshot_hash into h from public.submit_proposal_for_review(org,prop,ver,rev,epoch,inst,tok,fence,chosen,gen_random_uuid()) x;
      select count(*) n,min(a.reviewer_id::text) id into r from public.proposal_review_assignments a where a.version_id=ver;
      assert r.n=1 and r.id=chosen::text, 'the chosen reviewer is stored';
      assert (select metadata->>'reviewer_id' from public.audit_events where version_id=ver and action='proposal.submitted')=chosen::text, 'the audit record names the chosen reviewer';
      select * into r from public.prepare_workflow_notification(org,'proposal.submitted',ver);
      assert r.should_send and r.recipient_email='reviewer-'||chosen||'@example.test' and r.event_kind=case when i=1 then 'proposal.submitted' else 'proposal.resubmitted' end, 'the chosen reviewer is notified';
      assert (select count(*) from public.workflow_notification_intents where version_id=ver)=1, 'nobody else is notified';
      assert public.list_proposal_version_history(org,prop,10)#>>'{0,reviewer}'=names->>chosen::text, 'history names the chosen reviewer';

      foreach u in array array[other,adm,rep] loop
        perform pg_temp.login(u);
        assert (public.get_proposal_review_detail(org,prop,ver)->>'canDecide')='false', 'other members cannot decide';
        assert pg_temp.denied(format('select public.save_section_review(%L,%L,%L,%L,''scope'',''accepted'','''')',org,prop,ver,h)) like '42501%'
          and pg_temp.denied(format('select * from public.decide_proposal_review(%L,%L,%L,%L,''rejected'',''Synthetic reason'','''',%L)',org,prop,ver,h,gen_random_uuid())) like '42501%', 'direct calls by other members are refused';
      end loop;
      perform pg_temp.login(other);
      assert not exists(select 1 from public.list_assigned_proposal_reviews(org,50,null) q where q.version_id=ver), 'the review is not in another queue';
      perform pg_temp.login(chosen);
      assert exists(select 1 from public.list_assigned_proposal_reviews(org,50,null) q where q.version_id=ver) and (public.get_proposal_review_detail(org,prop,ver)->>'canDecide')='true', 'the review is in the chosen reviewer''s queue';
      if i=1 then
        perform public.decide_proposal_review(org,prop,ver,h,'changes_requested','Synthetic change request','',gen_random_uuid());
        perform pg_temp.login(rep);
        select v.version_id into ver from public.start_proposal_revision(org,prop,ver,h,gen_random_uuid()) v;
        assert (select a.reviewer_id from public.proposal_review_assignments a where a.proposal_id=prop order by a.assigned_at desc limit 1)=chosen, 'the revision can carry the same reviewer forward';
      else
        foreach s in array sections loop perform public.save_section_review(org,prop,ver,h,s,'accepted',''); end loop;
        perform public.decide_proposal_review(org,prop,ver,h,'approved','','',gen_random_uuid());
      end if;
    end loop;

    perform pg_temp.login(rep);
    op:=(public.create_proposal_pdf_export(org,prop,ver,gen_random_uuid())->>'operationId')::uuid;
    claim:=gen_random_uuid(); perform set_config('request.jwt.claims','{"role":"service_role"}',true);
    select c.claim_id into claim from public.claim_generation_operation(op,claim) c;
    ctx:=public.load_approved_pdf_export_context(op,claim);
    assert ctx->>'approvedBy'=names->>chosen::text, 'the approved PDF names the chosen reviewer: '||(ctx->>'approvedBy');
  end loop;
end $test$;
select 'reviewer assignment: passed';
`;
const output = execFileSync("docker", ["exec", "-i", container, "psql", "-v", "ON_ERROR_STOP=1", "-At", "-U", "postgres", "-d", "postgres"], { input: `begin;\n${sql}\nrollback;\n`, encoding: "utf8" });
assert.match(output, /reviewer assignment: passed/);
console.log("Reviewer assignment integration passed (rolled back; no provider or email calls).");
