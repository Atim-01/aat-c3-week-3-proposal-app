import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const url = process.env.LOCAL_SUPABASE_URL;
const anon = process.env.LOCAL_SUPABASE_ANON_KEY;
const mailpit = process.env.LOCAL_MAILPIT_URL;
assert.ok(url && anon && mailpit, "isolated local Supabase test environment required");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hash = (value) => createHash("sha256").update(value).digest("hex");

async function createVerified(label) {
  const email = `assign-${label}-${randomBytes(5).toString("hex")}@example.test`;
  const password = `A-secure-${randomBytes(12).toString("hex")}-9Z`;
  const client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await client.auth.signUp({ email, password, options: { data: { full_name: `Synthetic ${label}` } } });
  assert.ifError(error);
  let msg;
  for (let i = 0; i < 40 && !msg; i++) {
    const response = await fetch(`${mailpit}/api/v1/messages`);
    const inbox = await response.json();
    msg = inbox.messages?.find((item) => item.To?.some((recipient) => recipient.Address?.toLowerCase() === email));
    if (!msg) await wait(250);
  }
  assert.ok(msg, "confirmation mail was captured by local Mailpit");
  const detail = await (await fetch(`${mailpit}/api/v1/message/${msg.ID}`)).json();
  const raw = `${detail.HTML ?? ""} ${detail.Text ?? ""}`;
  const href = raw.match(/href="([^"]+)"/i)?.[1]?.replaceAll("&amp;", "&");
  assert.ok(href, "confirmation email has a link");
  const confirmation = await fetch(href, { redirect: "manual" });
  assert.ok(confirmation.status >= 300 && confirmation.status < 400);
  const signed = await client.auth.signInWithPassword({ email, password });
  assert.ifError(signed.error);
  assert.ok(signed.data.session);
  return { client, email, password, user: signed.data.user };
}

async function invite(owner, orgId, user, role) {
  const token = randomBytes(32).toString("base64url");
  assert.ifError((await owner.client.rpc("create_invitation", { p_org_id: orgId, p_email: user.email, p_role: role, p_token_hash: hash(token) })).error);
  assert.ifError((await user.client.rpc("accept_invitation", { p_token: token })).error);
}

async function createClientRecord(client, orgId, label, assignedTo) {
  const args = { p_org_id: orgId, p_company_name: `Synthetic ${label} Co`, p_contact_name: "Test Contact", p_contact_email: "contact@example.test", p_industry: "Synthetic" };
  if (assignedTo !== undefined) args.p_assigned_to = assignedTo;
  const { data, error } = await client.rpc("create_client", args);
  assert.ifError(error);
  assert.ok(data);
  return data;
}

const owner = await createVerified("owner");
const manager = await createVerified("manager");
const admin = await createVerified("admin");
const repA = await createVerified("repa");
const repB = await createVerified("repb");
const outsider = await createVerified("outsider");
const created = await owner.client.rpc("create_organization", { p_display_name: `Assignment ${randomBytes(3).toString("hex")}` });
assert.ifError(created.error);
const orgId = created.data[0].organization_id;
await invite(owner, orgId, manager, "manager");
await invite(owner, orgId, admin, "admin");
await invite(owner, orgId, repA, "sales_rep");
await invite(owner, orgId, repB, "sales_rep");
const otherOrgResult = await outsider.client.rpc("create_organization", { p_display_name: `Other ${randomBytes(3).toString("hex")}` });
assert.ifError(otherOrgResult.error);

const listedReps = await manager.client.rpc("list_assignable_sales_reps", { p_org_id: orgId });
assert.ifError(listedReps.error);
assert.equal(listedReps.data.length, 2, "managers can list active sales reps for assignment");
assert.ok((await repA.client.rpc("list_assignable_sales_reps", { p_org_id: orgId })).error, "sales reps cannot list assignable teammates");
assert.ok((await outsider.client.rpc("list_assignable_sales_reps", { p_org_id: orgId })).error, "foreign tenants cannot list workspace sales reps");

