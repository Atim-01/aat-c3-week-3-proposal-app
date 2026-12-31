import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { MockProposalProvider } from "../../src/lib/ai/provider.ts";
import { fingerprintRequest, validateAndBuildCandidate } from "../../src/lib/ai/context.ts";

const url = process.env.LOCAL_SUPABASE_URL;
const anon = process.env.LOCAL_SUPABASE_ANON_KEY;
const service = process.env.LOCAL_SUPABASE_SECRET_KEY;
const mailpit = process.env.LOCAL_MAILPIT_URL;
assert.ok(url && anon && service && mailpit, "disposable local Supabase credentials and Mailpit are required");
assert.equal(new URL(url).hostname, "127.0.0.1", "tests only target loopback Supabase");
const safeProjectPorts = new Map([
  ["proposal-platform-phase3-replay-20261230", "57141"],
  ["proposal-platform-phase5-replay-20261231", "57341"],
]);
const configuredProjectId = process.env.LOCAL_SUPABASE_PROJECT_ID ?? "proposal-platform-phase3-replay-20261230";
assert.ok(safeProjectPorts.has(configuredProjectId), "tests only target an explicitly named disposable Phase 3 or Phase 5 project");
assert.equal(new URL(url).port, safeProjectPorts.get(configuredProjectId), "loopback port must match the explicitly named disposable project");

const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha = (value) => createHash("sha256").update(value).digest("hex");

async function account(label) {
  const email = `phase3-${label}-${randomBytes(5).toString("hex")}@example.test`;
  const password = `A-secure-${randomBytes(12).toString("hex")}-9Z`;
  const client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const signup = await client.auth.signUp({ email, password, options: { data: { full_name: `Synthetic Phase 3 ${label}` } } });
  assert.ifError(signup.error);
  let mail;
  for (let i = 0; i < 60 && !mail; i++) {
    const response = await fetch(`${mailpit}/api/v1/messages`);
    const inbox = await response.json();
    mail = inbox.messages?.find((item) => item.To?.some((recipient) => recipient.Address?.toLowerCase() === email));
    if (!mail) await wait(250);
  }
  assert.ok(mail, "confirmation email was captured by disposable Mailpit");
  const detail = await (await fetch(`${mailpit}/api/v1/message/${mail.ID}`)).json();
  const href = `${detail.HTML ?? ""} ${detail.Text ?? ""}`.match(/href="([^"]+)"/i)?.[1]?.replaceAll("&amp;", "&");
  assert.ok(href, "confirmation link exists in local email");
  const confirmation = await fetch(href, { redirect: "manual" });
  assert.ok(confirmation.status >= 300 && confirmation.status < 400, "local confirmation completed");
  const signed = await client.auth.signInWithPassword({ email, password });
  assert.ifError(signed.error);
  assert.ok(signed.data.session);
  return { client, email, password, user: signed.data.user };
}

async function secondSession(user) {
  const client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await client.auth.signInWithPassword({ email: user.email, password: user.password });
  assert.ifError(error);
  assert.equal(data.user.id, user.user.id);
  return { ...user, client };
}

async function orgFor(user, name) {
  const { data, error } = await user.client.rpc("create_organization", { p_display_name: `Synthetic ${name} ${randomBytes(3).toString("hex")}` });
  assert.ifError(error);
  return data[0].organization_id;
}

async function invite(owner, orgId, member, role) {
  const raw = randomBytes(32).toString("base64url");
  const created = await owner.client.rpc("create_invitation", { p_org_id: orgId, p_email: member.email, p_role: role, p_token_hash: sha(raw) });
  assert.ifError(created.error);
  assert.ifError((await member.client.rpc("accept_invitation", { p_token: raw })).error);
}

async function makeClient(user, orgId, label) {
  const { data, error } = await user.client.rpc("create_client", {
    p_org_id: orgId, p_company_name: `Synthetic ${label} Co`, p_contact_name: "Test Contact",
    p_contact_email: "contact@example.test", p_industry: "Synthetic services",
  });
  assert.ifError(error);
  return data;
}

const intake = {
  company_name: "Synthetic Northwind", client_name: "Synthetic Test Contact", client_email: "contact@example.test",
  date_of_call: "", salesperson_name: "Synthetic Owner", client_needs_summary: "Reduce repeated intake handling.",
  project_scope: "Review and document the current intake workflow.", goals_and_objectives: "Reduce manual handoffs.",
  recommended_services: "Workflow assessment and documented recommendations.", proposed_timeline: "TBD", estimated_pricing: "TBD",
};

