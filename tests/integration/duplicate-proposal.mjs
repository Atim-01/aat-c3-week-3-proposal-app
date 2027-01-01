import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const url = process.env.LOCAL_SUPABASE_URL;
const anon = process.env.LOCAL_SUPABASE_ANON_KEY;
const mailpit = process.env.LOCAL_MAILPIT_URL;
assert.equal(url, "http://127.0.0.1:55431", "duplicate intake tests require the isolated local API");
assert.ok(anon && mailpit, "local anon key and Mailpit URL required");

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function createVerified(label) {
  const email = `dup-${label}-${randomBytes(4).toString("hex")}@example.test`;
  const password = `A-secure-${randomBytes(10).toString("hex")}-9Z`;
  const client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await client.auth.signUp({ email, password, options: { data: { full_name: `Synthetic ${label}` } } });
  assert.ifError(error);
  let msg;
  for (let i = 0; i < 40 && !msg; i++) {
    const inbox = await (await fetch(`${mailpit}/api/v1/messages`)).json();
    msg = inbox.messages?.find((item) => item.To?.some((recipient) => recipient.Address?.toLowerCase() === email));
    if (!msg) await wait(250);
  }
  assert.ok(msg, "confirmation mail captured");
  const detail = await (await fetch(`${mailpit}/api/v1/message/${msg.ID}`)).json();
  const href = `${detail.HTML ?? ""} ${detail.Text ?? ""}`.match(/href="([^"]+)"/i)?.[1]?.replaceAll("&amp;", "&");
  assert.ok(href);
  const confirmation = await fetch(href, { redirect: "manual" });
  assert.ok(confirmation.status >= 300 && confirmation.status < 400);
  const signed = await client.auth.signInWithPassword({ email, password });
  assert.ifError(signed.error);
  return { client, email };
}

const owner = await createVerified("owner");
const outsider = await createVerified("outsider");
const created = await owner.client.rpc("create_organization", { p_display_name: `Duplicate ${randomBytes(3).toString("hex")}` });
assert.ifError(created.error);
const orgId = created.data[0].organization_id;
const other = await outsider.client.rpc("create_organization", { p_display_name: `Other ${randomBytes(3).toString("hex")}` });
assert.ifError(other.error);

const intake = {
  client_name: "Synthetic Contact",
  client_email: "contact@example.test",
  company_name: "Synthetic Duplicate Co",
  date_of_call: "2026-12-20",
  salesperson_name: "Synthetic Owner",
  client_needs_summary: "Reuse this intake",
  project_scope: "Bounded workflow work",
  goals_and_objectives: "Reduce manual processing",
  recommended_services: "Assessment",
  proposed_timeline: "4 weeks",
  estimated_pricing: "USD 1200",
};
const commercial = { kind: "fixed", currency: "USD", items: [{ description: "Assessment", quantity: 1, unit_price_minor: "120000" }], discount_minor: "0", tax_bps: 0, subtotal_minor: "120000", tax_minor: "0", total_minor: "120000" };

const { data: clientId, error: clientError } = await owner.client.rpc("create_client", { p_org_id: orgId, p_company_name: "Synthetic Duplicate Co", p_contact_name: "Synthetic Contact", p_contact_email: "contact@example.test", p_industry: "Synthetic" });
assert.ifError(clientError);
const createdProposal = await owner.client.rpc("create_proposal", { p_org_id: orgId, p_client_id: clientId, p_title: "Original intake source", p_intake: intake, p_commercial: commercial });
assert.ifError(createdProposal.error);
const sourceId = createdProposal.data[0].proposal_id;
const sourceVersionId = createdProposal.data[0].version_id;

const duplicated = await owner.client.rpc("duplicate_proposal_intake", { p_org_id: orgId, p_source_proposal_id: sourceId, p_title: "Original intake source (copy)" });
assert.ifError(duplicated.error);
assert.equal(duplicated.data.length, 1);
assert.notEqual(duplicated.data[0].proposal_id, sourceId);

const { data: copy } = await owner.client.from("proposals").select("id,title,status,owner_id,client_id,current_version_id").eq("id", duplicated.data[0].proposal_id).maybeSingle();
assert.equal(copy.title, "Original intake source (copy)");
assert.equal(copy.status, "draft");
assert.equal(copy.client_id, clientId);
const { data: copyVersion } = await owner.client.from("proposal_versions").select("intake,commercial,proposal_document,version_no,revision").eq("id", copy.current_version_id).maybeSingle();
assert.deepEqual(copyVersion.intake, intake);
assert.equal(copyVersion.commercial.kind, "fixed");
assert.equal(copyVersion.commercial.total_minor, "120000");
assert.equal(copyVersion.version_no, 1);
assert.equal(copyVersion.revision, 0);
assert.deepEqual(copyVersion.proposal_document.sections, []);

const { data: sourceVersion } = await owner.client.from("proposal_versions").select("intake,proposal_document").eq("id", sourceVersionId).maybeSingle();
assert.deepEqual(sourceVersion.intake, intake);

const foreign = await outsider.client.rpc("duplicate_proposal_intake", { p_org_id: orgId, p_source_proposal_id: sourceId, p_title: "Stolen copy" });
assert.ok(foreign.error, "cross-tenant duplicate is denied");
const hidden = await outsider.client.from("proposals").select("id").eq("id", duplicated.data[0].proposal_id);
assert.equal(hidden.data.length, 0);

console.log("duplicate intake integration checks passed");