const unassigned = await createClientRecord(owner.client, orgId, "Legacy");
assert.equal((await owner.client.from("clients").select("assigned_to").eq("id", unassigned).single()).data.assigned_to, null, "existing-style clients remain unassigned");
assert.equal((await repA.client.from("clients").select("id").eq("id", unassigned)).data.length, 0, "sales reps cannot see unassigned clients they did not create");

const assigned = await createClientRecord(owner.client, orgId, "Assigned", repA.user.id);
assert.equal((await owner.client.from("clients").select("assigned_to").eq("id", assigned).single()).data.assigned_to, repA.user.id, "owner can assign a client on create");
assert.equal((await manager.client.from("clients").select("id").eq("id", assigned)).data.length, 1, "manager can read assigned teammate clients");
assert.equal((await admin.client.from("clients").select("id").eq("id", assigned)).data.length, 1, "admin can read assigned teammate clients");
assert.equal((await repA.client.from("clients").select("id,assigned_to").eq("id", assigned).single()).data.assigned_to, repA.user.id, "assigned sales rep can read the client");
assert.equal((await repB.client.from("clients").select("id").eq("id", assigned)).data.length, 0, "unassigned sales rep cannot read another rep's assigned client");
assert.equal((await outsider.client.from("clients").select("id").eq("id", assigned)).data.length, 0, "foreign tenant cannot read assigned client");

assert.ok((await repA.client.rpc("create_client", { p_org_id: orgId, p_company_name: "Rep Assign Attempt", p_contact_name: "X", p_contact_email: "", p_industry: "", p_assigned_to: repB.user.id })).error, "sales rep cannot assign a client");
assert.ok((await owner.client.rpc("create_client", { p_org_id: orgId, p_company_name: "Manager Assignee", p_contact_name: "X", p_contact_email: "", p_industry: "", p_assigned_to: manager.user.id })).error, "clients can only be assigned to an active sales rep");
assert.ok((await owner.client.rpc("create_client", { p_org_id: orgId, p_company_name: "Foreign Assignee", p_contact_name: "X", p_contact_email: "", p_industry: "", p_assigned_to: outsider.user.id })).error, "cross-tenant assignee is rejected");
assert.ok((await owner.client.from("clients").update({ assigned_to: repB.user.id }).eq("id", assigned)).error, "direct assignment writes are denied");

const assignedProposal = await repA.client.rpc("create_proposal", { p_org_id: orgId, p_client_id: assigned, p_title: "Assigned client draft", p_intake: { company_name: "Synthetic Assigned Co", client_name: "Test Contact", client_email: "", date_of_call: "", salesperson_name: "Synthetic Rep A", client_needs_summary: "", project_scope: "", goals_and_objectives: "", recommended_services: "", proposed_timeline: "", estimated_pricing: "" }, p_commercial: { kind: "tbd", currency: "USD", items: [] } });
assert.ifError(assignedProposal.error);
assert.ok((await repB.client.rpc("create_proposal", { p_org_id: orgId, p_client_id: assigned, p_title: "Unauthorized assigned reuse", p_intake: { company_name: "Synthetic Assigned Co", client_name: "Test Contact", client_email: "", date_of_call: "", salesperson_name: "", client_needs_summary: "", project_scope: "", goals_and_objectives: "", recommended_services: "", proposed_timeline: "", estimated_pricing: "" }, p_commercial: { kind: "tbd", currency: "USD", items: [] } })).error, "sales rep cannot create a proposal for a client assigned to someone else");