async function makeProposal(user, orgId, label, proposalIntake = intake) {
  const clientId = await makeClient(user, orgId, label);
  const { data, error } = await user.client.rpc("create_proposal", {
    p_org_id: orgId, p_client_id: clientId, p_title: `Synthetic ${label} proposal`, p_intake: proposalIntake,
    p_commercial: { kind: "tbd", currency: "USD", items: [] },
  });
  assert.ifError(error);
  return { proposalId: data[0].proposal_id, versionId: data[0].version_id, clientId };
}

async function acquire(user, orgId, proposal, takeover = false, instanceId = randomUUID()) {
  const token = randomBytes(32).toString("hex");
  const { data, error } = await user.client.rpc("acquire_draft_lease", {
    p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId,
    p_client_instance_id: instanceId, p_token_hash_hex: sha(token), p_takeover: takeover,
  });
  assert.ifError(error);
  assert.ok(data?.[0]?.acquired, "synthetic owner acquired the editing lease");
  return { ...data[0], instanceId, token, version_id: proposal.versionId };
}

function requestFingerprint(kind, sectionKey, lease, instruction = "") {
  return fingerprintRequest({
    kind, sectionKey, editorialInstruction: instruction, versionId: lease.version_id,
    ownerEpoch: Number(lease.owner_epoch), expectedRevision: Number(lease.revision),
  });
}

async function queue(user, orgId, proposal, lease, kind = "generate_full", sectionKey = null, requestKey = randomUUID(), instruction = "") {
  const fingerprint = requestFingerprint(kind, sectionKey, lease, instruction);
  const result = await user.client.rpc("create_generation_operation", {
    p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId,
    p_kind: kind, p_section_key: sectionKey, p_client_instance_id: lease.instanceId,
    p_token_hash_hex: sha(lease.token), p_fence: lease.fence, p_owner_epoch: lease.owner_epoch,
    p_expected_revision: lease.revision, p_request_key: requestKey, p_request_fingerprint: fingerprint,
    p_editorial_instruction: instruction,
  });
  return { ...result, requestKey, fingerprint };
}

async function retryOutbox(operationId) {
  const first = await admin.rpc("claim_generation_outbox", { p_limit: 25 });
  assert.ifError(first.error);
  const row = first.data.find((item) => item.operation_id === operationId);
  assert.ok(row, "transactional outbox row can be claimed");
  const failed = await admin.rpc("finish_generation_outbox", {
    p_outbox_id: row.outbox_id, p_claim_id: row.claim_id, p_sent: false, p_error_code: "synthetic_dispatch_failure",
  });
  assert.ifError(failed.error);
  assert.equal(failed.data, true);
  await wait(2_100);
  const retry = await admin.rpc("claim_generation_outbox", { p_limit: 25 });
  assert.ifError(retry.error);
  const retried = retry.data.find((item) => item.operation_id === operationId);
  assert.ok(retried, "failed dispatch became due again after its bounded backoff");
  assert.notEqual(retried.claim_id, row.claim_id, "dispatch retry receives a fresh claim ID");
  const sent = await admin.rpc("finish_generation_outbox", { p_outbox_id: retried.outbox_id, p_claim_id: retried.claim_id, p_sent: true });
  assert.ifError(sent.error);
  assert.equal(sent.data, true);
}

async function runMockWorker(operationId) {
  const claimId = randomUUID();
  const claimed = await admin.rpc("claim_generation_operation", { p_operation_id: operationId, p_claim_id: claimId });
  assert.ifError(claimed.error);
  assert.ok(claimed.data?.[0], "worker receives an atomic database claim");
  const loaded = await admin.rpc("load_generation_context", { p_operation_id: operationId, p_claim_id: claimId });
  assert.ifError(loaded.error);
  const op = loaded.data;
  const context = op.context;
  const provider = new MockProposalProvider("valid");
  const started = await admin.rpc("mark_generation_provider_started", { p_operation_id: operationId, p_claim_id: claimId, p_model_id: "mock-proposal-v1" });
  assert.ifError(started.error);
  assert.equal(started.data, true);
  const result = await provider.generate({ context, kind: op.kind, sectionKey: op.sectionKey ?? undefined, editorialInstruction: op.editorialInstruction ?? "" });
  const candidate = validateAndBuildCandidate(result.raw, context, { kind: op.kind, sectionKey: op.sectionKey ?? undefined });
  const finished = await admin.rpc("finish_generation_operation", {
    p_operation_id: operationId, p_claim_id: claimId, p_outcome: "succeeded", p_document: candidate.document,
    p_gaps: candidate.gaps, p_warnings: candidate.warnings, p_model_id: result.modelId,
    p_input_tokens: result.inputTokens, p_output_tokens: result.outputTokens, p_estimate_micros: "0",
  });
  assert.ifError(finished.error);
  return { state: finished.data, candidate };
}

