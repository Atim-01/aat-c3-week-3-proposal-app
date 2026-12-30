import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const url = process.env.LOCAL_SUPABASE_URL;
const anon = process.env.LOCAL_SUPABASE_ANON_KEY;
const mailpit = process.env.LOCAL_MAILPIT_URL;
assert.ok(url && anon && mailpit, "isolated local Supabase test environment required");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const hash = (value) => createHash("sha256").update(value).digest("hex");
async function createVerified(label) {
  const email = `phase2-${label}-${randomBytes(5).toString("hex")}@example.test`;
  const password = `A-secure-${randomBytes(12).toString("hex")}-9Z`;
  const client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await client.auth.signUp({ email, password, options: { data: { full_name: `Synthetic ${label}` } } }); assert.ifError(error);
  let msg;
  for (let i = 0; i < 40 && !msg; i++) {
    const response = await fetch(`${mailpit}/api/v1/messages`); const inbox = await response.json();
    msg = inbox.messages?.find((item) => item.To?.some((recipient) => recipient.Address?.toLowerCase() === email));
    if (!msg) await wait(250);
  }
  assert.ok(msg, "confirmation mail was captured by local Mailpit");
  const detail = await (await fetch(`${mailpit}/api/v1/message/${msg.ID}`)).json();
  const raw = `${detail.HTML ?? ""} ${detail.Text ?? ""}`; const href = raw.match(/href="([^"]+)"/i)?.[1]?.replaceAll("&amp;", "&");
  assert.ok(href, "confirmation email has a link"); const confirmation = await fetch(href, { redirect: "manual" });
  assert.ok(confirmation.status >= 300 && confirmation.status < 400);
  const signed = await client.auth.signInWithPassword({ email, password }); assert.ifError(signed.error); assert.ok(signed.data.session);
  return { client, email, password, user: signed.data.user };
}
async function signIn(user) {
  const client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.signInWithPassword({ email: user.email, password: user.password }); assert.ifError(error); assert.equal(data.user.id, user.user.id); return client;
}
function leaseInput(orgId, proposalId, versionId, instanceId = randomUUID(), takeover = false) {
  const token = randomBytes(32).toString("hex");
  return { p_org_id: orgId, p_proposal_id: proposalId, p_version_id: versionId, p_client_instance_id: instanceId, p_token_hash_hex: hash(token), p_takeover: takeover, token, instanceId };
}
async function acquire(client, orgId, proposalId, versionId, instanceId = randomUUID(), takeover = false) {
  const input = leaseInput(orgId, proposalId, versionId, instanceId, takeover);
  const { data, error } = await client.rpc("acquire_draft_lease", { p_org_id: input.p_org_id, p_proposal_id: input.p_proposal_id, p_version_id: input.p_version_id, p_client_instance_id: input.p_client_instance_id, p_token_hash_hex: input.p_token_hash_hex, p_takeover: input.p_takeover });
  assert.ifError(error); assert.ok(data?.[0]); return { ...input, ...data[0] };
}
async function save(client, orgId, proposalId, versionId, lease, expectedRevision, needsText) {
  return client.rpc("save_draft", { p_org_id: orgId, p_proposal_id: proposalId, p_version_id: versionId, p_client_instance_id: lease.instanceId, p_token_hash_hex: hash(lease.token), p_fence: lease.fence, p_owner_epoch: lease.owner_epoch, p_expected_revision: expectedRevision, p_intake: { client_name: "Synthetic Contact", client_email: "contact@example.test", company_name: "Synthetic Company", date_of_call: "2026-12-20", salesperson_name: "Synthetic Owner", client_needs_summary: needsText, project_scope: "Bounded workflow work", goals_and_objectives: "Reduce manual processing", recommended_services: "Assessment", proposed_timeline: "TBD", estimated_pricing: "TBD" }, p_commercial: { kind: "tbd", currency: "USD", items: [] } });
}
async function makeClient(client, orgId, label) {
  const { data, error } = await client.rpc("create_client", { p_org_id: orgId, p_company_name: `Synthetic ${label} Co`, p_contact_name: "Test Contact", p_contact_email: "contact@example.test", p_industry: "Synthetic" });
  assert.ifError(error); assert.ok(data); return data;
}
async function makeProposal(client, orgId, clientId, title) {
  const { data, error } = await client.rpc("create_proposal", { p_org_id: orgId, p_client_id: clientId, p_title: title, p_intake: { company_name: "Synthetic Co", client_name: "Synthetic Contact", client_email: "", date_of_call: "", salesperson_name: "Synthetic", client_needs_summary: "", project_scope: "", goals_and_objectives: "", recommended_services: "", proposed_timeline: "", estimated_pricing: "" }, p_commercial: { kind: "tbd", currency: "USD", items: [] } });
  assert.ifError(error); assert.equal(data.length, 1); return data[0];
}

