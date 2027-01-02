import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const url = process.env.LOCAL_SUPABASE_URL;
const anon = process.env.LOCAL_SUPABASE_ANON_KEY;
const service = process.env.LOCAL_SUPABASE_SECRET_KEY;
const mailpit = process.env.LOCAL_MAILPIT_URL;
assert.ok(url && anon && service && mailpit, "isolated local Supabase test environment required");
assert.equal(new URL(url).hostname, "127.0.0.1", "tests only target loopback Supabase");
assert.equal(new URL(url).port, "55431", "tests only target the owner local API on 55431");

const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha = (value) => createHash("sha256").update(value).digest("hex");

async function createVerified(label) {
  const email = `budget-${label}-${randomBytes(5).toString("hex")}@example.test`;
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
  const href = `${detail.HTML ?? ""} ${detail.Text ?? ""}`.match(/href="([^"]+)"/i)?.[1]?.replaceAll("&amp;", "&");
  assert.ok(href, "confirmation email has a link");
  const confirmation = await fetch(href, { redirect: "manual" });
  assert.ok(confirmation.status >= 300 && confirmation.status < 400);
  const signed = await client.auth.signInWithPassword({ email, password });
  assert.ifError(signed.error);
  return { client, email, user: signed.data.user };
}

async function invite(owner, orgId, user, role) {
  const token = randomBytes(32).toString("base64url");
  assert.ifError((await owner.client.rpc("create_invitation", { p_org_id: orgId, p_email: user.email, p_role: role, p_token_hash: sha(token) })).error);
  assert.ifError((await user.client.rpc("accept_invitation", { p_token: token })).error);
}

const intake = {
  company_name: "Synthetic Budget Co", client_name: "Test Contact", client_email: "contact@example.test",
  date_of_call: "", salesperson_name: "Synthetic Rep", client_needs_summary: "Reduce repeated intake handling.",
  project_scope: "Review and document the current intake workflow.", goals_and_objectives: "Reduce manual handoffs.",
  recommended_services: "Workflow assessment and documented recommendations.", proposed_timeline: "TBD", estimated_pricing: "TBD",
};

async function makeProposal(user, orgId) {
  const createdClient = await user.client.rpc("create_client", {
    p_org_id: orgId, p_company_name: "Synthetic Budget Co", p_contact_name: "Test Contact",
    p_contact_email: "contact@example.test", p_industry: "Synthetic services",
  });
  assert.ifError(createdClient.error);
  const created = await user.client.rpc("create_proposal", {
    p_org_id: orgId, p_client_id: createdClient.data, p_title: "Synthetic budget proposal", p_intake: intake,
    p_commercial: { kind: "tbd", currency: "USD", items: [] },
  });
  assert.ifError(created.error);
  return { proposalId: created.data[0].proposal_id, versionId: created.data[0].version_id };
}

async function acquire(user, orgId, proposal) {
  const token = randomBytes(32).toString("hex");
  const instanceId = randomUUID();
  const { data, error } = await user.client.rpc("acquire_draft_lease", {
    p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId,
    p_client_instance_id: instanceId, p_token_hash_hex: sha(token), p_takeover: false,
  });
  assert.ifError(error);
  assert.ok(data?.[0]?.acquired, "sales rep acquired the editing lease");
  return { ...data[0], instanceId, token, version_id: proposal.versionId };
}

async function queue(user, orgId, proposal, lease) {
  const fingerprint = createHash("sha256").update(JSON.stringify({
    kind: "generate_full", sectionKey: null, editorialInstruction: "", versionId: lease.version_id,
    ownerEpoch: Number(lease.owner_epoch), expectedRevision: Number(lease.revision),
  })).digest("hex");
  return user.client.rpc("create_generation_operation", {
    p_org_id: orgId, p_proposal_id: proposal.proposalId, p_version_id: proposal.versionId,
    p_kind: "generate_full", p_section_key: null, p_client_instance_id: lease.instanceId,
    p_token_hash_hex: sha(lease.token), p_fence: lease.fence, p_owner_epoch: lease.owner_epoch,
    p_expected_revision: lease.revision, p_request_key: randomUUID(), p_request_fingerprint: fingerprint,
    p_editorial_instruction: "",
  });
}

async function releaseQueued(operationId) {
  const claimId = randomUUID();
  const claimed = await admin.rpc("claim_generation_operation", { p_operation_id: operationId, p_claim_id: claimId });
  assert.ifError(claimed.error);
  if (!claimed.data?.[0]) return;
  const finished = await admin.rpc("finish_generation_operation", {
    p_operation_id: operationId, p_claim_id: claimId, p_outcome: "failed", p_document: null,
    p_gaps: [], p_warnings: [], p_model_id: "not-called", p_input_tokens: 0, p_output_tokens: 0, p_estimate_micros: "0",
    p_error_code: "synthetic_pre_provider_cleanup",
  });
  assert.ifError(finished.error);
}

const originalProject = (await admin.from("project_ai_budget").select("generation_enabled,provider_mode,cap_micros,max_operation_micros,reserved_micros,committed_micros").single()).data;
assert.ok(originalProject, "project budget row is readable to the local service role");
assert.equal(originalProject.provider_mode, "mock", "owner local stack must stay in mock mode except during this isolated reservation check");
assert.equal(Number(originalProject.reserved_micros), 0, "owner local stack has no outstanding project reservation");