async function proposalDocument(user, proposal) {
  const { data, error } = await user.client.from("proposal_versions").select("revision,proposal_document")
    .eq("id", proposal.versionId).single();
  assert.ifError(error);
  return data;
}

async function activeOperation(user, id) {
  const { data, error } = await user.client.from("generation_operations").select("id,status,candidate_id")
    .eq("id", id).single();
  assert.ifError(error);
  return data;
}

const owner = await account("owner");
const rep = await account("salesperson");
const lateRevokedRep = await account("revoked-before-provider");
const outsider = await account("other-tenant");
const manager = await account("manager");
const orgId = await orgFor(owner, "Main");
await invite(owner, orgId, rep, "sales_rep");
await invite(owner, orgId, lateRevokedRep, "sales_rep");
await invite(owner, orgId, manager, "manager");
const outsiderOrgId = await orgFor(outsider, "Separate");
const proposal = await makeProposal(owner, orgId, "Workflow");
const lease = await acquire(owner, orgId, proposal);

// Full mock generation persists a separate candidate; idempotency never duplicates an operation/provider call.
const queued = await queue(owner, orgId, proposal, lease);
assert.ifError(queued.error);
const operationId = queued.data[0].operation_id;
const duplicate = await queue(owner, orgId, proposal, lease, "generate_full", null, queued.requestKey);
assert.ifError(duplicate.error);
assert.equal(duplicate.data[0].operation_id, operationId, "same idempotency key returns the same operation");
const sameFingerprint = await queue(owner, orgId, proposal, lease, "generate_full", null, randomUUID());
assert.ifError(sameFingerprint.error);
assert.equal(sameFingerprint.data[0].operation_id, operationId, "same valid request fingerprint reuses the pending operation");

assert.equal((await rep.client.from("generation_operations").select("id").eq("id", operationId)).data.length, 0,
  "same-workspace salesperson cannot read another owner’s generation operation");
assert.equal((await rep.client.from("generation_candidates").select("id").eq("proposal_id", proposal.proposalId)).data.length, 0,
  "same-workspace salesperson cannot read another owner’s candidate");
assert.equal((await outsider.client.from("generation_operations").select("id").eq("id", operationId)).data.length, 0,
  "other tenant cannot read operation rows");
assert.ok((await rep.client.from("generation_operations").insert({
  id: randomUUID(), org_id: orgId, proposal_id: proposal.proposalId, version_id: proposal.versionId,
  requested_by: rep.user.id, request_key: randomUUID(), request_fingerprint: sha("foreign"), context_fingerprint: sha("foreign"),
  base_revision: 0, owner_epoch: 1, provider_mode: "mock",
})).error, "direct operation writes are denied");
assert.ok((await rep.client.rpc("create_generation_operation", {
  p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId,
  p_kind: "generate_full", p_section_key: null, p_client_instance_id: randomUUID(), p_token_hash_hex: sha("wrong"),
  p_fence: lease.fence, p_owner_epoch: lease.owner_epoch, p_expected_revision: 0,
  p_request_key: randomUUID(), p_request_fingerprint: sha("unauthorized"), p_editorial_instruction: "",
})).error, "unassigned salesperson cannot initiate generation for another owner's proposal");