const owner = await createVerified("owner");
const manager = await createVerified("manager");
const rep = await createVerified("rep");
const outsider = await createVerified("outsider");
const created = await owner.client.rpc("create_organization", { p_display_name: `Phase Two ${randomBytes(3).toString("hex")}` }); assert.ifError(created.error);
const orgId = created.data[0].organization_id;
const inviteToken = randomBytes(32).toString("base64url");
const invited = await owner.client.rpc("create_invitation", { p_org_id: orgId, p_email: manager.email, p_role: "manager", p_token_hash: hash(inviteToken) }); assert.ifError(invited.error);
assert.ifError((await manager.client.rpc("accept_invitation", { p_token: inviteToken })).error);
assert.ok((await manager.client.rpc("accept_invitation", { p_token: inviteToken })).error, "accepted invitation is single-use and cannot be replayed");
const repInvitationToken = randomBytes(32).toString("base64url");
assert.ifError((await owner.client.rpc("create_invitation", { p_org_id: orgId, p_email: rep.email, p_role: "sales_rep", p_token_hash: hash(repInvitationToken) })).error);
assert.ifError((await rep.client.rpc("accept_invitation", { p_token: repInvitationToken })).error);
const otherOrgResult = await outsider.client.rpc("create_organization", { p_display_name: `Other Tenant ${randomBytes(3).toString("hex")}` }); assert.ifError(otherOrgResult.error);
const otherOrg = otherOrgResult.data[0].organization_id;
const otherClient = await makeClient(outsider.client, otherOrg, "Beta");

