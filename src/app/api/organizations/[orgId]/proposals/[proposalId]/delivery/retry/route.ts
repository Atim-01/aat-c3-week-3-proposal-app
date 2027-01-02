import { z } from "zod";
import { dispatchProposalDeliveryOutbox } from "@/lib/inngest/outbox";
import { privateJson, readJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";

const schema = z.object({ operationId: z.string().uuid() }).strict();
export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const input = schema.safeParse(await readJson(request).catch(() => null));
  if (!input.success) return privateJson({ error: "Delivery operation is invalid." }, 400);
  const { data, error } = await workspace.supabase.rpc("retry_proposal_email_delivery", {
    p_org_id: orgId, p_proposal_id: proposalId, p_operation_id: input.data.operationId,
  });
  if (error) return privateJson({ error: "This email cannot be retried safely." }, 409);
  try { await dispatchProposalDeliveryOutbox(); } catch { /* The scheduled outbox dispatcher retries; the email stays queued. */ }
  return privateJson(data, 202);
}