await retryOutbox(operationId);
assert.equal((await proposalDocument(owner, proposal)).revision, 0, "worker never applies its document automatically");
const generated = await runMockWorker(operationId);
assert.equal(generated.state, "pending", "successful mock operation leaves a reviewable candidate");
const operation = await activeOperation(owner, operationId);
assert.equal(operation.status, "succeeded");
assert.ok(operation.candidate_id);
const replay = await admin.rpc("claim_generation_operation", { p_operation_id: operationId, p_claim_id: randomUUID() });
assert.ifError(replay.error);
assert.equal(replay.data.length, 0, "worker/event replay cannot claim or generate twice");
assert.equal((await proposalDocument(owner, proposal)).revision, 0, "candidate content remains separate until explicit acceptance");
const accepted = await owner.client.rpc("accept_generation_candidate", {
  p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId,
  p_candidate_id: operation.candidate_id, p_client_instance_id: lease.instanceId, p_token_hash_hex: sha(lease.token),
  p_fence: lease.fence, p_owner_epoch: lease.owner_epoch, p_expected_revision: 0,
});
assert.ifError(accepted.error);
assert.equal(accepted.data, 1, "acceptance increments the draft revision exactly once");
const fullDocument = await proposalDocument(owner, proposal);
assert.equal(fullDocument.proposal_document.sections.length, 10, "full candidate has all ten stable sections");
assert.equal(fullDocument.proposal_document.schemaVersion, "proposal-v1");
const section = (document, key) => document.sections.find((item) => item.key === key);
const unchangedSection = await owner.client.rpc("save_proposal_section", {
  p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId,
  p_client_instance_id: lease.instanceId, p_token_hash_hex: sha(lease.token), p_fence: lease.fence,
  p_owner_epoch: lease.owner_epoch, p_expected_revision: 1, p_section_key: "executive_summary",
  p_body: section(fullDocument.proposal_document, "executive_summary").body,
});
assert.ifError(unchangedSection.error);
assert.equal(unchangedSection.data, 1, "an unchanged authorized section does not increment the draft revision");
const investmentBeforeSection = section(fullDocument.proposal_document, "investment");
const unrelatedBeforeSection = section(fullDocument.proposal_document, "scope");

// A selected-section candidate changes only that section, never canonical pricing or unrelated content.
const sectionLease = { ...lease, revision: 1 };
const sectionQueued = await queue(owner, orgId, proposal, sectionLease, "regenerate_section", "objectives", randomUUID(), "Use plain language.");
assert.ifError(sectionQueued.error);
const sectionOperation = sectionQueued.data[0].operation_id;
await retryOutbox(sectionOperation);
const sectionGenerated = await runMockWorker(sectionOperation);
assert.equal(sectionGenerated.state, "pending");
const sectionOperationRow = await activeOperation(owner, sectionOperation);
const beforeSectionAccept = await proposalDocument(owner, proposal);
const sectionAccept = await owner.client.rpc("accept_generation_candidate", {
  p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId,
  p_candidate_id: sectionOperationRow.candidate_id, p_client_instance_id: lease.instanceId,
  p_token_hash_hex: sha(lease.token), p_fence: lease.fence, p_owner_epoch: lease.owner_epoch, p_expected_revision: 1,
});
assert.ifError(sectionAccept.error);
assert.equal(sectionAccept.data, 2);
const afterSectionAccept = await proposalDocument(owner, proposal);
assert.notEqual(section(afterSectionAccept.proposal_document, "objectives").body, section(beforeSectionAccept.proposal_document, "objectives").body);
assert.deepEqual(section(afterSectionAccept.proposal_document, "investment"), investmentBeforeSection);
assert.deepEqual(section(afterSectionAccept.proposal_document, "scope"), unrelatedBeforeSection);

// Revision conflicts and stale lease fencing deny writes without overwriting the current document.
const staleBase = { ...lease, revision: 2 };
const conflictQueued = await queue(owner, orgId, proposal, staleBase);
assert.ifError(conflictQueued.error);
const conflictOperation = conflictQueued.data[0].operation_id;
await retryOutbox(conflictOperation);
const conflictGenerated = await runMockWorker(conflictOperation);
assert.equal(conflictGenerated.state, "pending");
const conflictRow = await activeOperation(owner, conflictOperation);
const manual = await owner.client.rpc("save_proposal_section", {
  p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId,
  p_client_instance_id: lease.instanceId, p_token_hash_hex: sha(lease.token), p_fence: lease.fence,
  p_owner_epoch: lease.owner_epoch, p_expected_revision: 2, p_section_key: "scope", p_body: "Newer synthetic scope edit.",
});
assert.ifError(manual.error);
assert.equal(manual.data, 3, "manual section save is lease and revision protected");
assert.ok((await owner.client.rpc("accept_generation_candidate", {
  p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId,
  p_candidate_id: conflictRow.candidate_id, p_client_instance_id: lease.instanceId, p_token_hash_hex: sha(lease.token),
  p_fence: lease.fence, p_owner_epoch: lease.owner_epoch, p_expected_revision: 3,
})).error, "candidate based on revision 2 cannot overwrite the committed revision 3");
const ownerTabB = await secondSession(owner);
const replacementLease = await acquire(ownerTabB, orgId, proposal, true);
assert.ok(replacementLease.fence > lease.fence, "explicit takeover advances the lease fence");
const oldLeaseResult = await owner.client.rpc("create_generation_operation", {
  p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId,
  p_kind: "generate_full", p_section_key: null, p_client_instance_id: lease.instanceId,
  p_token_hash_hex: sha(lease.token), p_fence: lease.fence, p_owner_epoch: lease.owner_epoch,
  p_expected_revision: 3, p_request_key: randomUUID(), p_request_fingerprint: sha("stale-revision"), p_editorial_instruction: "",
});
assert.ok(oldLeaseResult.error, "the old tab cannot start a write after explicit takeover advanced its fence");

