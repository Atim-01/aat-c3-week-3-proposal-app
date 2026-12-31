import { z } from "zod";
import { privateJson, readJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";

const schema = z.object({ operationId: z.string().uuid(), resolution: z.enum(["accepted", "no_effect"]), providerMessageId: z.string().max(140).optional().default(""), reason: z.string().trim().min(20).max(500), confirmed: z.literal(true) }).strict();
export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const input = schema.safeParse(await readJson(request).catch(() => null));
  if (!input.success) return privateJson({ error: "Delivery resolution requires explicit evidence." }, 400);
  const { data, error } = await workspace.supabase.rpc("resolve_proposal_email_unknown", {
    p_org_id: orgId, p_proposal_id: proposalId, p_operation_id: input.data.operationId,
    p_resolution: input.data.resolution, p_provider_message_id: input.data.providerMessageId || null,
    p_reason: input.data.reason, p_confirmed: input.data.confirmed,
  });
  if (error) return privateJson({ error: "The unresolved email outcome could not be safely resolved." }, 409);
  return privateJson(data);
}
