import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import dns from "node:dns";
import { createClient } from "@supabase/supabase-js";

dns.setDefaultResultOrder("ipv4first");

const url = process.env.HOSTED_SUPABASE_URL;
const key = process.env.HOSTED_SUPABASE_PUBLISHABLE_KEY;
const inbox = process.env.PHASE1_CONTROLLED_INBOX;
assert.ok(url && key && inbox, "Hosted Phase 1 test environment is required");
assert.equal(new URL(url).host, "aqzcckdcstatiqhqqdmp.supabase.co", "Hosted test target ref mismatch");
assert.match(inbox, /^[^\s@]+@[^\s@]+\.[^\s@]+$/);

const run = `${new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 12)}-${randomBytes(3).toString("hex")}`;
const roles = ["owner", "admin", "manager", "salesperson", "outsider"];
const local = new Map();
function makePassword() { return `${randomBytes(20).toString("base64url")}Aa9!`; }
function makeClient() { return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }); }
function check(label, result) {
  if (result.error) throw new Error(`${label} failed (${result.error.code ?? result.error.status ?? "request error"}).`);
  return result.data;
}
function denied(label, result) { assert.ok(result.error, `${label} must be denied`); }
function emailFor(role) {
  const [name, domain] = inbox.split("@");
  return `${name}+phase1-${run}-${role}@${domain}`.toLowerCase();
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

for (const role of roles) {
  const email = emailFor(role);
  const password = makePassword();
  const client = makeClient();
  const signup = await client.auth.signUp({ email, password, options: { data: { full_name: `Phase 1 ${role} ${run}` } } });
  check(`Signup ${role}`, signup);
  assert.ok(signup.data.user, `Supabase created the ${role} synthetic account`);
  assert.equal(signup.data.session, null, `unverified ${role} has no session`);
  local.set(role, { email, password, client });
}

console.log(`Confirmation messages requested for run ${run}:`);
for (const role of roles) console.log(`- ${role}: ${local.get(role).email}`);
console.log("Open each confirmation email in the controlled inbox and click Confirm. No passwords, links, or tokens will be printed.");

const deadline = Date.now() + 15 * 60 * 1000;
const pending = new Set(roles);
while (pending.size && Date.now() < deadline) {
  for (const role of [...pending]) {
    const account = local.get(role);
    const response = await account.client.auth.signInWithPassword({ email: account.email, password: account.password });
    if (!response.error && response.data.session?.user?.id) {
      account.userId = response.data.user.id;
      pending.delete(role);
      console.log(`Verified sign-in observed for ${role}.`);
    } else if (!response.error || !["email_not_confirmed", "validation_failed"].includes(response.error.code)) {
      throw new Error(`Sign-in check for ${role} failed (${response.error?.code ?? "session missing"}).`);
    }
  }
  if (pending.size) await wait(5000);
}
assert.equal(pending.size, 0, `confirmation still pending for: ${[...pending].join(", ")}`);

const owner = local.get("owner");
const admin = local.get("admin");
const manager = local.get("manager");
const salesperson = local.get("salesperson");
const outsider = local.get("outsider");
const orgA = check("Owner creates Org A", await owner.client.rpc("create_organization", { p_display_name: `Hosted Phase 1 A ${run}` }))[0];
const orgB = check("Outsider creates Org B", await outsider.client.rpc("create_organization", { p_display_name: `Hosted Phase 1 B ${run}` }))[0];

for (const [account, expectedId, label] of [[owner, orgA.organization_id, "owner"], [outsider, orgB.organization_id, "outsider"]]) {
  const visible = check(`${label} organization read`, await account.client.from("organizations").select("id"));
  assert.deepEqual(visible.map((row) => row.id), [expectedId], `${label} sees only its own organization`);
}
const foreignOrgRead = check("Cross-tenant RLS read", await owner.client.from("organizations").select("id").eq("id", orgB.organization_id));
assert.equal(foreignOrgRead.length, 0, "cross-tenant organization is hidden");
denied("Direct organization insert", await owner.client.from("organizations").insert({ display_name: "Forbidden", slug: `forbidden-${run}`, created_by: owner.userId }));
denied("Direct organization update", await owner.client.from("organizations").update({ display_name: "Forbidden" }).eq("id", orgA.organization_id));
denied("Cross-tenant team RPC", await outsider.client.rpc("list_team_members", { p_org_id: orgA.organization_id }));

async function invite(email, role) {
  const rawToken = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(rawToken).digest("hex");
  const result = check(`Create ${role} invitation`, await owner.client.rpc("create_invitation", { p_org_id: orgA.organization_id, p_email: email, p_role: role, p_token_hash: hash }));
  return { token: rawToken, invitationId: result[0].invitation_id };
}
for (const [account, role] of [[admin, "admin"], [manager, "manager"], [salesperson, "sales_rep"]]) {
  const invitation = await invite(account.email, role);
  const accepted = check(`Accept ${role} invitation`, await account.client.rpc("accept_invitation", { p_token: invitation.token }));
  assert.equal(accepted[0].organization_id, orgA.organization_id);
  denied(`Replay ${role} invitation`, await account.client.rpc("accept_invitation", { p_token: invitation.token }));
}

check("Admin team list", await admin.client.rpc("list_team_members", { p_org_id: orgA.organization_id }));
denied("Manager team administration", await manager.client.rpc("list_team_members", { p_org_id: orgA.organization_id }));
denied("Salesperson invitation creation", await salesperson.client.rpc("create_invitation", { p_org_id: orgA.organization_id, p_email: emailFor("unauthorized"), p_role: "sales_rep", p_token_hash: createHash("sha256").update(randomBytes(32)).digest("hex") }));
denied("Admin owner-role assignment", await admin.client.rpc("update_member_access", { p_org_id: orgA.organization_id, p_user_id: salesperson.userId, p_new_role: "owner", p_new_status: null }));
denied("Admin ownership transfer", await admin.client.rpc("transfer_ownership", { p_org_id: orgA.organization_id, p_new_owner_id: admin.userId }));
denied("Last-owner deactivation", await owner.client.rpc("update_member_access", { p_org_id: orgA.organization_id, p_user_id: owner.userId, p_new_role: null, p_new_status: "deactivated" }));
denied("No-op membership update", await owner.client.rpc("update_member_access", { p_org_id: orgA.organization_id, p_user_id: salesperson.userId, p_new_role: null, p_new_status: null }));

const mismatch = await invite(emailFor("not-created"), "manager");
denied("Wrong verified email invitation acceptance", await outsider.client.rpc("accept_invitation", { p_token: mismatch.token }));
const revoked = await invite(emailFor("revoked"), "manager");
check("Revoke invitation", await owner.client.rpc("revoke_invitation", { p_org_id: orgA.organization_id, p_invitation_id: revoked.invitationId }));
denied("Revoked invitation acceptance", await outsider.client.rpc("accept_invitation", { p_token: revoked.token }));

check("Deactivate salesperson", await owner.client.rpc("update_member_access", { p_org_id: orgA.organization_id, p_user_id: salesperson.userId, p_new_role: null, p_new_status: "deactivated" }));
const revokedRead = check("Deactivated-member RLS check", await salesperson.client.from("organizations").select("id").eq("id", orgA.organization_id));
assert.equal(revokedRead.length, 0, "deactivated member immediately loses tenant visibility");
check("Reactivate salesperson", await owner.client.rpc("update_member_access", { p_org_id: orgA.organization_id, p_user_id: salesperson.userId, p_new_role: null, p_new_status: "active" }));

console.log(`Passed hosted identity/tenant checks for synthetic run ${run}. Organizations and synthetic accounts remain for review.`);
console.log(`OWNER_EMAIL=${owner.email}`);
