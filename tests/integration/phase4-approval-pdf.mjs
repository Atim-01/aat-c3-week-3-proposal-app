import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { MockProposalProvider } from "../../src/lib/ai/provider.ts";
import { validateAndBuildCandidate } from "../../src/lib/ai/context.ts";
import { PdfExportWorkerInterrupted, runClaimedProposalEmailDelivery, runClaimedProposalPdfExport } from "../../src/lib/inngest/functions.ts";
import { dispatchProposalDeliveryOutbox } from "../../src/lib/inngest/outbox.ts";
import { MockProposalEmailProvider } from "../../src/lib/delivery/provider.ts";
import { renderApprovedProposalPdf } from "../../src/lib/pdf/render-approved-proposal.ts";

const url = process.env.LOCAL_SUPABASE_URL;
const anon = process.env.LOCAL_SUPABASE_ANON_KEY;
const service = process.env.LOCAL_SUPABASE_SECRET_KEY;
assert.ok(url && anon && service, "isolated local Supabase settings are required");
assert.equal(new URL(url).hostname, "127.0.0.1", "Phase 4 integration only targets loopback Supabase");
assert.equal(new URL(url).port, process.env.LOCAL_SUPABASE_PORT ?? "57141", "integration only targets its explicitly verified disposable replay project");

const admin = createClient(url, service, { auth: { autoRefreshToken: false, persistSession: false } });
const sha = (value) => createHash("sha256").update(value).digest("hex");
const byteaHex = (value) => typeof value === "string" ? value.replace(/^\\x/, "") : value;
const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
};

async function account(label) {
  const email = `phase4-${label}-${randomBytes(5).toString("hex")}@example.test`;
  const password = `A-secure-${randomBytes(12).toString("hex")}-9Z`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: `Synthetic Phase 4 ${label}` } });
  assert.ifError(created.error);
  const client = createClient(url, anon, { auth: { autoRefreshToken: false, persistSession: false } });
  const signed = await client.auth.signInWithPassword({ email, password });
  assert.ifError(signed.error);
  assert.equal(signed.data.user.id, created.data.user.id);
  return { client, email, password, user: signed.data.user };
}

async function invite(owner, orgId, member, role) {
  const token = randomBytes(32).toString("base64url");
  const { data, error } = await owner.client.rpc("create_invitation", { p_org_id: orgId, p_email: member.email, p_role: role, p_token_hash: sha(token) });
  assert.ifError(error);
  assert.ok(data?.[0]?.invitation_id);
  assert.ifError((await member.client.rpc("accept_invitation", { p_token: token })).error);
}

async function makeProposal(owner, orgId, label) {
  const client = await owner.client.rpc("create_client", { p_org_id: orgId, p_company_name: `Synthetic ${label} Company`, p_contact_name: "Synthetic Contact", p_contact_email: "contact@example.test", p_industry: "Synthetic services" });
  assert.ifError(client.error);
  const intake = {
    company_name: `Synthetic ${label} Company`, client_name: "Synthetic Contact", client_email: "contact@example.test", date_of_call: "2026-12-30", salesperson_name: "Synthetic Owner",
    client_needs_summary: "Reduce repeated intake handling.", project_scope: "Review and document the current synthetic workflow.",
    goals_and_objectives: "Reduce manual handoffs in the synthetic workflow.", recommended_services: "Workflow assessment and implementation plan.",
    proposed_timeline: "TBD", estimated_pricing: "TBD",
  };
  const created = await owner.client.rpc("create_proposal", { p_org_id: orgId, p_client_id: client.data, p_title: `Synthetic ${label} proposal`, p_intake: intake, p_commercial: { kind: "tbd", currency: "USD", items: [] } });
  assert.ifError(created.error);
  return { proposalId: created.data[0].proposal_id, versionId: created.data[0].version_id };
}

async function acquire(owner, orgId, proposal) {
  const token = randomBytes(32).toString("hex"); const instanceId = randomUUID();
  const { data, error } = await owner.client.rpc("acquire_draft_lease", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId, p_client_instance_id: instanceId, p_token_hash_hex: sha(token), p_takeover: false });
  assert.ifError(error); assert.ok(data?.[0]?.acquired);
  return { token, instanceId, fence: data[0].fence, ownerEpoch: data[0].owner_epoch, revision: data[0].revision };
}

async function fillProposal(owner, orgId, proposal, lease) {
  const queued = await queueGeneration(owner, orgId, proposal, lease, "Synthetic complete proposal for independent review");
  assert.ifError(queued.error);
  await completeMockOperation(queued.data[0].operation_id);
  const operation = await admin.from("generation_operations").select("candidate_id").eq("id", queued.data[0].operation_id).single();
  assert.ifError(operation.error); assert.ok(operation.data.candidate_id);
  const accepted = await owner.client.rpc("accept_generation_candidate", {
    p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId, p_candidate_id: operation.data.candidate_id,
    p_client_instance_id: lease.instanceId, p_token_hash_hex: sha(lease.token), p_fence: lease.fence,
    p_owner_epoch: lease.ownerEpoch, p_expected_revision: lease.revision,
  });
  assert.ifError(accepted.error); lease.revision = accepted.data;
  assert.equal((await owner.client.from("proposal_versions").select("proposal_document").eq("id", proposal.versionId).single()).data.proposal_document.sections.length, 10,
    "accepted synthetic candidate contains all template sections, including application-controlled canonical sections");
}

async function queueGeneration(owner, orgId, proposal, lease, instruction = "Synthetic full proposal") {
  const fingerprint = sha(`${proposal.versionId}|${lease.ownerEpoch}|${lease.revision}|${instruction}`);
  return owner.client.rpc("create_generation_operation", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId,
    p_kind: "generate_full", p_section_key: null, p_client_instance_id: lease.instanceId, p_token_hash_hex: sha(lease.token), p_fence: lease.fence,
    p_owner_epoch: lease.ownerEpoch, p_expected_revision: lease.revision, p_request_key: randomUUID(), p_request_fingerprint: fingerprint, p_editorial_instruction: instruction });
}

async function completeMockOperation(operationId) {
  const claimId = randomUUID();
  const claim = await admin.rpc("claim_generation_operation", { p_operation_id: operationId, p_claim_id: claimId });
  assert.ifError(claim.error); assert.ok(claim.data?.[0]);
  const loaded = await admin.rpc("load_generation_context", { p_operation_id: operationId, p_claim_id: claimId });
  assert.ifError(loaded.error);
  const context = loaded.data.context;
  assert.equal((await admin.rpc("mark_generation_provider_started", { p_operation_id: operationId, p_claim_id: claimId, p_model_id: "mock-proposal-v1" })).data, true);
  const result = await new MockProposalProvider("valid").generate({ context, kind: "generate_full", editorialInstruction: "Synthetic integration test" });
  const candidate = validateAndBuildCandidate(result.raw, context, { kind: "generate_full" });
  const settled = await admin.rpc("finish_generation_operation", { p_operation_id: operationId, p_claim_id: claimId, p_outcome: "succeeded", p_document: candidate.document, p_gaps: candidate.gaps, p_warnings: candidate.warnings, p_model_id: result.modelId, p_input_tokens: result.inputTokens, p_output_tokens: result.outputTokens, p_estimate_micros: "0" });
  assert.ifError(settled.error); assert.equal(settled.data, "pending");
}

async function readySnapshot(reviewer, orgId, proposal, versionId) {
  const { data, error } = await reviewer.client.rpc("get_proposal_review_detail", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: versionId });
  assert.ifError(error);
  const snapshot = data.version.snapshot;
  const computedHash = sha(canonical(snapshot));
  assert.equal(computedHash, data.version.snapshotHash, "database snapshot hash equals canonical frozen JSON digest");
  return data;
}

