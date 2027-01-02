// Kept advisory warnings persist, stay lease-protected and never bypass submission checks.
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
do $test$
declare
  owner_id uuid:=gen_random_uuid(); other_id uuid:=gen_random_uuid(); org uuid; client uuid; prop uuid; ver uuid; inst uuid:=gen_random_uuid(); tok text:=repeat('a',64);
  fence bigint; epoch bigint; rev bigint; rev2 bigint; ctx jsonb; acks jsonb; denied integer:=0; attempt record;
  intake jsonb:='{"company_name":"Synthetic Co","client_name":"Synthetic Contact","client_email":"contact@example.test","date_of_call":"2027-01-02","salesperson_name":"Synthetic Owner","client_needs_summary":"Need","project_scope":"Scope","goals_and_objectives":"Goals","recommended_services":"Services","proposed_timeline":"TBD","estimated_pricing":"TBD"}';
begin
  insert into auth.users(id,email,email_confirmed_at,aud,role,raw_user_meta_data) values
    (owner_id,'ack-owner-'||owner_id||'@example.test',now(),'authenticated','authenticated','{"full_name":"Synthetic Owner"}'),
    (other_id,'ack-other-'||other_id||'@example.test',now(),'authenticated','authenticated','{"full_name":"Synthetic Other"}');
  perform pg_temp.login(owner_id);
  select organization_id into org from public.create_organization('Synthetic acknowledgements');
  insert into public.memberships(org_id,user_id,role) values(org,other_id,'manager');
  client:=public.create_client(org,'Synthetic Co','Synthetic Contact','contact@example.test','Services');
  select c.proposal_id,c.version_id into prop,ver from public.create_proposal(org,client,'Acknowledgements',intake,'{"kind":"tbd","currency":"USD","items":[]}') c;
  select l.fence,l.owner_epoch,l.revision into fence,epoch,rev from public.acquire_draft_lease(org,prop,ver,inst,tok,false) l;
  ctx:=private.generation_context(org,prop,ver);

  perform public.acknowledge_proposal_warning(org,prop,ver,inst,tok,fence,epoch,'gap-section:scope','0123456789abcd');
  perform public.acknowledge_proposal_warning(org,prop,ver,inst,tok,fence,epoch,'payment','11111111111111');
  acks:=public.acknowledge_proposal_warning(org,prop,ver,inst,tok,fence,epoch,'payment','22222222222222');
  assert acks='{"gap-section:scope":"0123456789abcd","payment":"22222222222222"}', 'kept warnings are stored and updated';
  assert (select attention_acknowledgements from public.proposal_versions where id=ver)=acks, 'kept warnings persist';
  select revision into rev2 from public.proposal_versions where id=ver;
  assert rev2=rev and private.generation_context(org,prop,ver)=ctx, 'keeping a warning does not change the draft or make a generation stale';

  for attempt in select * from (values (tok,fence,'Bad id!','0123456789abcd'),(tok,fence,'payment','not-a-hash'),(repeat('b',64),fence,'payment','0123456789abcd'),(tok,fence+1,'payment','0123456789abcd')) v(t,f,w,h) loop
    begin perform public.acknowledge_proposal_warning(org,prop,ver,inst,attempt.t,attempt.f,epoch,attempt.w,attempt.h); exception when others then denied:=denied+1; end;
  end loop;
  assert denied=4, 'invalid input and invalid leases are refused';
  perform pg_temp.login(other_id);
  begin perform public.acknowledge_proposal_warning(org,prop,ver,inst,tok,fence,epoch,'payment','0123456789abcd'); exception when others then denied:=denied+1; end;
  assert denied=5, 'another member cannot keep a warning';
  assert not has_function_privilege('anon','public.acknowledge_proposal_warning(uuid,uuid,uuid,uuid,text,bigint,bigint,text,text)','execute')
    and not has_column_privilege('authenticated','public.proposal_versions','attention_acknowledgements','update'), 'there is no direct write path';
  perform pg_temp.login(owner_id);

  -- Keeping warnings does not satisfy a real requirement.
  assert private.proposal_submission_blockers(org,prop,ver) @> '[{"code":"sections_incomplete"}]', 'missing sections still block';
  update public.proposal_versions set document_gaps='[{"field":"approved_terms","severity":"blocking","message":"Advisory"},{"field":"section:scope","severity":"blocking","message":"Scope is missing"}]' where id=ver;
  assert private.proposal_submission_blockers(org,prop,ver) @> '[{"code":"blocking_gap","field":"section:scope"}]', 'a genuine missing section still blocks';
  assert not private.proposal_submission_blockers(org,prop,ver) @> '[{"field":"approved_terms"}]', 'an advisory gap without an editable field does not block';
end $test$;
select 'attention acknowledgements: passed';
rollback;
`;
const output = execFileSync("docker", ["exec", "-i", container, "psql", "-v", "ON_ERROR_STOP=1", "-At", "-U", "postgres", "-d", "postgres"], { input: sql, encoding: "utf8" });
assert.match(output, /attention acknowledgements: passed/);
console.log("Attention acknowledgements integration passed (rolled back; no provider or email calls).");
