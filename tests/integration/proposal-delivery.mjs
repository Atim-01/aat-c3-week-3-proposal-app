// Email delivery, document names and the intake salesperson name for approved versions.
// Runs in one rolled-back transaction on the local stack: no rows, emails or provider calls remain.
// Set PROPOSAL_DELIVERY_MIGRATION to a file path to try that migration inside the same transaction.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const container = "supabase_db_proposal-platform-phase1-local";
const label = execFileSync("docker", ["inspect", "--format", '{{index .Config.Labels "com.supabase.cli.project"}}', container], { encoding: "utf8" }).trim();
assert.equal(label, "proposal-platform-phase1-local", "tests only target the local database container");
const migration = process.env.PROPOSAL_DELIVERY_MIGRATION ? readFileSync(process.env.PROPOSAL_DELIVERY_MIGRATION, "utf8") : "";

const sql = String.raw`
create function pg_temp.login(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub',p_user,'role','authenticated','aud','authenticated')::text, true);
$$;
create function pg_temp.worker() returns void language sql as $$ select set_config('request.jwt.claims','{"role":"service_role"}',true); $$;
create function pg_temp.denied(p_sql text) returns text language plpgsql as $$
begin execute p_sql; return null; exception when others then return sqlstate; end $$;
do $test$
declare
  owner_id uuid:=gen_random_uuid(); reviewer uuid:=gen_random_uuid(); rep uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); u uuid; email text; i integer;
  org uuid; client uuid; prop uuid; ver uuid; h text; snapshot jsonb; frozen bytea; op uuid; claim uuid; art jsonb; pv jsonb; sent jsonb; job jsonb; k uuid; s text; create_sql text; read_sql text;
  inst uuid:=gen_random_uuid(); tok text:=repeat('a',64); fence bigint; epoch bigint; rev bigint; saved public.proposal_versions%rowtype; sha text:=repeat('c',64);
  intake jsonb:='{"company_name":"Synthetic Co","client_name":"Synthetic Contact","client_email":"Contact@Example.test","date_of_call":"2027-01-02","salesperson_name":"Synthetic Salesperson","client_needs_summary":"Need","project_scope":"Scope","goals_and_objectives":"Goals","recommended_services":"Services","proposed_timeline":"TBD","estimated_pricing":"TBD"}';
begin
  foreach u in array array[owner_id,reviewer,rep,outsider] loop
    insert into auth.users(id,email,email_confirmed_at,aud,role,raw_user_meta_data) values(u,'delivery-'||u||'@example.test',now(),'authenticated','authenticated','{"full_name":"Sales_Rep"}');
  end loop;
  perform pg_temp.login(owner_id);
  select organization_id into org from public.create_organization('Synthetic delivery');
  insert into public.memberships(org_id,user_id,role) values(org,reviewer,'manager'),(org,rep,'sales_rep');
  client:=public.create_client(org,'Synthetic Co','Synthetic Contact','contact@example.test','Services');

  for i in 1..3 loop
    -- 1: client email from intake. 2: no usable client email. 3: recipient and message frozen at approval.
    inst:=gen_random_uuid(); perform pg_temp.login(owner_id);
    select c.proposal_id,c.version_id into prop,ver from public.create_proposal(org,client,'Workflow review for Synthetic Co',intake,'{"kind":"tbd","currency":"USD","items":[]}') c;
    select l.fence,l.owner_epoch,l.revision into fence,epoch,rev from public.acquire_draft_lease(org,prop,ver,inst,tok,false) l;
    if i=3 then
      rev:=(public.save_proposal_delivery_preferences(org,prop,ver,inst,tok,fence,epoch,rev,'email','contact@example.test','Approved subject','Approved body',true)->>'revision')::bigint;
    end if;
    update public.proposal_versions set proposal_document=jsonb_build_object('schemaVersion','proposal-v1','sections',(
      select jsonb_agg(jsonb_build_object('key',e.s,'body','Synthetic '||e.s,'sourceRefs','[]'::jsonb) order by n)
      from unnest(array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps']) with ordinality e(s,n))) where id=ver;
    if i=2 then
      update public.clients c set contact_email='' where c.id=client;
      update public.proposal_versions v set intake=v.intake||'{"client_email":""}', client_snapshot=v.client_snapshot where v.id=ver;
      update public.clients c set contact_email='contact@example.test' where c.id=client;
    end if;
    select x.snapshot_hash into h from public.submit_proposal_for_review(org,prop,ver,rev,epoch,inst,tok,fence,reviewer,gen_random_uuid()) x;
    select frozen_snapshot,snapshot_hash into snapshot,frozen from public.proposal_versions where id=ver;
    assert snapshot#>>'{salesperson,displayName}'='Synthetic Salesperson', 'the intake salesperson name is frozen, not the profile name';
    perform pg_temp.login(reviewer);
    foreach s in array array['executive_summary','objectives','solution','scope','deliverables','timeline','investment','assumptions','terms','next_steps'] loop
      perform public.save_section_review(org,prop,ver,h,s,'accepted','');
    end loop;
    perform public.decide_proposal_review(org,prop,ver,h,'approved','','',gen_random_uuid());

    perform pg_temp.login(owner_id);
    op:=(public.create_proposal_pdf_export(org,prop,ver,gen_random_uuid())->>'operationId')::uuid;
    claim:=gen_random_uuid(); perform pg_temp.worker();
    select c.claim_id into claim from public.claim_generation_operation(op,claim) c;
    art:=public.reserve_proposal_pdf_artifact(op,claim,sha,1234);
    read_sql:=format('select public.get_proposal_delivery_preview(%L,%L,%L,%L)',org,prop,ver,art->>'artifactId');
    perform pg_temp.login(owner_id);
    assert public.get_proposal_pdf_export(org,prop,ver)#>>'{artifact,status}'='reserved' and pg_temp.denied(read_sql)='42501', 'a reserved artifact is reported but is not deliverable yet';
    perform pg_temp.worker();
    insert into storage.objects(bucket_id,name) values('proposal-artifacts',art->>'storagePath');
    assert public.finish_proposal_pdf_export(op,claim,'ready')='ready', 'the artifact becomes ready';

    foreach u in array array[outsider,rep] loop
      perform pg_temp.login(u);
      assert pg_temp.denied(read_sql)='42501' and pg_temp.denied(format('select public.authorize_proposal_pdf_download(%L,%L)',org,art->>'artifactId'))='42501', 'only authorised members can preview or download';
    end loop;
    perform pg_temp.login(owner_id);
    job:=public.authorize_proposal_pdf_download(org,(art->>'artifactId')::uuid);
    assert job->>'clientName'='Synthetic Co' and job->>'title'='Workflow review for Synthetic Co' and job->>'versionNo'='1', 'the download carries the approved naming details';
    assert public.record_proposal_pdf_download(org,(art->>'artifactId')::uuid,sha,1234), 'an authorised download is recorded';
    assert art->>'storagePath' like '%/pdfkit-0.21.0+template-2.pdf', 'new exports use the second PDF design';
    update public.proposal_pdf_export_details set renderer_version='pdfkit-0.21.0+template-1' where operation_id=op;
    job:=public.create_proposal_pdf_export(org,prop,ver,gen_random_uuid());
    assert job->>'reused'='true' and job->>'operationId'=op::text and job->>'artifactId'=art->>'artifactId', 'a version with a finished PDF in the earlier design keeps that file';
    execute read_sql into pv;
    create_sql:=format('select public.create_proposal_email_delivery_intent(%L,%L,%L,%L,%%L,%L,1234,%%L,''smtp'')',org,prop,ver,art->>'artifactId',sha);

    if i=2 then
      assert pv->>'emailAvailable'='false' and pv->'recipientEmail'='null', 'no recipient is invented';
      perform pg_temp.worker();
      assert pg_temp.denied(format(create_sql,owner_id,gen_random_uuid()))='55000', 'sending needs a client email address';
      continue;
    end if;
    assert pv->>'emailAvailable'='true' and pv->>'recipientEmail'='contact@example.test', 'the saved client email is the recipient';
    if i=3 then assert pv->>'subject'='Approved subject' and pv->>'body'='Approved body', 'a message frozen at approval wins';
    else assert pv->>'subject'='Proposal for Synthetic Co' and pv->>'body' like 'Hi Synthetic Contact,%' and pv->>'body' like E'%Best regards,\n\nSynthetic Salesperson\nSynthetic delivery', 'the standard message is complete: '||(pv->>'body'); end if;

    assert pg_temp.denied(format(create_sql,owner_id,gen_random_uuid()))='42501', 'a browser session cannot create an intent directly';
    perform pg_temp.worker(); k:=gen_random_uuid();
    assert pg_temp.denied(format(create_sql,outsider,gen_random_uuid()))='42501' and pg_temp.denied(format(create_sql,rep,gen_random_uuid()))='42501', 'the sender must be authorised';
    execute format(create_sql,owner_id,k) into sent;
    assert sent->>'status'='queued' and sent->>'idempotent'='false', 'the email is queued';
    execute format(create_sql,owner_id,k) into job;
    assert job->>'operationId'=sent->>'operationId' and job->>'idempotent'='true', 'repeating a request returns the same send';
    assert pg_temp.denied(format(create_sql,owner_id,gen_random_uuid()))='23505', 'a second send of the same version is refused';
    claim:=gen_random_uuid(); job:=public.claim_proposal_email_delivery((sent->>'operationId')::uuid,claim);
    assert job->>'state'='claimed' and job->>'recipient'='contact@example.test' and job->>'clientName'='Synthetic Co' and job->>'title'='Workflow review for Synthetic Co' and job->>'versionNo'='1', 'the worker gets the recipient and naming details: '||job::text;
    assert public.claim_proposal_email_delivery((sent->>'operationId')::uuid,gen_random_uuid())->>'state'='sending', 'a second worker cannot claim the same send';
    assert public.mark_proposal_email_provider_started((sent->>'operationId')::uuid,claim), 'the provider call is recorded first';
    assert public.finish_proposal_email_delivery((sent->>'operationId')::uuid,claim,'accepted','provider-synthetic000'||i,null,false)='accepted', 'acceptance is recorded';
    perform pg_temp.login(owner_id);
    assert (select status from public.proposals where id=prop)='released' and public.list_proposal_delivery_history(org,prop,50)#>>'{0,status}'='accepted', 'the send is in the delivery history';
    assert (select metadata->>'recipient_source' from public.audit_events where proposal_id=prop and action='proposal.email_delivery_queued')=case i when 3 then 'approved_snapshot' else 'client_contact' end, 'the audit record names the recipient source';
    assert (select frozen_snapshot=snapshot and snapshot_hash=frozen from public.proposal_versions where id=ver), 'the approved version is unchanged';
    if i=1 then
      select * into saved from public.proposal_versions where id=ver;
      saved.client_snapshot:=saved.client_snapshot-'contactEmail';
      assert private.proposal_delivery_message(saved)->>'recipient'='contact@example.test', 'a version whose client details lack the email uses its own intake email';
      perform public.start_proposal_revision(org,prop,ver,h,gen_random_uuid());
      assert (select client_snapshot->>'contactEmail' from public.proposal_versions where proposal_id=prop and version_no=2)='contact@example.test', 'a revision keeps the client email';
    end if;
  end loop;
end $test$;
select 'proposal delivery: passed';
`;
const output = execFileSync("docker", ["exec", "-i", container, "psql", "-v", "ON_ERROR_STOP=1", "-At", "-U", "postgres", "-d", "postgres"], { input: `begin;\n${migration}\n${sql}\nrollback;\n`, encoding: "utf8" });
assert.match(output, /proposal delivery: passed/);
console.log("Proposal delivery integration passed (rolled back; no provider or email calls).");
