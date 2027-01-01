import { createHash } from "node:crypto";
import { privateJson, readJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
import { fingerprintRequest } from "@/lib/ai/context";
import { GenerationRequestSchema } from "@/lib/ai/schema";
import { dispatchOutboxBatch } from "@/lib/inngest/outbox";

type Params = { params: Promise<{ orgId: string; proposalId: string }> };

export async function GET(_request: Request, { params }: Params) {
  const { orgId, proposalId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  const { data: proposal } = await context.supabase.from("proposals").select("id").eq("org_id", orgId).eq("id", proposalId).maybeSingle();
  if (!proposal) return privateJson({ error: "Proposal unavailable." }, 404);
  const [{ data: operations, error: operationError }, { data: candidates, error: candidateError }] = await Promise.all([
    context.supabase.from("generation_operations").select("id,kind,section_key,status,provider_mode,model_id,attempt_count,last_error_code,candidate_id,provider_started_at,created_at,completed_at,evidence_sources").eq("org_id", orgId).eq("proposal_id", proposalId).order("created_at", { ascending: false }).limit(20),
    context.supabase.from("generation_candidates").select("id,kind,section_key,state,document,gaps,warnings,model_id,input_tokens,output_tokens,base_revision,owner_epoch,context_fingerprint,created_at,evidence_sources").eq("org_id", orgId).eq("proposal_id", proposalId).order("created_at", { ascending: false }).limit(10),
  ]);
  if (operationError || candidateError) return privateJson({ error: "Generation history is unavailable." }, 503);
  return privateJson({ operations: operations ?? [], candidates: candidates ?? [] });
}

export async function POST(request: Request, { params }: Params) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  let raw: unknown;
  try { raw = await readJson(request); } catch { return privateJson({ error: "Generation request is too large or invalid." }, 400); }
  const parsed = GenerationRequestSchema.safeParse(raw);
  if (!parsed.success) return privateJson({ error: "Check the generation scope and active edit session." }, 400);
  const input = parsed.data;
  const requestFingerprint = fingerprintRequest({ kind: input.kind, sectionKey: input.sectionKey, editorialInstruction: input.editorialInstruction, versionId: input.versionId, ownerEpoch: input.ownerEpoch, expectedRevision: input.expectedRevision });
  const { data, error } = await context.supabase.rpc("create_generation_operation", {
    p_org_id: orgId, p_proposal_id: proposalId, p_version_id: input.versionId, p_kind: input.kind,
    p_section_key: input.sectionKey ?? null, p_client_instance_id: input.instanceId, p_token_hash_hex: createHash("sha256").update(input.token).digest("hex"),
    p_fence: input.fence, p_owner_epoch: input.ownerEpoch, p_expected_revision: input.expectedRevision,
    p_request_key: input.requestKey, p_request_fingerprint: requestFingerprint, p_editorial_instruction: input.editorialInstruction,
  });
  if (error || !data?.[0]) {
    const code = error?.code;
    const status = code === "42501" ? 403 : code === "40001" || code === "23505" ? 409 : code === "53300" ? 429 : code === "55000" || code === "P0001" ? 503 : 400;
    return privateJson({ error: code === "42501" ? "Generation requires the current assigned owner and editing lease." : code === "40001" ? "The saved draft revision changed. Refresh before generating." : code === "53300" ? "The workspace generation concurrency limit has been reached." : code === "P0001" ? "The configured AI budget is unavailable or exhausted." : "Generation could not be queued for this draft." }, status);
  }
  try { await dispatchOutboxBatch(); } catch { /* Durable outbox reconciliation will retry; the operation remains queued. */ }
  return privateJson({ operationId: data[0].operation_id, status: data[0].status, provider: data[0].provider_mode });
}

