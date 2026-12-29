import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const url = process.env.LOCAL_SUPABASE_URL;
const anon = process.env.LOCAL_SUPABASE_ANON_KEY;
const mailpit = process.env.LOCAL_MAILPIT_URL;
assert.ok(url && anon && mailpit, "Local Supabase test environment is required");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function verifyFromLocalInbox(email, password) {
  let msg;
  for (let n = 0; n < 20 && !msg; n++) {
    const response = await fetch(`${mailpit}/api/v1/messages`);
    const data = await response.json();
    msg = data.messages?.find((item) => item.To?.some((recipient) => recipient.Address?.toLowerCase() === email.toLowerCase()));
    if (!msg) await wait(250);
  }
  assert.ok(msg, "Confirmation email was captured by local SMTP");
  const detail = await (await fetch(`${mailpit}/api/v1/message/${msg.ID}`)).json();
  const raw = `${detail.HTML ?? ""} ${detail.Text ?? ""}`;
  const href = raw.match(/href="([^"]+)"/i)?.[1]?.replaceAll("&amp;", "&");
  assert.ok(href, "Confirmation link is present in local captured email");
  const confirmation = await fetch(href, { redirect: "manual" });
  assert.ok(confirmation.status >= 300 && confirmation.status < 400, "local confirmation link returns a redirect after verification");
  const client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  assert.ifError(error);
  assert.equal(data.session?.user?.id, data.user?.id, "confirmed synthetic user has an authenticated session");
  const claims = JSON.parse(Buffer.from(data.session.access_token.split(".")[1], "base64url").toString("utf8"));
  assert.equal(claims.role, "authenticated", "synthetic account uses the authenticated database role");
  return { client, user: data.user };
}
async function createVerified(label) {
  const email = `phase1-${label}-${randomBytes(5).toString("hex")}@example.test`;
  const client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const password = `A-secure-${randomBytes(12).toString("hex")}-9Z`;
  const { error } = await client.auth.signUp({ email, password, options: { data: { full_name: `Test ${label}` } } });
  assert.ifError(error);
  const verified = await verifyFromLocalInbox(email, password);
  return { ...verified, email };
}

const owner = await createVerified("owner");
const invitee = await createVerified("invitee");
const outsider = await createVerified("outsider");
const created = await owner.client.rpc("create_organization", { p_display_name: "Phase One Alpha" });
assert.ifError(created.error);
const org = created.data[0];
const otherCreated = await outsider.client.rpc("create_organization", { p_display_name: "Phase One Beta" });
assert.ifError(otherCreated.error);
const otherOrg = otherCreated.data[0];

const visibleToInviteeBefore = await invitee.client.from("organizations").select("id").eq("id", org.organization_id);
assert.ifError(visibleToInviteeBefore.error);
assert.equal(visibleToInviteeBefore.data.length, 0, "unrelated tenant is hidden by RLS");
const visibleToOutsider = await outsider.client.from("organizations").select("id");
assert.ifError(visibleToOutsider.error);
assert.deepEqual(visibleToOutsider.data.map((row) => row.id), [otherOrg.organization_id], "RLS exposes only the outsider's tenant");
const directInsert = await outsider.client.from("organizations").insert({ display_name: "Bypass", slug: `bypass-${randomBytes(4).toString("hex")}`, created_by: outsider.user.id });
assert.ok(directInsert.error, "direct tenant write is denied");
const outsiderTeam = await outsider.client.rpc("list_team_members", { p_org_id: org.organization_id });
assert.ok(outsiderTeam.error, "cross-tenant team RPC is denied");

const rawToken = randomBytes(32).toString("base64url");
const tokenHash = createHash("sha256").update(rawToken).digest("hex");
const inviteCreated = await owner.client.rpc("create_invitation", { p_org_id: org.organization_id, p_email: invitee.email, p_role: "sales_rep", p_token_hash: tokenHash });
assert.ifError(inviteCreated.error);
const mismatch = await outsider.client.rpc("accept_invitation", { p_token: rawToken });
assert.ok(mismatch.error, "invitation is bound to the exact verified email");
const accepted = await invitee.client.rpc("accept_invitation", { p_token: rawToken });
assert.ifError(accepted.error);
assert.equal(accepted.data[0].organization_id, org.organization_id);
const replay = await invitee.client.rpc("accept_invitation", { p_token: rawToken });
assert.ok(replay.error, "invitation is single-use");
const nonManagerInvite = await invitee.client.rpc("create_invitation", { p_org_id: org.organization_id, p_email: `unauthorized-${randomBytes(4).toString("hex")}@example.test`, p_role: "sales_rep", p_token_hash: createHash("sha256").update(randomBytes(32)).digest("hex") });
assert.ok(nonManagerInvite.error, "salesperson cannot issue invitations");
const revocableToken = randomBytes(32).toString("base64url");
const revocableHash = createHash("sha256").update(revocableToken).digest("hex");
const revocable = await owner.client.rpc("create_invitation", { p_org_id: org.organization_id, p_email: outsider.email, p_role: "manager", p_token_hash: revocableHash });
assert.ifError(revocable.error);
const revoked = await owner.client.rpc("revoke_invitation", { p_org_id: org.organization_id, p_invitation_id: revocable.data[0].invitation_id });
assert.ifError(revoked.error);
const revokedAccept = await outsider.client.rpc("accept_invitation", { p_token: revocableToken });
assert.ok(revokedAccept.error, "revoked invitation cannot be accepted");

const ownerList = await owner.client.rpc("list_team_members", { p_org_id: org.organization_id });
assert.ifError(ownerList.error);
const noOpChange = await owner.client.rpc("update_member_access", { p_org_id: org.organization_id, p_user_id: invitee.user.id, p_new_role: null, p_new_status: null });
assert.ok(noOpChange.error, "empty membership changes are rejected instead of adding audit noise");
const selfDeactivate = await owner.client.rpc("update_member_access", { p_org_id: org.organization_id, p_user_id: owner.user.id, p_new_role: null, p_new_status: "deactivated" });
assert.ok(selfDeactivate.error, "last active owner cannot be deactivated");
const ownerElevation = await owner.client.rpc("update_member_access", { p_org_id: org.organization_id, p_user_id: invitee.user.id, p_new_role: "owner", p_new_status: null });
assert.ok(ownerElevation.error, "ownership assignment requires explicit transfer operation");
const deactivated = await owner.client.rpc("update_member_access", { p_org_id: org.organization_id, p_user_id: invitee.user.id, p_new_role: null, p_new_status: "deactivated" });
assert.ifError(deactivated.error);
const revokedVisibility = await invitee.client.from("organizations").select("id").eq("id", org.organization_id);
assert.ifError(revokedVisibility.error);
assert.equal(revokedVisibility.data.length, 0, "revoked membership immediately loses tenant visibility");
const restored = await owner.client.rpc("update_member_access", { p_org_id: org.organization_id, p_user_id: invitee.user.id, p_new_role: null, p_new_status: "active" });
assert.ifError(restored.error);

console.log("Passed: local verified signup, email capture, separate organizations, RLS isolation, direct-write denial, role guards, invitation email binding, single use, revocation, and last-owner protection.");
