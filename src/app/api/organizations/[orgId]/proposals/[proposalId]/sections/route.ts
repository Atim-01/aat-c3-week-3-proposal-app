import { createHash } from "node:crypto";
import { z } from "zod";
import { privateJson, readJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
import { NARRATIVE_KEYS } from "@/lib/ai/schema";

const inputSchema = z.object({
  versionId: z.string().uuid(), instanceId: z.string().uuid(), token: z.string().regex(/^[0-9a-f]{64}$/),
  fence: z.number().int().positive(), ownerEpoch: z.number().int().positive(), expectedRevision: z.number().int().nonnegative(),
  sectionKey: z.enum(NARRATIVE_KEYS), body: z.string().max(8000),
}).strict();

export async function PATCH(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  let raw: unknown;
  try { raw = await readJson(request); } catch { return privateJson({ error: "Section update is too large or invalid." }, 400); }
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) return privateJson({ error: "Section content is invalid." }, 400);
  const value = parsed.data;
  const { data, error } = await context.supabase.rpc("save_proposal_section", {
    p_org_id: orgId, p_proposal_id: proposalId, p_version_id: value.versionId,
    p_client_instance_id: value.instanceId, p_token_hash_hex: createHash("sha256").update(value.token).digest("hex"),
    p_fence: value.fence, p_owner_epoch: value.ownerEpoch, p_expected_revision: value.expectedRevision,
    p_section_key: value.sectionKey, p_body: value.body,
  });
  if (error) return privateJson({ error: error.code === "40001" ? "Draft revision changed. Load the latest saved content before editing." : "Section save was denied. Unsaved text is retained in this tab." }, error.code === "42501" ? 403 : 409);
  return privateJson({ revision: data });
}