// No generation for an entirely empty intake. This RPC is rejected before operation/outbox insertion.
const emptyProposal = await makeProposal(owner, orgId, "Empty", {
  company_name: "Synthetic Empty Co", client_name: "Synthetic Test Contact", client_email: "", date_of_call: "", salesperson_name: "", client_needs_summary: "",
  project_scope: "", goals_and_objectives: "", recommended_services: "", proposed_timeline: "", estimated_pricing: "",
});
const emptyLease = await acquire(owner, orgId, emptyProposal);
assert.ok((await queue(owner, orgId, emptyProposal, emptyLease)).error, "empty intake cannot start a generation operation");

// Reassignment and archive during generation stale queued work before any provider call.
const movedProposal = await makeProposal(owner, orgId, "Reassignment");
const movedLease = await acquire(owner, orgId, movedProposal);
const movedOperation = await queue(owner, orgId, movedProposal, movedLease);
assert.ifError(movedOperation.error);
const reassigned = await owner.client.rpc("reassign_draft_owner", { p_org_id: orgId, p_proposal_id: movedProposal.proposalId, p_new_owner_id: manager.user.id, p_reason: "Synthetic Phase 3 stale-operation test" });
assert.ifError(reassigned.error);
const staleClaim = await admin.rpc("claim_generation_operation", { p_operation_id: movedOperation.data[0].operation_id, p_claim_id: randomUUID() });
assert.ifError(staleClaim.error);
assert.equal(staleClaim.data.length, 0, "reassigned operation is denied before provider invocation");
assert.equal((await owner.client.from("generation_operations").select("status").eq("id", movedOperation.data[0].operation_id).single()).data.status, "stale");

const archivedProposal = await makeProposal(owner, orgId, "Archived");
const archivedLease = await acquire(owner, orgId, archivedProposal);
const archivedOperation = await queue(owner, orgId, archivedProposal, archivedLease);
assert.ifError(archivedOperation.error);
assert.ifError((await owner.client.rpc("archive_proposal", { p_org_id: orgId, p_proposal_id: archivedProposal.proposalId })).error);
const archivedClaim = await admin.rpc("claim_generation_operation", { p_operation_id: archivedOperation.data[0].operation_id, p_claim_id: randomUUID() });
assert.ifError(archivedClaim.error);
assert.equal(archivedClaim.data.length, 0, "archived proposal operation is denied before provider invocation");

// Database kill switch and exact budget checks stop Anthropic-mode requests before any provider call.
const projectOff = await admin.rpc("configure_project_ai_budget", { p_enabled: false, p_provider_mode: "mock", p_cap_micros: 0, p_max_operation_micros: 0 });
assert.ifError(projectOff.error);
const switchProposal = await makeProposal(owner, orgId, "Kill switch");
const switchLease = await acquire(owner, orgId, switchProposal);
const killSwitch = await queue(owner, orgId, switchProposal, switchLease);
assert.ok(killSwitch.error, "project kill switch rejects generation before worker/provider invocation");
assert.ifError((await admin.rpc("configure_project_ai_budget", { p_enabled: true, p_provider_mode: "mock", p_cap_micros: 0, p_max_operation_micros: 0 })).error);

