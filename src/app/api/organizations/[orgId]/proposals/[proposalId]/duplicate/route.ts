import { z } from "zod";
import { privateJson, readJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
import { duplicateProposalTitle } from "@/lib/proposals/duplicate";

const schema = z.object({ title: z.string().trim().min(2).max(180).optional() }).strict();

export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  let raw: unknown = {};
  try { raw = await readJson(request); } catch { return privateJson({ error: "The duplicate request is too large or invalid." }, 400); }
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) return privateJson({ error: "Enter a proposal title of at least two characters." }, 400);
  const { data: source } = await context.supabase.from("proposals").select("id,title").eq("org_id", orgId).eq("id", proposalId).maybeSingle();
  if (!source) return privateJson({ error: "Proposal unavailable." }, 404);
  const title = parsed.data.title ?? duplicateProposalTitle(source.title);
  const { data, error } = await context.supabase.rpc("duplicate_proposal_intake", {
    p_org_id: orgId,
    p_source_proposal_id: proposalId,
    p_title: title,
  });
  if (error || !data?.[0]) {
    if (error?.code === "42501") return privateJson({ error: "You cannot duplicate this proposal." }, 403);
    if (error?.code === "P0002") return privateJson({ error: "Proposal unavailable. Confirm the client is still active in this workspace." }, 404);
    return privateJson({ error: "The intake could not be duplicated into a new draft." }, 400);
  }
  return privateJson({ proposalId: data[0].proposal_id, versionId: data[0].version_id }, 201);
}