async function submit(owner, orgId, proposal, lease, reviewerId, requestKey = randomUUID()) {
  return owner.client.rpc("submit_proposal_for_review", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId,
    p_expected_revision: lease.revision, p_owner_epoch: lease.ownerEpoch, p_client_instance_id: lease.instanceId,
    p_token_hash_hex: sha(lease.token), p_fence: lease.fence, p_reviewer_id: reviewerId, p_request_key: requestKey });
}

async function approveSyntheticProposal(label, reviewer) {
  const created = await makeProposal(owner, orgId, label);
  const editorLease = await acquire(owner, orgId, created);
  await fillProposal(owner, orgId, created, editorLease);
  const submittedResult = await submit(owner, orgId, created, editorLease, reviewer.user.id);
  assert.ifError(submittedResult.error);
  const hash = submittedResult.data[0].snapshot_hash;
  const decision = await reviewer.client.rpc("decide_proposal_review", { p_org_id: orgId, p_proposal_id: created.proposalId, p_version_id: created.versionId,
    p_expected_hash_hex: hash, p_decision: "approved", p_reason: "", p_approval_note: "Synthetic Gate A approval.", p_request_key: randomUUID() });
  assert.ifError(decision.error);
  assert.equal(decision.data[0].proposal_status, "approved");
  return { proposal: created, hash };
}

async function approveEmailSyntheticProposal(label, reviewer) {
  const created = await makeProposal(owner, orgId, label);
  const editorLease = await acquire(owner, orgId, created);
  const preference = await owner.client.rpc("save_proposal_delivery_preferences", {
    p_org_id: orgId, p_proposal_id: created.proposalId, p_version_id: created.versionId,
    p_client_instance_id: editorLease.instanceId, p_token_hash_hex: sha(editorLease.token), p_fence: editorLease.fence,
    p_owner_epoch: editorLease.ownerEpoch, p_expected_revision: editorLease.revision, p_delivery_mode: "email",
    p_recipient_email: "contact@example.test", p_subject: "Synthetic approved proposal",
    p_body: "Hello Synthetic Contact,\n\nPlease see the approved synthetic proposal attached.\n\nSynthetic test only.", p_confirmed: true,
  });
  assert.ifError(preference.error); assert.equal(preference.data.changed, true);
  editorLease.revision = preference.data.revision;
  await fillProposal(owner, orgId, created, editorLease);
  const submittedResult = await submit(owner, orgId, created, editorLease, reviewer.user.id);
  assert.ifError(submittedResult.error);
  const hash = submittedResult.data[0].snapshot_hash;
  const decision = await reviewer.client.rpc("decide_proposal_review", { p_org_id: orgId, p_proposal_id: created.proposalId, p_version_id: created.versionId,
    p_expected_hash_hex: hash, p_decision: "approved", p_reason: "", p_approval_note: "Synthetic email snapshot reviewed.", p_request_key: randomUUID() });
  assert.ifError(decision.error); assert.equal(decision.data[0].proposal_status, "approved");
  const detail = await reviewer.client.rpc("get_proposal_review_detail", { p_org_id: orgId, p_proposal_id: created.proposalId, p_version_id: created.versionId });
  assert.ifError(detail.error); assert.equal(detail.data.version.snapshot.recipient.email, "contact@example.test");
  assert.equal(detail.data.version.snapshot.email.bodyFormat, "text/plain");
  return { proposal: created, hash };
}

async function createAndDispatchPdfExport(proposal) {
  const created = await owner.client.rpc("create_proposal_pdf_export", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId, p_request_key: randomUUID() });
  assert.ifError(created.error);
  const operationId = created.data.operationId;
  const claimedOutbox = await admin.rpc("claim_generation_outbox", { p_limit: 100 });
  assert.ifError(claimedOutbox.error);
  const row = claimedOutbox.data.find((item) => item.operation_id === operationId && item.event_kind === "proposal/pdf-export.requested");
  assert.ok(row, "durable PDF export outbox dispatch was claimed");
  assert.ifError((await admin.rpc("finish_generation_outbox", { p_outbox_id: row.outbox_id, p_claim_id: row.claim_id, p_sent: true })).error);
  return operationId;
}

async function createReadyApprovedPdf(proposal) {
  const operationId = await createAndDispatchPdfExport(proposal);
  const claimId = randomUUID();
  const claim = await admin.rpc("claim_generation_operation", { p_operation_id: operationId, p_claim_id: claimId });
  assert.ifError(claim.error); assert.ok(claim.data?.[0]);
  const result = await runClaimedProposalPdfExport(admin, operationId, claimId);
  assert.equal(result.state, "ready");
  return { operationId, artifactId: result.artifactId, pdfSha256: result.pdfSha256, byteSize: result.byteSize };
}

async function httpCookieHeader(account) {
  const current = await account.client.auth.getSession();
  assert.ifError(current.error); assert.ok(current.data.session);
  const jar = new Map();
  const ssrClient = createServerClient(url, anon, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (entries) => entries.forEach(({ name, value }) => jar.set(name, value)),
    },
  });
  const restored = await ssrClient.auth.setSession({ access_token: current.data.session.access_token, refresh_token: current.data.session.refresh_token });
  assert.ifError(restored.error);
  assert.ok(jar.size > 0, "authenticated SSR session produces the same cookie form used by the Next.js route");
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}

async function assertNoPdfBody(response, label, sensitiveValues = []) {
  assert.notEqual(response.headers.get("content-type"), "application/pdf", `${label} is not a PDF response`);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.notEqual(bytes.subarray(0, 5).toString("ascii"), "%PDF-", `${label} contains no PDF bytes`);
  const text = bytes.toString("utf8");
  for (const value of sensitiveValues.filter(Boolean)) assert.ok(!text.includes(value), `${label} does not expose private artifact metadata`);
}

