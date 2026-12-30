import { createHash } from "node:crypto";
import { z } from "zod";
import { privateJson, readJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";

const acceptSchema = z.object({
  versionId: z.string().uuid(), instanceId: z.string().uuid(), token: z.string().regex(/^[0-9a-f]{64}$/),
  fence: z.number().int().positive(), ownerEpoch: z.number().int().positive(), expectedRevision: z.number().int().nonnegative(),
}).strict();
type Params = { params: Promise<{ orgId: string; proposalId: string; candidateId: string }> };

export async function POST(request: Request, { params }: Params) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId, candidateId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  let raw: unknown;
  try { raw = await readJson(request); } catch { return privateJson({ error: "Candidate acceptance request is invalid." }, 400); }
  const parsed = acceptSchema.safeParse(raw);
  if (!parsed.success) return privateJson({ error: "Acquire the current edit lease before accepting a candidate." }, 400);
  const value = parsed.data;
  const { data, error } = await context.supabase.rpc("accept_generation_candidate", {
    p_org_id: orgId, p_proposal_id: proposalId, p_version_id: value.versionId, p_candidate_id: candidateId,
    p_client_instance_id: value.instanceId, p_token_hash_hex: createHash("sha256").update(value.token).digest("hex"),
    p_fence: value.fence, p_owner_epoch: value.ownerEpoch, p_expected_revision: value.expectedRevision,
  });
  if (error) return privateJson({ error: error.code === "42501" ? "Candidate acceptance requires the assigned owner and current edit lease." : "Candidate is stale or the draft revision changed. Compare with the current saved draft." }, error.code === "42501" ? 403 : 409);
  return privateJson({ accepted: true, revision: data });
}

export async function DELETE(request: Request, { params }: Params) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, candidateId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  const { data, error } = await context.supabase.rpc("discard_generation_candidate", { p_org_id: orgId, p_candidate_id: candidateId });
  if (error) return privateJson({ error: "Candidate could not be discarded." }, 403);
  return privateJson({ discarded: data });
}
