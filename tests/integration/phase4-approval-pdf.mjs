import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { MockProposalProvider } from "../../src/lib/ai/provider.ts";
import { validateAndBuildCandidate } from "../../src/lib/ai/context.ts";
import { renderApprovedProposalPdf } from "../../src/lib/pdf/render-approved-proposal.ts";

const url = process.env.LOCAL_SUPABASE_URL;
const anon = process.env.LOCAL_SUPABASE_ANON_KEY;
const service = process.env.LOCAL_SUPABASE_SECRET_KEY;
assert.ok(url && anon && service, "isolated local Supabase settings are required");
assert.equal(new URL(url).hostname, "127.0.0.1", "Phase 4 integration only targets loopback Supabase");
assert.equal(new URL(url).port, "57141", "Phase 4 integration only targets the disposable replay project");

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
  assert.match(basename(samplePath), /^phase4-approved-synthetic-[0-9a-f-]+\.pdf$/);
  await writeFile(samplePath, pdf, { flag: "wx" });
}
const pdfHash = sha(pdf);
const reserved = await admin.rpc("reserve_proposal_pdf_artifact", { p_operation_id: exportOperationId, p_claim_id: claimId, p_pdf_sha256_hex: pdfHash, p_byte_size: pdf.byteLength });
assert.ifError(reserved.error);
const storagePath = reserved.data.storagePath;
const bucket = admin.storage.from("proposal-artifacts");
const upload = await bucket.upload(storagePath, pdf, { contentType: "application/pdf", cacheControl: "private, no-store", upsert: false });
assert.ifError(upload.error);
const stored = await bucket.download(storagePath);
assert.ifError(stored.error);
const storedPdf = Buffer.from(await stored.data.arrayBuffer()); assert.equal(sha(storedPdf), pdfHash);
const finished = await admin.rpc("finish_proposal_pdf_export", { p_operation_id: exportOperationId, p_claim_id: claimId, p_outcome: "ready", p_error_code: null, p_retryable: false });
assert.ifError(finished.error); assert.equal(finished.data, "ready");
const status = await owner.client.rpc("get_proposal_pdf_export", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: revisedProposal.versionId });
assert.ifError(status.error); assert.equal(status.data.status, "ready"); assert.equal(status.data.artifact.status, "ready");
const authorization = await owner.client.rpc("authorize_proposal_pdf_download", { p_org_id: orgId, p_artifact_id: reserved.data.artifactId });
assert.ifError(authorization.error); assert.equal(authorization.data.pdfSha256, pdfHash);
const recorded = await owner.client.rpc("record_proposal_pdf_download", { p_org_id: orgId, p_artifact_id: reserved.data.artifactId, p_pdf_sha256_hex: pdfHash, p_byte_size: pdf.byteLength });
assert.ifError(recorded.error); assert.equal(recorded.data, true);
assert.ok((await outsider.client.rpc("authorize_proposal_pdf_download", { p_org_id: orgId, p_artifact_id: reserved.data.artifactId })).error, "other tenant cannot authorize the artifact");
assert.ok((await outsider.client.storage.from("proposal-artifacts").download(storagePath)).error, "Storage remains private to client roles");
const config = await admin.storage.getBucket("proposal-artifacts");
assert.ifError(config.error); assert.equal(config.data.public, false); assert.equal(config.data.file_size_limit, 20 * 1024 * 1024); assert.deepEqual(config.data.allowed_mime_types, ["application/pdf"]);

const history = await owner.client.rpc("list_proposal_version_history", { p_org_id: orgId, p_proposal_id: proposal.proposalId, p_limit: 10 });
assert.ifError(history.error); assert.deepEqual(history.data.map((row) => row.versionNo), [2, 1]);
assert.equal(history.data[0].artifact.status, "ready");
const audit = await owner.client.from("audit_events").select("action").eq("proposal_id", proposal.proposalId);
assert.ifError(audit.error);
for (const expected of ["proposal.submitted", "proposal.review_decided", "proposal.revision_started", "proposal.pdf_export_requested", "proposal.pdf_export_failed", "proposal.pdf_export_retry_requested", "proposal.pdf_export_ready", "proposal.pdf_download_served"]) assert.ok(audit.data.some((row) => row.action === expected), `audit includes ${expected}`);

console.log("Phase 4 isolated synthetic integration: passed readiness and independent reviewer filtering; candidate and queued operation staling at submission; immutable canonical snapshot and digest; RLS/direct-write denial; concurrent single-winner decisions and idempotent/conflicting replay; admin/sales-rep/creator denial; revision lineage and canonical commercial preservation; reviewer reassignment; approval-only idempotent PDF operation; retryable failure, explicit single retry and outbox replay; scoped worker context; deterministic PDF render, private storage and byte-hash checks; authorized download audit; tenant denial; bucket settings; and bounded version history.");
console.log("Provider mode: mock only. No Claude API, external email, hosted Supabase, or Inngest Cloud was used.");
