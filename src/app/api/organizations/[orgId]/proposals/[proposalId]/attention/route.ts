import { z } from "zod";
import { hashOpaque, sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
import { privateJson, readJson } from "@/lib/supabase/response";

const acknowledgeSchema = z.object({
  versionId: z.string().uuid(), instanceId: z.string().uuid(), token: z.string().regex(/^[0-9a-f]{64}$/),
  fence: z.number().int().positive(), ownerEpoch: z.number().int().positive(),
  warningId: z.string().regex(/^[A-Za-z0-9_:-]{1,120}$/), fingerprint: z.string().regex(/^[0-9a-f]{14}$/),
}).strict();

export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  const parsed = acknowledgeSchema.safeParse(await readJson(request).catch(() => null));
  if (!parsed.success) return privateJson({ error: "Editing access is required to update this warning." }, 400);
  const value = parsed.data;
  const { data, error } = await context.supabase.rpc("acknowledge_proposal_warning", {
    p_org_id: orgId, p_proposal_id: proposalId, p_version_id: value.versionId, p_client_instance_id: value.instanceId,
    p_token_hash_hex: hashOpaque(value.token), p_fence: value.fence, p_owner_epoch: value.ownerEpoch,
    p_warning_id: value.warningId, p_fingerprint: value.fingerprint,
  });
  if (error) return privateJson({ error: error.code === "42501" ? "Editing access is required to update this warning." : "The warning could not be updated. Try again." }, error.code === "42501" ? 403 : 409);
  return privateJson({ acknowledged: data ?? {} });
}
