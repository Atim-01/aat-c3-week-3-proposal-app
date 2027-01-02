import { z } from "zod";
import { dispatchOutboxBatch } from "@/lib/inngest/outbox";
import { privateJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const input = z.object({ operationId: z.string().uuid() }).strict().safeParse(await request.json().catch(() => null));
  if (!input.success) return privateJson({ error: "Export operation is invalid." }, 400);
  const { data, error } = await workspace.supabase.rpc("retry_proposal_pdf_export", { p_org_id: orgId, p_proposal_id: proposalId, p_operation_id: input.data.operationId });
  if (error) return privateJson({ error: "This approved PDF export is not eligible for a safe retry." }, 409);
  try { await dispatchOutboxBatch(); } catch { /* The scheduled outbox dispatcher retries; the export stays queued. */ }
  return privateJson(data, 202);
}
