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
  const email = `notify-${label}-${randomBytes(5).toString("hex")}@example.test`;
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
  return { client, email, user: signed.data.user };
}

async function invite(owner, orgId, user, role) {
  const token = randomBytes(32).toString("base64url");
  assert.ifError((await owner.client.rpc("create_invitation", { p_org_id: orgId, p_email: user.email, p_role: role, p_token_hash: hash(token) })).error);
  assert.ifError((await user.client.rpc("accept_invitation", { p_token: token })).error);
}

const owner = await createVerified("owner");
const manager = await createVerified("manager");
const rep = await createVerified("rep");
const outsider = await createVerified("outsider");
const created = await owner.client.rpc("create_organization", { p_display_name: `Notify ${randomBytes(3).toString("hex")}` });
assert.ifError(created.error);
const orgId = created.data[0].organization_id;
await invite(owner, orgId, manager, "manager");
await invite(owner, orgId, rep, "sales_rep");
const otherOrg = await outsider.client.rpc("create_organization", { p_display_name: `Other ${randomBytes(3).toString("hex")}` });
assert.ifError(otherOrg.error);

const assigned = await owner.client.rpc("create_client", {
  p_org_id: orgId, p_company_name: "Notify Assigned Co", p_contact_name: "Test Contact", p_contact_email: "contact@example.test", p_industry: "Synthetic", p_assigned_to: rep.user.id,
});
assert.ifError(assigned.error);

const first = await owner.client.rpc("prepare_workflow_notification", { p_org_id: orgId, p_event_kind: "client.assigned", p_resource_id: assigned.data });
assert.ifError(first.error);
assert.equal(first.data[0].should_send, true, "newly assigned sales rep is eligible for notification");
assert.equal(first.data[0].recipient_email, rep.email);
assert.equal(first.data[0].client_name, "Notify Assigned Co");
assert.ok(first.data[0].actor_name);

const duplicate = await owner.client.rpc("prepare_workflow_notification", { p_org_id: orgId, p_event_kind: "client.assigned", p_resource_id: assigned.data });
assert.ifError(duplicate.error);
assert.equal(duplicate.data[0].should_send, false, "duplicate assignment notification is skipped");
assert.equal(duplicate.data[0].skip_reason, "duplicate");

assert.ok((await rep.client.rpc("prepare_workflow_notification", { p_org_id: orgId, p_event_kind: "client.assigned", p_resource_id: assigned.data })).error, "sales reps cannot prepare assignment notifications");
assert.ok((await outsider.client.rpc("prepare_workflow_notification", { p_org_id: orgId, p_event_kind: "client.assigned", p_resource_id: assigned.data })).error, "foreign tenants cannot prepare workspace notifications");
assert.ok((await owner.client.from("workflow_notification_intents").select("id").eq("org_id", orgId)).error, "direct notification table reads are denied");

assert.ifError((await owner.client.rpc("record_workflow_notification_status", {
  p_org_id: orgId, p_intent_id: first.data[0].intent_id, p_status: "failed", p_error_code: "email_disabled", p_provider_message_id: null,
})).error);
const audit = await owner.client.from("audit_events").select("action,metadata").eq("org_id", orgId).eq("resource_id", first.data[0].intent_id).eq("action", "WORKFLOW_EMAIL_FAILED");
assert.ifError(audit.error);
assert.equal(audit.data.length, 1, "notification failure is audited");
assert.equal(audit.data[0].metadata.event_kind, "client.assigned");
assert.equal("recipient_email" in (audit.data[0].metadata ?? {}), false);

assert.ifError((await manager.client.rpc("update_client", {
  p_org_id: orgId, p_client_id: assigned.data, p_company_name: "Notify Assigned Co", p_contact_name: "Test Contact", p_contact_email: "contact@example.test", p_industry: "Synthetic", p_assigned_to: rep.user.id, p_set_assignment: true,
})).error);
const unchanged = await manager.client.rpc("prepare_workflow_notification", { p_org_id: orgId, p_event_kind: "client.assigned", p_resource_id: assigned.data });
assert.ifError(unchanged.error);
assert.equal(unchanged.data[0].should_send, false, "saving the same assignee does not create a new notification");

console.log("workflow notification intent checks passed");