const budgetProposal = await makeProposal(owner, orgId, "Budget exhaustion");
const budgetLease = await acquire(owner, orgId, budgetProposal);
assert.ifError((await owner.client.rpc("configure_organization_ai_budget", {
  p_org_id: orgId, p_enabled: true, p_monthly_cap_micros: 0, p_max_operation_micros: 1,
  p_max_org_concurrency: 3, p_max_user_concurrency: 1,
})).error);
assert.ifError((await admin.rpc("configure_project_ai_budget", { p_enabled: true, p_provider_mode: "anthropic", p_cap_micros: 1, p_max_operation_micros: 1 })).error);
const exhausted = await queue(owner, orgId, budgetProposal, budgetLease);
assert.ok(exhausted.error, "zero organization cap rejects Anthropic mode before a provider request");
// Two independently authorized users race for one exact project/org reservation.
assert.ifError((await owner.client.rpc("configure_organization_ai_budget", {
  p_org_id: orgId, p_enabled: true, p_monthly_cap_micros: 1, p_max_operation_micros: 1,
  p_max_org_concurrency: 5, p_max_user_concurrency: 2,
})).error);
assert.ifError((await admin.rpc("configure_project_ai_budget", { p_enabled: true, p_provider_mode: "anthropic", p_cap_micros: 1, p_max_operation_micros: 1 })).error);
const raceProposalOwner = await makeProposal(owner, orgId, "Budget race owner");
const raceLeaseOwner = await acquire(owner, orgId, raceProposalOwner);
const raceProposalManager = await makeProposal(manager, orgId, "Budget race manager");
const raceLeaseManager = await acquire(manager, orgId, raceProposalManager);
const budgetRace = await Promise.all([
  queue(owner, orgId, raceProposalOwner, raceLeaseOwner),
  queue(manager, orgId, raceProposalManager, raceLeaseManager),
]);
const budgetRaceWinners = budgetRace.filter((result) => !result.error);
assert.equal(budgetRaceWinners.length, 1, "concurrent authorized requests cannot reserve beyond project/org caps");
const raceOperationId = budgetRaceWinners[0].data[0].operation_id;
const raceClaimId = randomUUID();
assert.ok((await admin.rpc("claim_generation_operation", { p_operation_id: raceOperationId, p_claim_id: raceClaimId })).data[0]);
const raceFailure = await admin.rpc("finish_generation_operation", {
  p_operation_id: raceOperationId, p_claim_id: raceClaimId, p_outcome: "failed", p_document: null,
  p_gaps: [], p_warnings: [], p_model_id: "not-called", p_input_tokens: 0, p_output_tokens: 0, p_estimate_micros: "0",
  p_error_code: "synthetic_pre_provider_cleanup",
});
assert.ifError(raceFailure.error);
assert.equal(raceFailure.data, "failed");
assert.equal((await admin.from("project_ai_budget").select("reserved_micros").single()).data.reserved_micros, 0,
  "pre-provider failure releases the single project reservation");
assert.equal((await admin.from("organization_ai_budgets").select("reserved_micros").eq("org_id", orgId).single()).data.reserved_micros, 0,
  "pre-provider failure releases the organization reservation");
assert.ifError((await admin.rpc("configure_project_ai_budget", { p_enabled: true, p_provider_mode: "mock", p_cap_micros: 0, p_max_operation_micros: 0 })).error);

// E23: a worker may retain its separate result after the human lease expires. A reacquired matching lease may accept it.
const expiryProposal = await makeProposal(owner, orgId, "Lease expiry candidate");
const expiryLease = await acquire(owner, orgId, expiryProposal);
const expiryQueued = await queue(owner, orgId, expiryProposal, expiryLease);
assert.ifError(expiryQueued.error);
const expiryOperationId = expiryQueued.data[0].operation_id;
await retryOutbox(expiryOperationId);
const expiryClaimId = randomUUID();
const expiryClaim = await admin.rpc("claim_generation_operation", { p_operation_id: expiryOperationId, p_claim_id: expiryClaimId });
assert.ifError(expiryClaim.error);
assert.ok(expiryClaim.data[0]);
const expiryLoaded = await admin.rpc("load_generation_context", { p_operation_id: expiryOperationId, p_claim_id: expiryClaimId });
assert.ifError(expiryLoaded.error);
assert.equal((await admin.rpc("mark_generation_provider_started", { p_operation_id: expiryOperationId, p_claim_id: expiryClaimId, p_model_id: "mock-proposal-v1" })).data, true);
const expiredAt = new Date(Date.now() - 1_000).toISOString();
const acquiredAt = new Date(Date.now() - 60_000).toISOString();
assert.ifError((await admin.from("draft_edit_leases").update({ acquired_at: acquiredAt, renewed_at: acquiredAt, expires_at: expiredAt })
  .eq("org_id", orgId).eq("proposal_id", expiryProposal.proposalId).eq("version_id", expiryProposal.versionId)) .error);