assert.ifError((await manager.client.rpc("update_client", { p_org_id: orgId, p_client_id: assigned, p_company_name: "Synthetic Assigned Co", p_contact_name: "Test Contact", p_contact_email: "contact@example.test", p_industry: "Synthetic", p_assigned_to: repB.user.id, p_set_assignment: true })).error);
assert.equal((await manager.client.from("clients").select("assigned_to").eq("id", assigned).single()).data.assigned_to, repB.user.id, "manager can reassign a client");
assert.equal((await admin.client.rpc("update_client", { p_org_id: orgId, p_client_id: assigned, p_company_name: "Synthetic Assigned Co", p_contact_name: "Test Contact", p_contact_email: "contact@example.test", p_industry: "Synthetic", p_assigned_to: repA.user.id, p_set_assignment: true }).then(async (result) => {
  assert.ifError(result.error);
  return (await admin.client.from("clients").select("assigned_to").eq("id", assigned).single()).data.assigned_to;
})), repA.user.id, "admin can reassign a client");
assert.ifError((await owner.client.rpc("update_client", { p_org_id: orgId, p_client_id: assigned, p_company_name: "Synthetic Assigned Co", p_contact_name: "Test Contact", p_contact_email: "contact@example.test", p_industry: "Synthetic", p_assigned_to: repB.user.id, p_set_assignment: true })).error);

assert.ok((await repA.client.rpc("update_client", { p_org_id: orgId, p_client_id: assigned, p_company_name: "Synthetic Assigned Co", p_contact_name: "Test Contact", p_contact_email: "contact@example.test", p_industry: "Synthetic", p_assigned_to: repA.user.id, p_set_assignment: true })).error, "sales rep cannot reassign a client");
assert.equal((await repA.client.from("clients").select("id").eq("id", assigned)).data.length, 1, "original assigned rep still sees the client after creating a proposal for it");
assert.equal((await repB.client.from("clients").select("id").eq("id", assigned)).data.length, 1, "reassigned sales rep can read the client");
const reassignedProposal = await repB.client.rpc("create_proposal", { p_org_id: orgId, p_client_id: assigned, p_title: "Reassigned client draft", p_intake: { company_name: "Synthetic Assigned Co", client_name: "Test Contact", client_email: "", date_of_call: "", salesperson_name: "Synthetic Rep B", client_needs_summary: "", project_scope: "", goals_and_objectives: "", recommended_services: "", proposed_timeline: "", estimated_pricing: "" }, p_commercial: { kind: "tbd", currency: "USD", items: [] } });
assert.ifError(reassignedProposal.error);

const createdByRep = await createClientRecord(repA.client, orgId, "Rep owned");
assert.equal((await repA.client.from("clients").select("id").eq("id", createdByRep)).data.length, 1, "sales rep still sees a client they created");
assert.equal((await repB.client.from("clients").select("id").eq("id", createdByRep)).data.length, 0, "other sales reps still cannot see a teammate-created unassigned client");
assert.ifError((await manager.client.rpc("update_client", { p_org_id: orgId, p_client_id: createdByRep, p_company_name: "Synthetic Rep owned Co", p_contact_name: "Test Contact", p_contact_email: "contact@example.test", p_industry: "Synthetic", p_assigned_to: repB.user.id, p_set_assignment: true })).error);
assert.equal((await repB.client.from("clients").select("id").eq("id", createdByRep)).data.length, 1, "sales rep can see a teammate-created client after assignment");
assert.equal((await owner.client.from("proposals").select("id").eq("org_id", orgId).eq("client_id", assigned)).data.length >= 2, true, "proposal history remains after reassignment");

assert.ifError((await owner.client.rpc("update_member_access", { p_org_id: orgId, p_user_id: repB.user.id, p_new_role: null, p_new_status: "deactivated" })).error);
assert.ok((await manager.client.rpc("update_client", { p_org_id: orgId, p_client_id: createdByRep, p_company_name: "Synthetic Rep owned Co", p_contact_name: "Test Contact", p_contact_email: "contact@example.test", p_industry: "Synthetic", p_assigned_to: repB.user.id, p_set_assignment: true })).error, "inactive sales reps cannot receive a new assignment");
assert.equal((await repB.client.from("clients").select("id").eq("org_id", orgId)).data.length, 0, "deactivated sales rep loses client visibility");

const assignmentAudit = await owner.client.from("audit_events").select("action").eq("org_id", orgId).eq("resource_id", assigned).eq("action", "CLIENT_ASSIGNED");
assert.ifError(assignmentAudit.error);
assert.ok(assignmentAudit.data.length >= 1, "assignment is audited");

console.log("client assignment workflow passed");