function localSql(sql) {
  const expectedContainer = "supabase_db_proposal-platform-phase5-replay-20261231";
  assert.equal(process.env.LOCAL_SUPABASE_DB_CONTAINER, expectedContainer, "fault injection is restricted to the named disposable Phase 5 database");
  const labelsText = execFileSync("docker.exe", ["inspect", "--format", "{{json .Config.Labels}}", expectedContainer], { encoding: "utf8" }).trim();
  const labels = JSON.parse(labelsText);
  assert.equal(labels["com.supabase.cli.project"], "proposal-platform-phase5-replay-20261231", "Docker database label matches the isolated project");
  return execFileSync("docker.exe", ["exec", expectedContainer, "psql", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres", "-c", sql], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function localSqlJson(sql) {
  const expectedContainer = "supabase_db_proposal-platform-phase5-replay-20261231";
  assert.equal(process.env.LOCAL_SUPABASE_DB_CONTAINER, expectedContainer, "read-only SQL diagnostics are restricted to the named disposable Phase 5 database");
  const labelsText = execFileSync("docker.exe", ["inspect", "--format", "{{json .Config.Labels}}", expectedContainer], { encoding: "utf8" }).trim();
  const labels = JSON.parse(labelsText);
  assert.equal(labels["com.supabase.cli.project"], "proposal-platform-phase5-replay-20261231", "Docker database label matches the isolated project");
  const output = execFileSync("docker.exe", ["exec", expectedContainer, "psql", "-v", "ON_ERROR_STOP=1", "-A", "-t", "-U", "postgres", "-d", "postgres", "-c", sql], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  return output ? JSON.parse(output) : null;
}

const owner = await account("owner");
const manager1 = await account("manager-one");
const manager2 = await account("manager-two");
const workspaceAdmin = await account("workspace-admin");
const salesRep = await account("sales-rep");
const outsider = await account("other-tenant");
const organization = await owner.client.rpc("create_organization", { p_display_name: `Synthetic Phase 4 ${randomBytes(3).toString("hex")}` });
assert.ifError(organization.error);
const orgId = organization.data[0].organization_id;
await invite(owner, orgId, manager1, "manager");
await invite(owner, orgId, manager2, "manager");
await invite(owner, orgId, workspaceAdmin, "admin");
await invite(owner, orgId, salesRep, "sales_rep");
const outsiderOrg = await outsider.client.rpc("create_organization", { p_display_name: `Synthetic Isolated ${randomBytes(3).toString("hex")}` });
assert.ifError(outsiderOrg.error);

const proposal = await makeProposal(owner, orgId, "Review lifecycle — Café");
const lease = await acquire(owner, orgId, proposal);
await fillProposal(owner, orgId, proposal, lease);
const readiness = await owner.client.rpc("get_proposal_submission_readiness", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId });
assert.ifError(readiness.error); assert.equal(readiness.data.ready, true); assert.ok(readiness.data.eligibleReviewers.some((row) => row.userId === manager1.user.id));

// A successful synthetic candidate remains separate. Submission warns and stales it;
// an additional queued operation is also fenced before it can run.
const candidateOperation = await queueGeneration(owner, orgId, proposal, lease);
assert.ifError(candidateOperation.error);
await completeMockOperation(candidateOperation.data[0].operation_id);
const queuedOperation = await queueGeneration(owner, orgId, proposal, lease, "Synthetic pending operation to stale on submission");
assert.ifError(queuedOperation.error);
const warningReadiness = await owner.client.rpc("get_proposal_submission_readiness", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId });
assert.ok(warningReadiness.data.warnings.some((warning) => String(warning).includes("marked stale")));
const submitted = await submit(owner, orgId, proposal, lease, manager1.user.id);
assert.ifError(submitted.error); assert.equal(submitted.data[0].status, "in_review");
const firstHash = submitted.data[0].snapshot_hash;
assert.equal((await admin.from("generation_candidates").select("state").eq("operation_id", candidateOperation.data[0].operation_id).single()).data.state, "stale");
assert.equal((await admin.from("generation_operations").select("status").eq("id", queuedOperation.data[0].operation_id).single()).data.status, "stale");
assert.ok((await admin.rpc("claim_generation_operation", { p_operation_id: queuedOperation.data[0].operation_id, p_claim_id: randomUUID() })).data.length === 0, "submitted version denies a delayed generation worker claim");
assert.ok((await owner.client.from("proposal_versions").update({ proposal_document: { schemaVersion: "proposal-v1", sections: [] } }).eq("id", proposal.versionId)).error, "direct writes cannot mutate a submitted version");
assert.ok((await owner.client.from("approval_decisions").insert({ org_id: orgId, proposal_id: proposal.proposalId, version_id: proposal.versionId, actor_id: owner.user.id, assignment_id: randomUUID(), decision: "approved", content_hash: firstHash, request_key: randomUUID() })).error, "direct review-table writes are denied");
assert.equal((await manager1.client.rpc("get_proposal_review_detail", { p_org_id: outsiderOrg.data[0].organization_id, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId })).error !== null, true, "cross-tenant review lookup is denied");
const directArtifactRead = await manager1.client.from("proposal_pdf_artifacts").select("id").eq("proposal_id", proposal.proposalId);
assert.ok(directArtifactRead.error, "artifact metadata is not exposed through direct table reads");

const firstReview = await readySnapshot(manager1, orgId, proposal, proposal.versionId);
assert.equal(firstReview.canDecide, true);
const selfDecision = await owner.client.rpc("decide_proposal_review", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId, p_expected_hash_hex: firstHash, p_decision: "approved", p_reason: "", p_approval_note: "", p_request_key: randomUUID() });
assert.ok(selfDecision.error, "proposal creator and owner cannot review their own proposal");
const adminDecision = await workspaceAdmin.client.rpc("decide_proposal_review", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId, p_expected_hash_hex: firstHash, p_decision: "approved", p_reason: "", p_approval_note: "", p_request_key: randomUUID() });
assert.ok(adminDecision.error, "administrator role alone does not confer approval authority");
const repDecision = await salesRep.client.rpc("decide_proposal_review", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId, p_expected_hash_hex: firstHash, p_decision: "approved", p_reason: "", p_approval_note: "", p_request_key: randomUUID() });
assert.ok(repDecision.error, "sales representative cannot decide an unassigned review");
const revisionDecisionKeys = [randomUUID(), randomUUID()];
const racedDecisions = await Promise.all(revisionDecisionKeys.map((requestKey) => manager1.client.rpc("decide_proposal_review", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId, p_expected_hash_hex: firstHash, p_decision: "changes_requested", p_reason: "Please clarify the synthetic deliverable boundary.", p_approval_note: "", p_request_key: requestKey })));
const decisionWinners = racedDecisions.filter((result) => !result.error);
assert.equal(decisionWinners.length, 1, `concurrent reviewer decisions produce exactly one winner; sanitized errors: ${JSON.stringify(racedDecisions.map((result) => result.error ? { code: result.error.code, message: result.error.message } : null))}`);
assert.equal(decisionWinners[0].data[0].proposal_status, "changes_requested");
const revisionDecisionKey = revisionDecisionKeys[racedDecisions.findIndex((result) => !result.error)];
const existingDecisionCount = await manager1.client.from("approval_decisions").select("id").eq("proposal_id", proposal.proposalId).eq("version_id", proposal.versionId);
assert.ifError(existingDecisionCount.error); assert.equal(existingDecisionCount.data.length, 1, "exactly one append-only decision exists after the race");
assert.ok((await owner.client.rpc("create_proposal_pdf_export", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId, p_request_key: randomUUID() })).error, "a non-approved version cannot start PDF export");
const replayDecision = await manager1.client.rpc("decide_proposal_review", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId, p_expected_hash_hex: firstHash, p_decision: "changes_requested", p_reason: "Please clarify the synthetic deliverable boundary.", p_approval_note: "", p_request_key: revisionDecisionKey });
assert.ifError(replayDecision.error); assert.equal(replayDecision.data[0].idempotent, true, "same decision request replays idempotently");
const conflictingDecisionReplay = await manager1.client.rpc("decide_proposal_review", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId, p_expected_hash_hex: firstHash, p_decision: "rejected", p_reason: "A conflicting second decision.", p_approval_note: "", p_request_key: revisionDecisionKey });
assert.ok(conflictingDecisionReplay.error, "a request key cannot replay a different decision");

const revisionKey = randomUUID();
const revision = await owner.client.rpc("start_proposal_revision", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_expected_version_id: proposal.versionId, p_expected_hash_hex: firstHash, p_request_key: revisionKey });
assert.ifError(revision.error); assert.equal(revision.data[0].version_no, 2);
const oldVersion = await owner.client.from("proposal_versions").select("snapshot_hash,frozen_snapshot,proposal_document,commercial").eq("id", proposal.versionId).single();
assert.equal(byteaHex(oldVersion.data.snapshot_hash), firstHash, "new revision preserves the previous frozen snapshot and hash");
const revisedProposal = { ...proposal, versionId: revision.data[0].version_id };
const revisedLease = await acquire(owner, orgId, revisedProposal);
assert.equal(revisedLease.revision, 0);
const newVersion = await owner.client.from("proposal_versions").select("proposal_document,commercial,client_snapshot,required_source_digests").eq("id", revisedProposal.versionId).single();
assert.equal(newVersion.data.commercial.kind, "tbd", "canonical commercial data is carried forward unchanged");
assert.equal(newVersion.data.proposal_document.sections.length, 10, "approved narrative is carried into a new editable version");
assert.ok((await owner.client.rpc("start_proposal_revision", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_expected_version_id: proposal.versionId, p_expected_hash_hex: firstHash, p_request_key: revisionKey })).data[0].version_id === revisedProposal.versionId, "revision request is idempotent");

