import { privateJson } from "@/lib/supabase/response";
import { verifiedWorkspace } from "@/lib/proposals/server";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const limit = Math.min(100, Math.max(1, Number(new URL(request.url).searchParams.get("limit") ?? 50)));
  const { data, error } = await workspace.supabase.rpc("list_assigned_proposal_reviews", { p_org_id: orgId, p_limit: limit, p_before: null });
  if (error) return privateJson({ error: "Assigned review queue is unavailable." }, 403);
  return privateJson({ reviews: data ?? [] });
}