// E15/E17: successful creation, cross-tenant RLS and direct mutation denial.
const clientId = await makeClient(owner.client, orgId, "Alpha");
const proposal = await makeProposal(owner.client, orgId, clientId, "Synthetic parallel draft");
assert.ok((await outsider.client.from("clients").select("id").eq("org_id", orgId)).data.length === 0, "foreign client rows are hidden");
assert.ok((await outsider.client.from("proposals").select("id").eq("org_id", orgId)).data.length === 0, "foreign proposals are hidden");
assert.ok((await owner.client.from("clients").select("id").eq("id", otherClient)).data.length === 0, "foreign client ID is hidden");
assert.ok((await outsider.client.rpc("create_client", { p_org_id: orgId, p_company_name: "Foreign Attempt", p_contact_name: "X", p_contact_email: "", p_industry: "" })).error, "foreign tenant client creation is denied");
assert.ok((await outsider.client.rpc("create_proposal", { p_org_id: orgId, p_client_id: clientId, p_title: "Foreign Attempt", p_intake: {}, p_commercial: {} })).error, "foreign proposal creation is denied");
assert.ok((await owner.client.rpc("create_client", { p_org_id: orgId, p_company_name: "", p_contact_name: "X", p_contact_email: "", p_industry: "" })).error, "malformed client details are rejected");
assert.ok((await owner.client.rpc("create_proposal", { p_org_id: orgId, p_client_id: clientId, p_title: "Bad payload", p_intake: { company_name: "x" }, p_commercial: { kind: "tbd" } })).error, "incomplete intake and malformed commercial payload are rejected by the database");
assert.ok((await owner.client.from("proposals").insert({ org_id: orgId, id: randomUUID(), client_id: clientId, title: "Direct write", status: "draft", owner_id: owner.user.id, created_by: owner.user.id, owner_epoch: 1, current_version_id: proposal.version_id })).error, "direct proposal inserts are denied");
assert.ok((await owner.client.from("proposal_versions").update({ revision: 99 }).eq("org_id", orgId).eq("id", proposal.version_id)).error, "direct version writes are denied");
assert.equal((await manager.client.from("proposals").select("id").eq("org_id", orgId).eq("id", proposal.proposal_id)).data.length, 1, "manager can view another member's proposal");
assert.equal((await rep.client.from("proposals").select("id").eq("org_id", orgId).eq("id", proposal.proposal_id)).data.length, 0, "salesperson cannot view another owner's proposal");
assert.ok((await rep.client.rpc("create_proposal", { p_org_id: orgId, p_client_id: clientId, p_title: "Unauthorized client reuse", p_intake: { client_name: "", client_email: "", company_name: "Synthetic Alpha Co", date_of_call: "", salesperson_name: "", client_needs_summary: "", project_scope: "", goals_and_objectives: "", recommended_services: "", proposed_timeline: "", estimated_pricing: "" }, p_commercial: { kind: "tbd", currency: "USD", items: [] } })).error, "salesperson cannot use another member's client directly");
const repClient = await makeClient(rep.client, orgId, "Rep owned");
assert.equal((await rep.client.from("clients").select("id").eq("org_id", orgId).eq("id", repClient)).data.length, 1, "salesperson can read their own client");
assert.equal((await owner.client.from("clients").select("id").eq("org_id", orgId).eq("id", repClient)).data.length, 1, "owner can read teammate clients");
const repProposal = await makeProposal(rep.client, orgId, repClient, "Synthetic salesperson draft");
assert.equal((await rep.client.from("proposals").select("id").eq("org_id", orgId).eq("id", repProposal.proposal_id)).data.length, 1, "salesperson can read their own proposal");
assert.ok((await manager.client.rpc("reassign_draft_owner", { p_org_id: orgId, p_proposal_id: proposal.proposal_id, p_new_owner_id: manager.user.id, p_reason: "Manager should not reassign" })).error, "manager cannot reassign draft ownership");

// E15: two separately authenticated sessions race on one draft; exactly one wins.
const ownerTabA = await signIn(owner); const ownerTabB = await signIn(owner);
const [a, b] = await Promise.all([acquire(ownerTabA, orgId, proposal.proposal_id, proposal.version_id), acquire(ownerTabB, orgId, proposal.proposal_id, proposal.version_id)]);
assert.equal(Number(a.acquired) + Number(b.acquired), 1, "one concurrent lease acquisition wins");
const first = a.acquired ? a : b; const loser = a.acquired ? b : a;
const firstClient = a.acquired ? ownerTabA : ownerTabB; const secondClient = a.acquired ? ownerTabB : ownerTabA;
assert.equal(loser.read_only_reason, "locked-by-another-session");
const initialSave = await save(firstClient, orgId, proposal.proposal_id, proposal.version_id, first, 0, "Saved before reconnect"); assert.ifError(initialSave.error); assert.equal(initialSave.data, 1);

// E16/E22: explicit same-owner takeover advances the fence; old operations cannot affect the new lease.
const replacement = await acquire(secondClient, orgId, proposal.proposal_id, proposal.version_id, randomUUID(), true);
assert.ok(replacement.acquired); assert.ok(replacement.fence > first.fence);
assert.ok((await save(firstClient, orgId, proposal.proposal_id, proposal.version_id, first, 1, "stale overwrite")).error, "stale tab cannot save after takeover");
assert.ok((await firstClient.rpc("heartbeat_draft_lease", { p_org_id: orgId, p_proposal_id: proposal.proposal_id, p_version_id: proposal.version_id, p_client_instance_id: first.instanceId, p_token_hash_hex: hash(first.token), p_fence: first.fence, p_owner_epoch: first.owner_epoch, p_idle_seconds: 1 })).error, "stale heartbeat is denied");
const oldRelease = await firstClient.rpc("release_draft_lease", { p_org_id: orgId, p_proposal_id: proposal.proposal_id, p_version_id: proposal.version_id, p_client_instance_id: first.instanceId, p_token_hash_hex: hash(first.token), p_fence: first.fence }); assert.equal(oldRelease.data, false, "stale release cannot release a replacement lease");