const submittedAgain = await submit(owner, orgId, revisedProposal, revisedLease, manager1.user.id);
assert.ifError(submittedAgain.error); assert.equal(submittedAgain.data[0].status, "in_review");
const secondHash = submittedAgain.data[0].snapshot_hash;
const reassigned = await owner.client.rpc("reassign_proposal_reviewer", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: revisedProposal.versionId, p_new_reviewer_id: manager2.user.id, p_reason: "Synthetic workload reassignment for validation." });
assert.ifError(reassigned.error);
const oldReviewerDecision = await manager1.client.rpc("decide_proposal_review", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: revisedProposal.versionId, p_expected_hash_hex: secondHash, p_decision: "approved", p_reason: "", p_approval_note: "", p_request_key: randomUUID() });
assert.ok(oldReviewerDecision.error, "prior reviewer cannot decide after reassignment");
const approvedKey = randomUUID();
const approved = await manager2.client.rpc("decide_proposal_review", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: revisedProposal.versionId, p_expected_hash_hex: secondHash, p_decision: "approved", p_reason: "", p_approval_note: "Synthetic review approved.", p_request_key: approvedKey });
assert.ifError(approved.error); assert.equal(approved.data[0].proposal_status, "approved");
const approvalReplay = await manager2.client.rpc("decide_proposal_review", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: revisedProposal.versionId, p_expected_hash_hex: secondHash, p_decision: "approved", p_reason: "", p_approval_note: "Synthetic review approved.", p_request_key: approvedKey });
assert.ifError(approvalReplay.error); assert.equal(approvalReplay.data[0].idempotent, true);
const detail = await readySnapshot(manager2, orgId, revisedProposal, revisedProposal.versionId);
assert.equal(detail.proposal.status, "approved"); assert.equal(detail.version.snapshotHash, secondHash);

const earlyExport = await owner.client.rpc("create_proposal_pdf_export", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: revisedProposal.versionId, p_request_key: randomUUID() });
assert.ifError(earlyExport.error); assert.equal(earlyExport.data.status, "queued");
const exportKey = randomUUID();
const [exportA, exportB] = await Promise.all([
  owner.client.rpc("create_proposal_pdf_export", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: revisedProposal.versionId, p_request_key: exportKey }),
  owner.client.rpc("create_proposal_pdf_export", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: revisedProposal.versionId, p_request_key: exportKey }),
]);
assert.ifError(exportA.error); assert.ifError(exportB.error); assert.equal(exportA.data.operationId, exportB.data.operationId, "concurrent identical exports reuse one durable operation");
const exportOperationId = exportA.data.operationId;
const outbox = await admin.rpc("claim_generation_outbox", { p_limit: 100 });
assert.ifError(outbox.error);
const exportOutbox = outbox.data.find((row) => row.operation_id === exportOperationId);
assert.ok(exportOutbox); assert.equal(exportOutbox.event_kind, "proposal/pdf-export.requested");
assert.ifError((await admin.rpc("finish_generation_outbox", { p_outbox_id: exportOutbox.outbox_id, p_claim_id: exportOutbox.claim_id, p_sent: true })).error);
const initialClaimId = randomUUID();
const initialClaim = await admin.rpc("claim_generation_operation", { p_operation_id: exportOperationId, p_claim_id: initialClaimId });
assert.ifError(initialClaim.error);
assert.ok(initialClaim.data?.[0], `approved PDF worker claim should be available; status: ${JSON.stringify((await owner.client.rpc("get_proposal_pdf_export", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: revisedProposal.versionId })).data)}`);
const controlledFailure = await admin.rpc("finish_proposal_pdf_export", { p_operation_id: exportOperationId, p_claim_id: initialClaimId, p_outcome: "failed", p_error_code: "synthetic_renderer_failure", p_retryable: true });
assert.ifError(controlledFailure.error); assert.equal(controlledFailure.data, "failed");
const retry = await owner.client.rpc("retry_proposal_pdf_export", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_operation_id: exportOperationId });
assert.ifError(retry.error); assert.equal(retry.data.status, "queued", "explicit retry is available for an eligible synthetic renderer failure");
const duplicateRetry = await owner.client.rpc("retry_proposal_pdf_export", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_operation_id: exportOperationId });
assert.ok(duplicateRetry.error, "a queued export cannot be retried twice");
const retryOutbox = await admin.rpc("claim_generation_outbox", { p_limit: 100 });
assert.ifError(retryOutbox.error);
const retriedExportOutbox = retryOutbox.data.find((row) => row.operation_id === exportOperationId && row.event_kind === "proposal/pdf-export.requested");
assert.ok(retriedExportOutbox, "retry reuses the same durable outbox operation");
assert.ifError((await admin.rpc("finish_generation_outbox", { p_outbox_id: retriedExportOutbox.outbox_id, p_claim_id: retriedExportOutbox.claim_id, p_sent: true })).error);
const claimId = randomUUID();
assert.ok((await admin.rpc("claim_generation_operation", { p_operation_id: exportOperationId, p_claim_id: claimId })).data[0]);
const exportContext = await admin.rpc("load_approved_pdf_export_context", { p_operation_id: exportOperationId, p_claim_id: claimId });
assert.ifError(exportContext.error);
const pdf = await renderApprovedProposalPdf(exportContext.data.snapshot, secondHash, { approvedAt: exportContext.data.approvedAt, approvedBy: exportContext.data.approvedBy });
const samplePath = process.env.PHASE4_SAMPLE_PDF_PATH;
if (samplePath) {
  const sampleDirectory = resolve(dirname(samplePath));
  const sampleRoot = resolve(process.cwd(), ".tmp");
  assert.equal(sampleDirectory, sampleRoot, "sample PDF must stay in the disposable repository .tmp directory");
  assert.match(basename(samplePath), /^phase[45]-approved-synthetic-[0-9a-f-]+\.pdf$/);
  await writeFile(samplePath, pdf, { flag: "wx" });
}
const pdfHash = sha(pdf);
const workerResult = await runClaimedProposalPdfExport(admin, exportOperationId, claimId);
assert.equal(workerResult.state, "ready", "the actual server worker path renders, stores, verifies and settles the approved PDF");
assert.equal(workerResult.pdfSha256, pdfHash);
assert.match(workerResult.artifactId, /^[0-9a-f-]{36}$/i);
const artifactRecord = localSqlJson(`select row_to_json(a)::text from (select id,storage_path,pdf_sha256,byte_size,state from public.proposal_pdf_artifacts where id = '${workerResult.artifactId}') a;`);
assert.ok(artifactRecord); assert.equal(artifactRecord.state, "ready");
const storagePath = artifactRecord.storage_path;
const bucket = admin.storage.from("proposal-artifacts");
const stored = await bucket.download(storagePath);
assert.ifError(stored.error);
const storedPdf = Buffer.from(await stored.data.arrayBuffer()); assert.equal(sha(storedPdf), pdfHash);
const status = await owner.client.rpc("get_proposal_pdf_export", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: revisedProposal.versionId });
assert.ifError(status.error); assert.equal(status.data.status, "ready"); assert.equal(status.data.artifact.status, "ready");
const authorization = await owner.client.rpc("authorize_proposal_pdf_download", { p_org_id: orgId, p_artifact_id: workerResult.artifactId });
assert.ifError(authorization.error); assert.equal(authorization.data.pdfSha256, pdfHash);
const recorded = await owner.client.rpc("record_proposal_pdf_download", { p_org_id: orgId, p_artifact_id: workerResult.artifactId, p_pdf_sha256_hex: pdfHash, p_byte_size: pdf.byteLength });
assert.ifError(recorded.error); assert.equal(recorded.data, true);
assert.ok((await outsider.client.rpc("authorize_proposal_pdf_download", { p_org_id: orgId, p_artifact_id: workerResult.artifactId })).error, "other tenant cannot authorize the artifact");
assert.ok((await outsider.client.storage.from("proposal-artifacts").download(storagePath)).error, "Storage remains private to client roles");
const config = await admin.storage.getBucket("proposal-artifacts");
assert.ifError(config.error); assert.equal(config.data.public, false); assert.equal(config.data.file_size_limit, 20 * 1024 * 1024); assert.deepEqual(config.data.allowed_mime_types, ["application/pdf"]);

