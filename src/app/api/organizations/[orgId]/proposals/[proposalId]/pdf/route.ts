import { z } from "zod";
import { dispatchOutboxBatch } from "@/lib/inngest/outbox";
import { privateJson, readJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";

const requestSchema = z.object({ versionId: z.string().uuid(), requestKey: z.string().uuid() }).strict();
export async function GET(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  const { orgId, proposalId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const versionId = new URL(request.url).searchParams.get("versionId");
  if (!versionId) return privateJson({ error: "Version is required." }, 400);
  const { data, error } = await workspace.supabase.rpc("get_proposal_pdf_export", { p_org_id: orgId, p_proposal_id: proposalId, p_version_id: versionId });
  if (error) return privateJson({ error: "PDF export status is unavailable." }, 403);
  return privateJson(data);
}
export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const parsed = requestSchema.safeParse(await readJson(request).catch(() => null));
  if (!parsed.success) return privateJson({ error: "Export request is invalid." }, 400);
  const { data, error } = await workspace.supabase.rpc("create_proposal_pdf_export", { p_org_id: orgId, p_proposal_id: proposalId, p_version_id: parsed.data.versionId, p_request_key: parsed.data.requestKey });
  if (error) return privateJson({ error: "Only the current approved proposal version can be exported." }, 403);
  try { await dispatchOutboxBatch(); } catch { /* The scheduled outbox dispatcher retries; the export stays queued. */ }
  return privateJson(data, 202);
}