// E18: save and reassign race; ownership epoch and lease invalidation persist atomically.
const racingSave = save(secondClient, orgId, proposal.proposal_id, proposal.version_id, replacement, replacement.revision, "Possible last old-owner save");
const reassignment = owner.client.rpc("reassign_draft_owner", { p_org_id: orgId, p_proposal_id: proposal.proposal_id, p_new_owner_id: manager.user.id, p_reason: "Coverage transition for synthetic test" });
const [saveRace, moved] = await Promise.all([racingSave, reassignment]); assert.ifError(moved.error);
assert.equal(typeof moved.data, "number");
const ownerCheck = await owner.client.from("proposals").select("owner_id,owner_epoch").eq("org_id", orgId).eq("id", proposal.proposal_id).single(); assert.ifError(ownerCheck.error);
assert.equal(ownerCheck.data.owner_id, manager.user.id); assert.equal(ownerCheck.data.owner_epoch, moved.data);
const ownershipAudit = await owner.client.from("audit_events").select("action,metadata").eq("org_id", orgId).eq("resource_id", proposal.proposal_id).eq("action", "DRAFT_OWNER_REASSIGNED"); assert.ifError(ownershipAudit.error); assert.equal(ownershipAudit.data.length, 1);
assert.ok((await save(secondClient, orgId, proposal.proposal_id, proposal.version_id, replacement, replacement.revision + (saveRace.error ? 0 : 1), "stale after reassignment")).error, "old owner cannot save after reassignment");

// E20: manager's lease dies immediately on membership deactivation.
const managerLease = await acquire(manager.client, orgId, proposal.proposal_id, proposal.version_id); assert.ok(managerLease.acquired);
const deactivation = await owner.client.rpc("update_member_access", { p_org_id: orgId, p_user_id: manager.user.id, p_new_role: null, p_new_status: "deactivated" }); assert.ifError(deactivation.error);
assert.ok((await save(manager.client, orgId, proposal.proposal_id, proposal.version_id, managerLease, managerLease.revision, "revoked member write")).error, "deactivated owner cannot save");
assert.ifError((await owner.client.rpc("update_member_access", { p_org_id: orgId, p_user_id: manager.user.id, p_new_role: null, p_new_status: "active" })).error);

// E19: archive races with a save; archive wins as the durable terminal Phase 2 state.
const client2 = await makeClient(owner.client, orgId, "Archive"); const proposal2 = await makeProposal(owner.client, orgId, client2, "Synthetic archive race");
const lease2 = await acquire(owner.client, orgId, proposal2.proposal_id, proposal2.version_id);
const [archiveResult, racingSave2] = await Promise.all([
  owner.client.rpc("archive_proposal", { p_org_id: orgId, p_proposal_id: proposal2.proposal_id }),
  save(owner.client, orgId, proposal2.proposal_id, proposal2.version_id, lease2, 0, "Archive race text"),
]);
assert.ifError(archiveResult.error); assert.ok(racingSave2.error || racingSave2.data === 1, "archive-first race denies save; save-first race commits revision 1");
const archived = await owner.client.from("proposals").select("status,archived_at").eq("org_id", orgId).eq("id", proposal2.proposal_id).single(); assert.ifError(archived.error); assert.equal(archived.data.status, "archived"); assert.ok(archived.data.archived_at);
assert.ok((await owner.client.rpc("heartbeat_draft_lease", { p_org_id: orgId, p_proposal_id: proposal2.proposal_id, p_version_id: proposal2.version_id, p_client_instance_id: lease2.instanceId, p_token_hash_hex: hash(lease2.token), p_fence: lease2.fence, p_owner_epoch: lease2.owner_epoch, p_idle_seconds: 1 })).error, "archive revokes the lease");