const expiryContext = expiryLoaded.data.context;
const expiryResult = await new MockProposalProvider("valid").generate({ context: expiryContext, kind: "generate_full", editorialInstruction: "" });
const expiryCandidate = validateAndBuildCandidate(expiryResult.raw, expiryContext, { kind: "generate_full" });
const expiryFinished = await admin.rpc("finish_generation_operation", {
  p_operation_id: expiryOperationId, p_claim_id: expiryClaimId, p_outcome: "succeeded", p_document: expiryCandidate.document,
  p_gaps: expiryCandidate.gaps, p_warnings: expiryCandidate.warnings, p_model_id: expiryResult.modelId,
  p_input_tokens: expiryResult.inputTokens, p_output_tokens: expiryResult.outputTokens, p_estimate_micros: "0",
});
assert.ifError(expiryFinished.error);
assert.equal(expiryFinished.data, "pending", "lease expiry does not discard a separately stored candidate");
const reacquired = await acquire(owner, orgId, expiryProposal, false);
assert.ok(reacquired.fence > expiryLease.fence);
const expiryRow = await activeOperation(owner, expiryOperationId);
const expiryAccepted = await owner.client.rpc("accept_generation_candidate", {
  p_org_id: orgId, p_proposal_id: expiryProposal.proposalId, p_version_id: expiryProposal.versionId,
  p_candidate_id: expiryRow.candidate_id, p_client_instance_id: reacquired.instanceId, p_token_hash_hex: sha(reacquired.token),
  p_fence: reacquired.fence, p_owner_epoch: reacquired.owner_epoch, p_expected_revision: reacquired.revision,
});
assert.ifError(expiryAccepted.error);
assert.equal(expiryAccepted.data, 1, "same owner can accept after reacquiring when revision, owner epoch and context still match");

// Revocation after context load but before provider start must prevent disclosure to the provider.
const lateRevokedProposal = await makeProposal(lateRevokedRep, orgId, "Revoked before provider start");
const lateRevokedLease = await acquire(lateRevokedRep, orgId, lateRevokedProposal);
const lateRevokedQueued = await queue(lateRevokedRep, orgId, lateRevokedProposal, lateRevokedLease);
assert.ifError(lateRevokedQueued.error);
const lateRevokedOperationId = lateRevokedQueued.data[0].operation_id;
await retryOutbox(lateRevokedOperationId);
const lateRevokedClaimId = randomUUID();
assert.ok((await admin.rpc("claim_generation_operation", { p_operation_id: lateRevokedOperationId, p_claim_id: lateRevokedClaimId })).data[0]);
const lateRevokedContext = await admin.rpc("load_generation_context", { p_operation_id: lateRevokedOperationId, p_claim_id: lateRevokedClaimId });
assert.ifError(lateRevokedContext.error);
assert.ifError((await owner.client.rpc("update_member_access", { p_org_id: orgId, p_user_id: lateRevokedRep.user.id, p_new_role: null, p_new_status: "deactivated" })).error);
const deniedProviderStart = await admin.rpc("mark_generation_provider_started", { p_operation_id: lateRevokedOperationId, p_claim_id: lateRevokedClaimId, p_model_id: "mock-proposal-v1" });
assert.ifError(deniedProviderStart.error);
assert.equal(deniedProviderStart.data, false, "membership/context is rechecked immediately before provider invocation");
const lateRevokedStatus = await admin.from("generation_operations").select("status,provider_started_at,last_error_code").eq("id", lateRevokedOperationId).single();
assert.equal(lateRevokedStatus.data.status, "stale");
assert.equal(lateRevokedStatus.data.provider_started_at, null);
assert.equal(lateRevokedStatus.data.last_error_code, "authorization_or_context_changed_before_provider");

// Membership revoked after provider start yields a stale candidate without applying draft content.
const repProposal = await makeProposal(rep, orgId, "Revoked member");
const repLease = await acquire(rep, orgId, repProposal);
const repQueued = await queue(rep, orgId, repProposal, repLease);
assert.ifError(repQueued.error);
await retryOutbox(repQueued.data[0].operation_id);
const repClaimId = randomUUID();
assert.ok((await admin.rpc("claim_generation_operation", { p_operation_id: repQueued.data[0].operation_id, p_claim_id: repClaimId })).data[0]);
const repLoaded = await admin.rpc("load_generation_context", { p_operation_id: repQueued.data[0].operation_id, p_claim_id: repClaimId });
assert.ifError(repLoaded.error);
assert.equal((await admin.rpc("mark_generation_provider_started", { p_operation_id: repQueued.data[0].operation_id, p_claim_id: repClaimId, p_model_id: "mock-proposal-v1" })).data, true);
assert.ifError((await owner.client.rpc("update_member_access", { p_org_id: orgId, p_user_id: rep.user.id, p_new_role: null, p_new_status: "deactivated" })).error);
const repContext = repLoaded.data.context;
const repResult = await new MockProposalProvider("valid").generate({ context: repContext, kind: "generate_full", editorialInstruction: "" });
const repCandidate = validateAndBuildCandidate(repResult.raw, repContext, { kind: "generate_full" });
const revokedFinish = await admin.rpc("finish_generation_operation", {
  p_operation_id: repQueued.data[0].operation_id, p_claim_id: repClaimId, p_outcome: "succeeded", p_document: repCandidate.document,
  p_gaps: repCandidate.gaps, p_warnings: repCandidate.warnings, p_model_id: repResult.modelId,
  p_input_tokens: repResult.inputTokens, p_output_tokens: repResult.outputTokens, p_estimate_micros: "0",
});
assert.ifError(revokedFinish.error);
assert.equal(revokedFinish.data, "stale", "membership revocation invalidates a running candidate");