const gateAEnabled = process.env.PHASE5_GATE_A === "1";
if (gateAEnabled) {
assert.equal(process.env.PHASE5_APP_URL, "http://127.0.0.1:3002", "HTTP checks use only the isolated Phase 5 application runtime");
const downloadUrl = `${process.env.PHASE5_APP_URL}/api/organizations/${orgId}/proposals/${proposal.proposalId}/pdf/${workerResult.artifactId}`;
const ownerCookie = await httpCookieHeader(owner);
const ownerDownload = await fetch(downloadUrl, { headers: { cookie: ownerCookie } });
assert.equal(ownerDownload.status, 200, "authorized current approver-side workspace member downloads through the actual Next.js route");
assert.equal(ownerDownload.headers.get("content-type"), "application/pdf");
assert.match(ownerDownload.headers.get("content-disposition") ?? "", /attachment; filename="proposal-approved\.pdf"; filename\*=UTF-8''/);
assert.match(ownerDownload.headers.get("cache-control") ?? "", /private, no-store/);
assert.equal(ownerDownload.headers.get("x-content-type-options"), "nosniff");
const downloadedPdf = Buffer.from(await ownerDownload.arrayBuffer());
assert.equal(sha(downloadedPdf), pdfHash, "actual HTTP bytes match the private object's approved digest");
assert.ok(downloadedPdf.subarray(0, 5).toString("ascii") === "%PDF-");
const parsedHttpPdf = await getDocument({ data: new Uint8Array(downloadedPdf), disableFontFace: true, useSystemFonts: false }).promise;
let extractedHttpPdfText = "";
for (let pageNumber = 1; pageNumber <= parsedHttpPdf.numPages; pageNumber++) {
  const page = await parsedHttpPdf.getPage(pageNumber);
  const content = await page.getTextContent();
  extractedHttpPdfText += ` ${content.items.map((item) => "str" in item ? item.str : "").join(" ")}`;
}
const normalizedPdfText = extractedHttpPdfText.replace(/\s+/g, " ");
for (const section of detail.version.snapshot.sections) {
  if (section.key !== "investment") assert.ok(normalizedPdfText.includes(section.body.replace(/\s+/g, " ")), `downloaded PDF includes frozen ${section.key} text`);
}
assert.match(normalizedPdfText, /Pricing type: To be determined/);
assert.doesNotMatch(normalizedPdfText, /Synthetic internal warning|Internal review gap/);
const downloadAuditBeforeDenials = await admin.from("audit_events").select("id", { count: "exact", head: true }).eq("proposal_id", proposal.proposalId).eq("action", "proposal.pdf_download_served");
assert.ifError(downloadAuditBeforeDenials.error);
const anonymous = await fetch(downloadUrl);
assert.ok([401, 403, 404].includes(anonymous.status), "anonymous route access is denied without artifact bytes");
const wrongProposal = await fetch(`${process.env.PHASE5_APP_URL}/api/organizations/${orgId}/proposals/${randomUUID()}/pdf/${workerResult.artifactId}`, { headers: { cookie: ownerCookie } });
assert.equal(wrongProposal.status, 404, "artifact/proposal mismatch is hidden");
const wrongTenant = await fetch(`${process.env.PHASE5_APP_URL}/api/organizations/${outsiderOrg.data[0].organization_id}/proposals/${proposal.proposalId}/pdf/${workerResult.artifactId}`, { headers: { cookie: ownerCookie } });
assert.equal(wrongTenant.status, 404, "an authenticated user cannot cross workspace boundaries and the workspace's existence is hidden");
for (const [denied, label] of [[anonymous, "anonymous denial"], [wrongProposal, "proposal mismatch"], [wrongTenant, "cross-tenant denial"]]) await assertNoPdfBody(denied, label, [storagePath, pdfHash, proposal.proposalId]);
const invalidCookie = await fetch(downloadUrl, { headers: { cookie: "sb-127-auth-token=invalid" } });
assert.ok([401, 403, 404].includes(invalidCookie.status), "invalid authentication is rejected");
await assertNoPdfBody(invalidCookie, "invalid authentication response", [storagePath, pdfHash]);

const missingObject = await bucket.remove([storagePath]);
assert.ifError(missingObject.error);
const missingHttp = await fetch(downloadUrl, { headers: { cookie: ownerCookie } });
assert.equal(missingHttp.status, 503, "missing private object fails closed after authorization");
await assertNoPdfBody(missingHttp, "missing object response", [storagePath, pdfHash]);
const corrupted = await bucket.upload(storagePath, Buffer.from("not a PDF"), { contentType: "application/pdf", cacheControl: "private, no-store", upsert: false });
assert.ifError(corrupted.error);
const corruptHttp = await fetch(downloadUrl, { headers: { cookie: ownerCookie } });
assert.equal(corruptHttp.status, 503, "corrupt bytes are not served even when metadata still says ready");
await assertNoPdfBody(corruptHttp, "corrupt object response", [storagePath, pdfHash]);
assert.ifError((await bucket.remove([storagePath])).error);
assert.ifError((await bucket.upload(storagePath, pdf, { contentType: "application/pdf", cacheControl: "private, no-store", upsert: false })).error);
const downloadAuditAfterDenials = await admin.from("audit_events").select("id", { count: "exact", head: true }).eq("proposal_id", proposal.proposalId).eq("action", "proposal.pdf_download_served");
assert.ifError(downloadAuditAfterDenials.error);
assert.equal(downloadAuditAfterDenials.count, downloadAuditBeforeDenials.count, "missing/corrupt/denied requests append no successful-download audit");

const revisionAuditBefore = await admin.from("audit_events").select("id", { count: "exact", head: true }).eq("proposal_id", proposal.proposalId).eq("action", "proposal.pdf_download_served");
const newRevision = await owner.client.rpc("start_proposal_revision", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_expected_version_id: revisedProposal.versionId, p_expected_hash_hex: secondHash, p_request_key: randomUUID() });
assert.ifError(newRevision.error);
const historicalHttp = await fetch(downloadUrl, { headers: { cookie: ownerCookie } });
assert.equal(historicalHttp.status, 404, "the formerly current approved artifact is no longer downloadable after a new current draft revision");
await assertNoPdfBody(historicalHttp, "stale revision response", [storagePath, pdfHash]);
const revisionAuditAfter = await admin.from("audit_events").select("id", { count: "exact", head: true }).eq("proposal_id", proposal.proposalId).eq("action", "proposal.pdf_download_served");
assert.ifError(revisionAuditAfter.error); assert.equal(revisionAuditAfter.count, revisionAuditBefore.count, "stale historical URL creates no successful download audit");