// E17 invalid upload metadata and E21 heartbeat expiry/inactivity.
const client3 = await makeClient(owner.client, orgId, "Expiry"); const proposal3 = await makeProposal(owner.client, orgId, client3, "Synthetic lease expiry"); const lease3 = await acquire(owner.client, orgId, proposal3.proposal_id, proposal3.version_id);
assert.ok((await owner.client.rpc("reserve_supporting_file", { p_org_id: orgId, p_proposal_id: proposal3.proposal_id, p_version_id: proposal3.version_id, p_client_instance_id: lease3.instanceId, p_token_hash_hex: hash(lease3.token), p_fence: lease3.fence, p_owner_epoch: lease3.owner_epoch, p_original_name: "not-executable.exe", p_mime_type: "application/octet-stream", p_byte_size: 16, p_sha256_hex: hash("synthetic") })).error, "unsupported upload type is rejected");
// Storage runtime: a fenced reservation is required to upload; only ready files
// are readable, tenant outsiders cannot read them, and cleanup/removal is fenced.
const storageBytes = Buffer.from("Synthetic private evidence fixture.\n", "utf8");
const storageLeaseArgs = { p_org_id: orgId, p_proposal_id: proposal3.proposal_id, p_version_id: proposal3.version_id, p_client_instance_id: lease3.instanceId, p_token_hash_hex: hash(lease3.token), p_fence: lease3.fence, p_owner_epoch: lease3.owner_epoch };
const reservedReady = await owner.client.rpc("reserve_supporting_file", { ...storageLeaseArgs, p_original_name: "synthetic-evidence.txt", p_mime_type: "text/plain", p_byte_size: storageBytes.length, p_sha256_hex: hash(storageBytes) });
assert.ifError(reservedReady.error); assert.equal(reservedReady.data.length, 1);
const readyFile = reservedReady.data[0];
const uploadedReady = await owner.client.storage.from("proposal-evidence").upload(readyFile.object_path, storageBytes, { contentType: "text/plain", cacheControl: "0", upsert: false });
assert.ifError(uploadedReady.error);
assert.ok((await outsider.client.storage.from("proposal-evidence").download(readyFile.object_path)).error, "cross-tenant Storage download is denied");
const finalizedReady = await owner.client.rpc("finalize_supporting_file", { p_org_id: orgId, p_file_id: readyFile.file_id, p_state: "ready", p_extracted_text: storageBytes.toString("utf8"), p_error: null }); assert.ifError(finalizedReady.error);
const downloadedReady = await owner.client.storage.from("proposal-evidence").download(readyFile.object_path); assert.ifError(downloadedReady.error); assert.ok(downloadedReady.data);
assert.equal(Buffer.from(await downloadedReady.data.arrayBuffer()).toString("utf8"), storageBytes.toString("utf8"));

const reservedFailed = await owner.client.rpc("reserve_supporting_file", { ...storageLeaseArgs, p_original_name: "synthetic-failed-extraction.txt", p_mime_type: "text/plain", p_byte_size: storageBytes.length, p_sha256_hex: hash(storageBytes) });
assert.ifError(reservedFailed.error); const failedFile = reservedFailed.data[0];
const uploadedFailed = await owner.client.storage.from("proposal-evidence").upload(failedFile.object_path, storageBytes, { contentType: "text/plain", cacheControl: "0", upsert: false }); assert.ifError(uploadedFailed.error);
assert.ifError((await owner.client.rpc("finalize_supporting_file", { p_org_id: orgId, p_file_id: failedFile.file_id, p_state: "failed", p_extracted_text: null, p_error: "Synthetic extraction failure" })).error);
assert.ok((await owner.client.storage.from("proposal-evidence").download(failedFile.object_path)).error, "failed extraction object is not readable");
const removalArgs = (activeLease, fileId = readyFile.file_id) => ({ p_org_id: orgId, p_file_id: fileId, p_proposal_id: proposal3.proposal_id, p_version_id: proposal3.version_id, p_client_instance_id: activeLease.instanceId, p_token_hash_hex: hash(activeLease.token), p_fence: activeLease.fence, p_owner_epoch: activeLease.owner_epoch });
const failedRemovalArgs = removalArgs(lease3, failedFile.file_id);
assert.ifError((await owner.client.rpc("begin_supporting_file_removal", failedRemovalArgs)).error);
const failedObjectRemoval = await owner.client.storage.from("proposal-evidence").remove([failedFile.object_path]); assert.ifError(failedObjectRemoval.error);
assert.ifError((await owner.client.rpc("delete_supporting_file", failedRemovalArgs)).error);