let queuedOperationId = null;
try {
  const owner = await createVerified("owner");
  const salesRep = await createVerified("rep");
  const created = await owner.client.rpc("create_organization", { p_display_name: `Budget ${randomBytes(3).toString("hex")}` });
  assert.ifError(created.error);
  const orgId = created.data[0].organization_id;
  await invite(owner, orgId, salesRep, "sales_rep");

  const seeded = await admin.from("organization_ai_budgets").select("generation_enabled,monthly_cap_micros,max_operation_micros,reserved_micros,committed_micros").eq("org_id", orgId).single();
  assert.ifError(seeded.error);
  assert.equal(seeded.data.generation_enabled, true);
  assert.equal(Number(seeded.data.max_operation_micros), Number(originalProject.max_operation_micros), "new workspaces inherit the configured project per-operation reservation");

  assert.ifError((await admin.rpc("configure_project_ai_budget", {
    p_enabled: true, p_provider_mode: "anthropic", p_cap_micros: 5_000_000, p_max_operation_micros: 110_000,
  })).error);

  assert.ok((await salesRep.client.rpc("update_workspace_settings", {
    p_org_id: orgId, p_ai_enabled: true, p_ai_org_monthly_cap_usd: 5,
  })).error, "sales reps cannot change workspace budget settings");

  assert.ifError((await owner.client.rpc("update_workspace_settings", {
    p_org_id: orgId, p_ai_enabled: true, p_ai_org_monthly_cap_usd: 5,
  })).error);
  const configured = await admin.from("organization_ai_budgets").select("monthly_cap_micros,max_operation_micros,reserved_micros,committed_micros").eq("org_id", orgId).single();
  assert.ifError(configured.error);
  assert.equal(Number(configured.data.monthly_cap_micros), 5_000_000);
  assert.equal(Number(configured.data.max_operation_micros), 110_000, "saving a monthly cap copies the project per-operation reservation when the workspace value is unset");
  assert.equal(Number(configured.data.reserved_micros), 0);
  assert.equal(Number(configured.data.committed_micros), 0);

  const proposal = await makeProposal(salesRep, orgId);
  const lease = await acquire(salesRep, orgId, proposal);

  assert.ifError((await admin.from("organization_ai_budgets").update({ max_operation_micros: 0 }).eq("org_id", orgId)).error);
  const blocked = await queue(salesRep, orgId, proposal, lease);
  assert.equal(blocked.error?.code, "P0001", "unset workspace per-operation reservation still fails closed");
  assert.equal((await admin.from("generation_operations").select("id").eq("org_id", orgId)).data.length, 0, "failed budget validation records no generation operation");

  assert.ifError((await owner.client.rpc("update_workspace_settings", {
    p_org_id: orgId, p_ai_enabled: true, p_ai_org_monthly_cap_usd: 5,
  })).error);
  const restored = await admin.from("organization_ai_budgets").select("max_operation_micros").eq("org_id", orgId).single();
  assert.equal(Number(restored.data.max_operation_micros), 110_000);

  const queued = await queue(salesRep, orgId, proposal, lease);
  assert.ifError(queued.error);
  queuedOperationId = queued.data[0].operation_id;
  assert.equal(queued.data[0].status, "queued");
  const reserved = await admin.from("organization_ai_budgets").select("reserved_micros,monthly_cap_micros").eq("org_id", orgId).single();
  assert.equal(Number(reserved.data.reserved_micros), 110_000, "successful queue reserves the inherited per-operation amount");
  const projectReserved = await admin.from("project_ai_budget").select("reserved_micros,cap_micros").single();
  assert.equal(Number(projectReserved.data.reserved_micros), 110_000);
  assert.equal(Number(projectReserved.data.cap_micros), 5_000_000, "project cap is unchanged");

  await releaseQueued(queuedOperationId);
  queuedOperationId = null;
  assert.equal(Number((await admin.from("organization_ai_budgets").select("reserved_micros").eq("org_id", orgId).single()).data.reserved_micros), 0);
  assert.equal(Number((await admin.from("project_ai_budget").select("reserved_micros").single()).data.reserved_micros), 0);

  assert.ifError((await owner.client.rpc("configure_organization_ai_budget", {
    p_org_id: orgId, p_enabled: true, p_monthly_cap_micros: 50_000, p_max_operation_micros: 110_000,
    p_max_org_concurrency: 3, p_max_user_concurrency: 1,
  })).error);
  const exhausted = await queue(salesRep, orgId, proposal, lease);
  assert.equal(exhausted.error?.code, "P0001", "monthly cap still rejects a reservation that would exceed remaining budget");
} finally {
  if (queuedOperationId) {
    try { await releaseQueued(queuedOperationId); } catch { /* restore project budget even if cleanup fails */ }
  }
  await admin.rpc("configure_project_ai_budget", {
    p_enabled: originalProject.generation_enabled,
    p_provider_mode: originalProject.provider_mode,
    p_cap_micros: originalProject.cap_micros,
    p_max_operation_micros: originalProject.max_operation_micros,
  });
}

console.log("workspace operation budget inheritance passed");