const crashCase = await approveSyntheticProposal("Gate A crash recovery", manager1);
const crashOperationId = await createAndDispatchPdfExport(crashCase.proposal);
const crashClaimId = randomUUID();
assert.ok((await admin.rpc("claim_generation_operation", { p_operation_id: crashOperationId, p_claim_id: crashClaimId })).data[0]);
await assert.rejects(() => runClaimedProposalPdfExport(admin, crashOperationId, crashClaimId, { afterVerifiedUpload: () => { throw new PdfExportWorkerInterrupted(); } }), PdfExportWorkerInterrupted);
const interruptedOp = await admin.from("generation_operations").select("status,worker_claim_id").eq("id", crashOperationId).single();
assert.ifError(interruptedOp.error); assert.equal(interruptedOp.data.status, "running"); assert.equal(interruptedOp.data.worker_claim_id, crashClaimId);
const interruptedDetail = localSqlJson(`select row_to_json(d)::text from (select state,artifact_id from public.proposal_pdf_export_details where operation_id = '${crashOperationId}') d;`);
assert.ok(interruptedDetail); assert.equal(interruptedDetail.state, "running"); assert.ok(interruptedDetail.artifact_id);
const crashArtifact = localSqlJson(`select row_to_json(a)::text from (select id,storage_path,pdf_sha256,byte_size,state from public.proposal_pdf_artifacts where id = '${interruptedDetail.artifact_id}') a;`);
assert.ok(crashArtifact); assert.equal(crashArtifact.state, "reserved", "the interrupted process left a reserved, non-ready artifact");
const uploadedBeforeRecovery = await bucket.download(crashArtifact.storage_path);
assert.ifError(uploadedBeforeRecovery.error);
const uploadedCrashBytes = Buffer.from(await uploadedBeforeRecovery.data.arrayBuffer());
assert.equal(uploadedCrashBytes.byteLength, crashArtifact.byte_size);
assert.equal(sha(uploadedCrashBytes), byteaHex(crashArtifact.pdf_sha256), "the verified uploaded effect actually exists before recovery");
const crashOperationSqlId = crashOperationId;
assert.match(crashOperationSqlId, /^[0-9a-f-]{36}$/i);
localSql(`update public.generation_operations set worker_claim_expires_at = clock_timestamp() - interval '1 minute' where id = '${crashOperationSqlId}' and status = 'running' and worker_claim_id = '${crashClaimId}';`);
const recoveryClaimId = randomUUID();
const recoveryClaim = await admin.rpc("claim_generation_operation", { p_operation_id: crashOperationId, p_claim_id: recoveryClaimId });
assert.ifError(recoveryClaim.error); assert.ok(recoveryClaim.data?.[0], "a fresh database-fenced worker reclaims the expired interrupted operation");
const crashRecovery = await runClaimedProposalPdfExport(admin, crashOperationId, recoveryClaimId);
assert.equal(crashRecovery.state, "ready", "replay verifies and reuses the exact reserved object then settles once");
assert.equal(crashRecovery.pdfSha256, byteaHex(crashArtifact.pdf_sha256));
const staleSettlement = await admin.rpc("finish_proposal_pdf_export", { p_operation_id: crashOperationId, p_claim_id: crashClaimId, p_outcome: "failed", p_error_code: "stale_worker_test", p_retryable: false });
assert.ifError(staleSettlement.error); assert.equal(staleSettlement.data, "ready", "the stale pre-crash claim cannot change the ready result");
const crashArtifacts = localSqlJson(`select coalesce(json_agg(row_to_json(a)), '[]'::json)::text from (select id,state from public.proposal_pdf_artifacts where export_operation_id = '${crashOperationId}') a;`);
assert.equal(crashArtifacts.length, 1); assert.equal(crashArtifacts[0].state, "ready");
const crashReadyAudit = await admin.from("audit_events").select("id", { count: "exact", head: true }).eq("correlation_id", crashOperationId).eq("action", "proposal.pdf_export_ready");
assert.ifError(crashReadyAudit.error); assert.equal(crashReadyAudit.count, 1, "recovery creates one ready audit event and one ready artifact");

const settlementCase = await approveSyntheticProposal("Gate A settlement failure", manager2);
const settlementOperationId = await createAndDispatchPdfExport(settlementCase.proposal);
const settlementClaimId = randomUUID();
assert.ok((await admin.rpc("claim_generation_operation", { p_operation_id: settlementOperationId, p_claim_id: settlementClaimId })).data[0]);
let triggerInstalled = false;
let settlementResult;
try {
  settlementResult = await runClaimedProposalPdfExport(admin, settlementOperationId, settlementClaimId, {
    afterVerifiedUpload: () => {
      localSql("create or replace function public.phase5_test_reject_pdf_ready() returns trigger language plpgsql as $phase5$ begin if old.state = 'reserved' and new.state = 'ready' then raise exception 'synthetic_phase5_settlement_failure' using errcode = 'P0001'; end if; return new; end $phase5$; create trigger phase5_test_reject_pdf_ready before update of state on public.proposal_pdf_artifacts for each row execute function public.phase5_test_reject_pdf_ready();");
      triggerInstalled = true;
    },
  });
} finally {
  if (triggerInstalled) localSql("drop trigger if exists phase5_test_reject_pdf_ready on public.proposal_pdf_artifacts; drop function if exists public.phase5_test_reject_pdf_ready();");
}
assert.equal(settlementResult.state, "unknown", "a definite database settlement failure is persisted as recoverable unknown after the successful upload");
const unknownOperation = await admin.from("generation_operations").select("status,retryable").eq("id", settlementOperationId).single();
assert.ifError(unknownOperation.error); assert.equal(unknownOperation.data.status, "unknown"); assert.equal(unknownOperation.data.retryable, true);
const unknownDetail = localSqlJson(`select row_to_json(d)::text from (select state,artifact_id,retryable from public.proposal_pdf_export_details where operation_id = '${settlementOperationId}') d;`);
assert.ok(unknownDetail); assert.equal(unknownDetail.state, "unknown"); assert.equal(unknownDetail.retryable, true);
const preservedReservation = localSqlJson(`select row_to_json(a)::text from (select id,storage_path,state from public.proposal_pdf_artifacts where id = '${unknownDetail.artifact_id}') a;`);
assert.ok(preservedReservation); assert.equal(preservedReservation.state, "reserved", "failed ready transaction rolls back without a false ready artifact");
assert.ifError((await bucket.download(preservedReservation.storage_path)).error);
const recoveryIntent = await owner.client.rpc("retry_proposal_pdf_export", { p_org_id: orgId, p_proposal_id: settlementCase.proposal.proposalId, p_operation_id: settlementOperationId });
assert.ifError(recoveryIntent.error); assert.equal(recoveryIntent.data.status, "queued");
const recoveryOutbox = await admin.rpc("claim_generation_outbox", { p_limit: 100 });
assert.ifError(recoveryOutbox.error);
const settlementOutbox = recoveryOutbox.data.find((row) => row.operation_id === settlementOperationId && row.event_kind === "proposal/pdf-export.requested");
assert.ok(settlementOutbox); assert.ifError((await admin.rpc("finish_generation_outbox", { p_outbox_id: settlementOutbox.outbox_id, p_claim_id: settlementOutbox.claim_id, p_sent: true })).error);
const settlementRecoveryClaim = randomUUID();
assert.ok((await admin.rpc("claim_generation_operation", { p_operation_id: settlementOperationId, p_claim_id: settlementRecoveryClaim })).data[0]);
const settlementRecovery = await runClaimedProposalPdfExport(admin, settlementOperationId, settlementRecoveryClaim);
assert.equal(settlementRecovery.state, "ready");
const settlementArtifacts = localSqlJson(`select coalesce(json_agg(row_to_json(a)), '[]'::json)::text from (select id,state from public.proposal_pdf_artifacts where export_operation_id = '${settlementOperationId}') a;`);
assert.equal(settlementArtifacts.length, 1); assert.equal(settlementArtifacts[0].state, "ready");
assert.equal((await owner.client.rpc("get_proposal_pdf_export", { p_org_id: orgId, p_proposal_id: settlementCase.proposal.proposalId, p_version_id: settlementCase.proposal.versionId })).data.status, "ready");
const revokedResult = await owner.client.rpc("update_member_access", { p_org_id: orgId, p_user_id: manager1.user.id, p_new_role: null, p_new_status: "deactivated" });
assert.ifError(revokedResult.error);
const revokedHttp = await fetch(downloadUrl, { headers: { cookie: await httpCookieHeader(manager1) } });
assert.equal(revokedHttp.status, 404, "an authenticated but deactivated member cannot reuse a previously valid artifact URL and the workspace is hidden");
await assertNoPdfBody(revokedHttp, "revoked membership response", [storagePath, pdfHash]);
}