const storageTakeover = await signIn(owner);
const storageLease2 = await acquire(storageTakeover, orgId, proposal3.proposal_id, proposal3.version_id, randomUUID(), true);
assert.ok(storageLease2.acquired); assert.ok(storageLease2.fence > lease3.fence);
assert.ok((await owner.client.rpc("begin_supporting_file_removal", removalArgs(lease3))).error, "stale lease cannot begin removal after takeover");
assert.ifError((await storageTakeover.rpc("begin_supporting_file_removal", removalArgs(storageLease2))).error);
const removedReady = await storageTakeover.storage.from("proposal-evidence").remove([readyFile.object_path]); assert.ifError(removedReady.error);
assert.ifError((await storageTakeover.rpc("delete_supporting_file", removalArgs(storageLease2))).error);
const removedMetadata = await owner.client.from("supporting_files").select("id").eq("org_id", orgId).eq("id", readyFile.file_id).maybeSingle(); assert.ifError(removedMetadata.error); assert.equal(removedMetadata.data, null);

assert.ok((await owner.client.rpc("heartbeat_draft_lease", { p_org_id: orgId, p_proposal_id: proposal3.proposal_id, p_version_id: proposal3.version_id, p_client_instance_id: lease3.instanceId, p_token_hash_hex: hash(lease3.token), p_fence: lease3.fence, p_owner_epoch: lease3.owner_epoch, p_idle_seconds: 300 })).error, "five-minute idle lease renewal is denied");
await wait(121_000);
assert.ok((await owner.client.rpc("heartbeat_draft_lease", { p_org_id: orgId, p_proposal_id: proposal3.proposal_id, p_version_id: proposal3.version_id, p_client_instance_id: lease3.instanceId, p_token_hash_hex: hash(lease3.token), p_fence: lease3.fence, p_owner_epoch: lease3.owner_epoch, p_idle_seconds: 121 })).error, "expired 120-second lease cannot renew");
const reacquired = await acquire(owner.client, orgId, proposal3.proposal_id, proposal3.version_id); assert.ok(reacquired.acquired); assert.ok(reacquired.fence > lease3.fence);

// E24: last acknowledged revision survives a simulated offline interval; no draft is stored locally.
const committed = await save(owner.client, orgId, proposal3.proposal_id, proposal3.version_id, reacquired, reacquired.revision, "Committed recovery checkpoint"); assert.ifError(committed.error);
const fetchedAfterReconnect = await owner.client.from("proposal_versions").select("revision,intake").eq("org_id", orgId).eq("proposal_id", proposal3.proposal_id).eq("id", proposal3.version_id).single(); assert.ifError(fetchedAfterReconnect.error);
assert.equal(fetchedAfterReconnect.data.revision, committed.data); assert.equal(fetchedAfterReconnect.data.intake.client_needs_summary, "Committed recovery checkpoint");

console.log("Passed: E15 two-session lease race; E16/E22 takeover fencing and stale operations; E17 cross-tenant/direct-write/upload metadata validation; E18 reassignment race/audit; E19 archive-save race; E20 membership revocation; E21 idle/expiry; E24 persisted recovery checkpoint; Storage upload/download, cross-tenant denial, failed-extraction read denial, lease-fenced cleanup, takeover and removal. E23 is Phase 3 generation behavior and was not run.");