// Unknown provider outcome is terminal and replay does not issue another provider call.
const unknownProposal = await makeProposal(outsider, outsiderOrgId, "Unknown outcome");
const unknownLease = await acquire(outsider, outsiderOrgId, unknownProposal);
const unknownQueued = await queue(outsider, outsiderOrgId, unknownProposal, unknownLease);
assert.ifError(unknownQueued.error);
await retryOutbox(unknownQueued.data[0].operation_id);
const unknownClaimId = randomUUID();
assert.ok((await admin.rpc("claim_generation_operation", { p_operation_id: unknownQueued.data[0].operation_id, p_claim_id: unknownClaimId })).data[0]);
assert.equal((await admin.rpc("mark_generation_provider_started", { p_operation_id: unknownQueued.data[0].operation_id, p_claim_id: unknownClaimId, p_model_id: "mock-proposal-v1" })).data, true);
const unknown = await admin.rpc("finish_generation_operation", {
  p_operation_id: unknownQueued.data[0].operation_id, p_claim_id: unknownClaimId, p_outcome: "unknown", p_document: null,
  p_gaps: [], p_warnings: [], p_model_id: "mock-proposal-v1", p_input_tokens: 0, p_output_tokens: 0, p_estimate_micros: "0", p_error_code: "mock_timeout",
});
assert.ifError(unknown.error);
assert.equal(unknown.data, "unknown");
assert.equal((await admin.rpc("claim_generation_operation", { p_operation_id: unknownQueued.data[0].operation_id, p_claim_id: randomUUID() })).data.length, 0,
  "unknown provider outcome is not automatically retried");

// One queued operation per user and organization limits concurrent reservations even with mock output.
assert.ifError((await owner.client.rpc("configure_organization_ai_budget", {
  p_org_id: orgId, p_enabled: true, p_monthly_cap_micros: 0, p_max_operation_micros: 0,
  p_max_org_concurrency: 3, p_max_user_concurrency: 1,
})).error);
const concurrencyProposalA = await makeProposal(owner, orgId, "Concurrency A");
const concurrencyLeaseA = await acquire(owner, orgId, concurrencyProposalA);
const concurrencyA = await queue(owner, orgId, concurrencyProposalA, concurrencyLeaseA);
assert.ifError(concurrencyA.error);
const concurrencyProposalB = await makeProposal(owner, orgId, "Concurrency B");
const concurrencyLeaseB = await acquire(owner, orgId, concurrencyProposalB);
const concurrencyB = await queue(owner, orgId, concurrencyProposalB, concurrencyLeaseB);
assert.ok(concurrencyB.error, "configured user concurrency limit denies a second active request");

// Cross-tenant row visibility remains hidden after multiple candidate/operation records exist.
assert.equal((await outsider.client.from("generation_candidates").select("id").eq("org_id", orgId)).data.length, 0);
assert.equal((await outsider.client.from("generation_usage_ledger").select("id").eq("org_id", orgId)).data.length, 0);

console.log("Phase 3 disposable integration: passed full and section mock candidate acceptance, canonical-content preservation, no-op section save, manual save CAS, idempotency, outbox retry, worker replay, proposal-aware RLS, unauthorized initiation, reassignment/archive denial, E23 lease expiry recovery, membership revocation before and after provider start, unknown outcome, empty intake, budgets, kill switch, user concurrency, and simultaneous project/org budget reservation.");
console.log("Not covered by this integration harness: real Claude, actual Inngest HTTP signature verification, generated HTTP browser workflow, and Phase 2 file lifecycle regression. Real Claude remains unrun by policy.");