if (gateAEnabled) {
  const ownerCookie = await httpCookieHeader(owner);
  const origin = { cookie: ownerCookie, origin: process.env.PHASE5_APP_URL };
  const emailCase = await approveEmailSyntheticProposal("Phase 5 mock email release", manager2);
  const emailPdf = await createReadyApprovedPdf(emailCase.proposal);
  const deliveryUrl = `${process.env.PHASE5_APP_URL}/api/organizations/${orgId}/proposals/${emailCase.proposal.proposalId}/delivery`;
  const requestKey = randomUUID();
  const requestBody = { versionId: emailCase.proposal.versionId, artifactId: emailPdf.artifactId, requestKey, confirmed: true };
  const firstIntentResponse = await fetch(deliveryUrl, { method: "POST", headers: { ...origin, "content-type": "application/json" }, body: JSON.stringify(requestBody) });
  assert.equal(firstIntentResponse.status, 202, "current approved version with confirmed frozen recipient and exact PDF can create a delivery intent");
  const firstIntent = await firstIntentResponse.json();
  assert.equal(firstIntent.status, "queued"); assert.equal(firstIntent.channel, "email"); assert.equal(firstIntent.idempotent, false);
  const duplicateIntentResponse = await fetch(deliveryUrl, { method: "POST", headers: { ...origin, "content-type": "application/json" }, body: JSON.stringify(requestBody) });
  const duplicateIntent = await duplicateIntentResponse.json();
  assert.equal(duplicateIntentResponse.status, 202, `identical delivery request is idempotent: ${JSON.stringify(duplicateIntent)}`); assert.equal(duplicateIntent.operationId, firstIntent.operationId); assert.equal(duplicateIntent.idempotent, true);
  assert.ok((await owner.client.from("proposal_delivery_operations").select("id").eq("id", firstIntent.operationId)).error, "browser role cannot directly read internal delivery operations");
  const blockedReleaseRevision = await owner.client.rpc("start_proposal_revision", { p_org_id: orgId, p_proposal_id: emailCase.proposal.proposalId,
    p_expected_version_id: emailCase.proposal.versionId, p_expected_hash_hex: emailCase.hash, p_request_key: randomUUID() });
  assert.ok(blockedReleaseRevision.error, "unresolved email intent blocks revision until delivery outcome is known");

  // The real local Inngest dispatcher sends an ID-only event to the local Dev Server.
  const dispatched = await dispatchProposalDeliveryOutbox();
  assert.ok(dispatched.sent >= 1, "delivery outbox dispatch reaches the local Inngest Dev Server");
  let acceptedPreview = null;
  for (let attempt = 0; attempt < 40; attempt++) {
    const result = await owner.client.rpc("get_proposal_delivery_preview", { p_org_id: orgId, p_proposal_id: emailCase.proposal.proposalId, p_version_id: emailCase.proposal.versionId, p_artifact_id: emailPdf.artifactId });
    assert.ifError(result.error);
    acceptedPreview = result.data;
    if (acceptedPreview.latestDelivery?.status === "accepted") break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.equal(acceptedPreview.latestDelivery.status, "accepted"); assert.equal(acceptedPreview.latestDelivery.synthetic, true);
  assert.equal(acceptedPreview.proposalStatus, "released", "mock provider acceptance is explicitly synthetic and moves only the approved version to released");
  const replayedIntentResponse = await fetch(deliveryUrl, { method: "POST", headers: { ...origin, "content-type": "application/json" }, body: JSON.stringify(requestBody) });
  const replayedIntent = await replayedIntentResponse.json();
  assert.equal(replayedIntentResponse.status, 202); assert.equal(replayedIntent.operationId, firstIntent.operationId); assert.equal(replayedIntent.idempotent, true);
  const releasedPdfResponse = await fetch(`${process.env.PHASE5_APP_URL}/api/organizations/${orgId}/proposals/${emailCase.proposal.proposalId}/pdf/${emailPdf.artifactId}`, { headers: { cookie: ownerCookie } });
  assert.equal(releasedPdfResponse.status, 200, "current released version retains authorized download for the exact approved PDF");
  assert.equal(sha(Buffer.from(await releasedPdfResponse.arrayBuffer())), emailPdf.pdfSha256);

  const unknownCase = await approveEmailSyntheticProposal("Phase 5 unknown provider recovery", manager2);
  const unknownPdf = await createReadyApprovedPdf(unknownCase.proposal);
  const unknownKey = randomUUID();
  const unknownIntentResponse = await fetch(`${process.env.PHASE5_APP_URL}/api/organizations/${orgId}/proposals/${unknownCase.proposal.proposalId}/delivery`, {
    method: "POST", headers: { ...origin, "content-type": "application/json" }, body: JSON.stringify({ versionId: unknownCase.proposal.versionId, artifactId: unknownPdf.artifactId, requestKey: unknownKey, confirmed: true }),
  });
  assert.equal(unknownIntentResponse.status, 202);
  const unknownIntent = await unknownIntentResponse.json();
  const unknownOutbox = await admin.rpc("claim_proposal_delivery_outbox", { p_limit: 50 });
  assert.ifError(unknownOutbox.error);
  const unknownDispatchRow = unknownOutbox.data.find((row) => row.operation_id === unknownIntent.operationId);
  assert.ok(unknownDispatchRow);
  assert.equal((await admin.rpc("finish_proposal_delivery_outbox", { p_outbox_id: unknownDispatchRow.outbox_id, p_claim_id: unknownDispatchRow.claim_id, p_sent: true })).data, true);
  const unknownClaimId = randomUUID();
  const unknownClaim = await admin.rpc("claim_proposal_email_delivery", { p_operation_id: unknownIntent.operationId, p_claim_id: unknownClaimId });
  assert.ifError(unknownClaim.error); assert.equal(unknownClaim.data.state, "claimed");
  const unknownWorker = await runClaimedProposalEmailDelivery(admin, unknownIntent.operationId, unknownClaimId, unknownClaim.data, new MockProposalEmailProvider("unknown"));
  assert.equal(unknownWorker.state, "unknown", "unknown mock outcome is preserved as unknown and is not automatically retried");
  const unknownStatus = await owner.client.rpc("get_proposal_delivery_preview", { p_org_id: orgId, p_proposal_id: unknownCase.proposal.proposalId, p_version_id: unknownCase.proposal.versionId, p_artifact_id: unknownPdf.artifactId });
  assert.ifError(unknownStatus.error); assert.equal(unknownStatus.data.latestDelivery.status, "unknown"); assert.equal(unknownStatus.data.proposalStatus, "approved");
  assert.ok((await owner.client.rpc("retry_proposal_email_delivery", { p_org_id: orgId, p_proposal_id: unknownCase.proposal.proposalId, p_operation_id: unknownIntent.operationId })).error, "unknown provider outcome cannot use the safe retry path");
  assert.ok((await owner.client.rpc("start_proposal_revision", { p_org_id: orgId, p_proposal_id: unknownCase.proposal.proposalId, p_expected_version_id: unknownCase.proposal.versionId, p_expected_hash_hex: unknownCase.hash, p_request_key: randomUUID() })).error,
    "unknown email outcome blocks revision until a manager resolves it with explicit evidence");
  const resolution = await manager2.client.rpc("resolve_proposal_email_unknown", { p_org_id: orgId, p_proposal_id: unknownCase.proposal.proposalId, p_operation_id: unknownIntent.operationId,
    p_resolution: "no_effect", p_provider_message_id: null, p_reason: "Synthetic fixture confirms no provider acceptance was returned.", p_confirmed: true });
  assert.ifError(resolution.error); assert.equal(resolution.data.status, "failed"); assert.equal(resolution.data.retryable, true);
  const safeRetryResponse = await fetch(`${process.env.PHASE5_APP_URL}/api/organizations/${orgId}/proposals/${unknownCase.proposal.proposalId}/delivery/retry`, {
    method: "POST", headers: { ...origin, "content-type": "application/json" }, body: JSON.stringify({ operationId: unknownIntent.operationId }),
  });
  assert.equal(safeRetryResponse.status, 202, "explicit no-effect resolution makes a new attempt eligible for an authorized retry");
  const safeRetry = await safeRetryResponse.json(); assert.equal(safeRetry.status, "queued");
  const retryDispatched = await dispatchProposalDeliveryOutbox();
  assert.ok(retryDispatched.sent >= 1);
  let retriedPreview = null;
  for (let attempt = 0; attempt < 40; attempt++) {
    const result = await owner.client.rpc("get_proposal_delivery_preview", { p_org_id: orgId, p_proposal_id: unknownCase.proposal.proposalId, p_version_id: unknownCase.proposal.versionId, p_artifact_id: unknownPdf.artifactId });
    assert.ifError(result.error); retriedPreview = result.data;
    if (retriedPreview.latestDelivery?.status === "accepted") break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.equal(retriedPreview.latestDelivery.status, "accepted"); assert.equal(retriedPreview.proposalStatus, "released");

  const externalCase = await approveSyntheticProposal("Phase 5 external delivery record", manager2);
  const externalPdf = await createReadyApprovedPdf(externalCase.proposal);
  const externalKey = randomUUID();
  const externalBody = { versionId: externalCase.proposal.versionId, artifactId: externalPdf.artifactId, requestKey: externalKey,
    method: "secure_portal", reportedAt: "2026-12-31T09:00:00.000Z", reason: "Owner confirmed upload in the synthetic secure portal.", note: "Synthetic test record.", confirmed: true };
  const externalResponse = await fetch(`${process.env.PHASE5_APP_URL}/api/organizations/${orgId}/proposals/${externalCase.proposal.proposalId}/delivery`, {
    method: "PUT", headers: { ...origin, "content-type": "application/json" }, body: JSON.stringify(externalBody),
  });
  assert.equal(externalResponse.status, 200);
  const externalResult = await externalResponse.json(); assert.equal(externalResult.status, "external_recorded"); assert.equal(externalResult.proposalStatus, "released");
  const externalReplay = await fetch(`${process.env.PHASE5_APP_URL}/api/organizations/${orgId}/proposals/${externalCase.proposal.proposalId}/delivery`, {
    method: "PUT", headers: { ...origin, "content-type": "application/json" }, body: JSON.stringify(externalBody),
  });
  const externalReplayData = await externalReplay.json();
  assert.equal(externalReplay.status, 200); assert.equal(externalReplayData.operationId, externalResult.operationId); assert.equal(externalReplayData.idempotent, true);
  const externalRevised = await owner.client.rpc("start_proposal_revision", { p_org_id: orgId, p_proposal_id: externalCase.proposal.proposalId, p_expected_version_id: externalCase.proposal.versionId, p_expected_hash_hex: externalCase.hash, p_request_key: randomUUID() });
  assert.ifError(externalRevised.error); assert.equal(externalRevised.data[0].version_no, 2, "a released proposal can start a new version while retaining its immutable release history");
  const oldReleasedArtifact = await fetch(`${process.env.PHASE5_APP_URL}/api/organizations/${orgId}/proposals/${externalCase.proposal.proposalId}/pdf/${externalPdf.artifactId}`, { headers: { cookie: ownerCookie } });
  assert.equal(oldReleasedArtifact.status, 404, "the prior released PDF is no longer downloadable as the current proposal version");
  await assertNoPdfBody(oldReleasedArtifact, "superseded released PDF", [externalPdf.pdfSha256, externalPdf.artifactId]);

  const history = await owner.client.rpc("list_proposal_delivery_history", { p_org_id: orgId, p_proposal_id: emailCase.proposal.proposalId, p_limit: 20 });
  assert.ifError(history.error); assert.equal(history.data[0].status, "accepted");
  console.log("Phase 5 delivery integration passed: frozen recipient snapshot; exact private artifact verification; service-only durable intent; outbox dispatch through local Inngest; synthetic accepted release; idempotent request replay; unknown outcome without automatic retry; explicit manager resolution and safe retry; external-delivery record; released-version revision and stale artifact denial. No external email was sent.");
}

const history = await owner.client.rpc("list_proposal_version_history", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_limit: 10 });
assert.ifError(history.error); assert.deepEqual(history.data.map((row) => row.versionNo), [2, 1], "history lists submitted immutable versions; the active revision remains a draft");
assert.equal(history.data[0].artifact.status, "ready");
const audit = await owner.client.from("audit_events").select("action").eq("proposal_id", proposal.proposalId);
assert.ifError(audit.error);
for (const expected of ["proposal.submitted", "proposal.review_decided", "proposal.revision_started", "proposal.pdf_export_requested", "proposal.pdf_export_failed", "proposal.pdf_export_retry_requested", "proposal.pdf_export_ready", "proposal.pdf_download_served"]) assert.ok(audit.data.some((row) => row.action === expected), `audit includes ${expected}`);

console.log(gateAEnabled
  ? "Phase 4/5 Gate A synthetic integration: passed approval and revision integrity; actual PDF worker path; upload-before-crash recovery with expired claims and stale-worker denial; injected transactional settlement failure and safe same-object retry; authenticated Next.js download/headers/bytes; anonymous, invalid, cross-tenant, mismatched, revoked-member, stale-revision, missing-object and corrupt-object denial; exact download-audit behavior; private bucket constraints; and bounded immutable history."
  : "Phase 4 synthetic integration passed approval/revision, immutable snapshot, access-control, retry/outbox, actual worker rendering/storage/hash, tenant-denial, bucket-settings and history checks.");
console.log("Provider mode: mock only. No Claude API, external email, hosted Supabase, or Inngest Cloud was used.");
