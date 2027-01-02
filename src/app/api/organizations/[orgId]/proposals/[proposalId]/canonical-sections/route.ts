import { z } from "zod";
import { privateJson, readJson } from "@/lib/supabase/response";
import { hashOpaque, sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
import { evidenceFromFiles, sectionBodiesFromDraft } from "@/lib/proposals/commercial-apply";
import { keepReviewedBodies, parseRevisionContext } from "@/lib/proposals/section-review";

const inputSchema = z.object({
  versionId: z.string().uuid(), instanceId: z.string().uuid(), token: z.string().regex(/^[0-9a-f]{64}$/),
  fence: z.number().int().positive(), ownerEpoch: z.number().int().positive(), expectedRevision: z.number().int().nonnegative(),
}).strict();

export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  let raw: unknown;
  try { raw = await readJson(request); } catch { return privateJson({ error: "Canonical section refresh is invalid." }, 400); }
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) return privateJson({ error: "Acquire the current edit lease before refreshing pricing and terms." }, 400);
  const [{ data: version }, { data: files, error: filesError }] = await Promise.all([
    context.supabase.from("proposal_versions").select("id,intake,commercial,revision").eq("org_id", orgId).eq("proposal_id", proposalId).eq("id", parsed.data.versionId).maybeSingle(),
    context.supabase.from("supporting_files").select("original_name,extracted_text,include_in_generation,state").eq("org_id", orgId).eq("proposal_id", proposalId).eq("version_id", parsed.data.versionId).order("created_at"),
  ]);
  if (filesError) return privateJson({ error: "Supporting documents could not be read. Pricing and terms were not refreshed." }, 503);
  if (!version) return privateJson({ error: "Current draft version unavailable." }, 404);
  const draft = { intake: (version.intake ?? {}) as Record<string, unknown>, commercial: (version.commercial ?? {}) as Record<string, unknown> };
  let bodies = sectionBodiesFromDraft({ ...draft, files });
  const { data: revisionData, error: revisionError } = await context.supabase.rpc("get_section_revision_context", { p_org_id: orgId, p_proposal_id: proposalId, p_version_id: parsed.data.versionId });
  if (revisionError) return privateJson({ error: "Reviewed sections could not be checked. Pricing and terms were not refreshed." }, 503);
  const revision = parseRevisionContext(revisionData);
  if (revision) {
    const { data: previous } = await context.supabase.from("proposal_versions").select("intake,commercial,proposal_document").eq("org_id", orgId).eq("proposal_id", proposalId).eq("id", revision.previousVersionId).maybeSingle();
    if (!previous) return privateJson({ error: "Reviewed sections could not be checked. Pricing and terms were not refreshed." }, 503);
    bodies = keepReviewedBodies(bodies, draft, { intake: previous.intake ?? {}, commercial: previous.commercial ?? {}, sections: previous.proposal_document?.sections ?? [] }, evidenceFromFiles(files).length > 0);
  }
  const { data, error } = await context.supabase.rpc("refresh_canonical_proposal_sections", {
    p_org_id: orgId, p_proposal_id: proposalId, p_version_id: parsed.data.versionId,
    p_client_instance_id: parsed.data.instanceId, p_token_hash_hex: hashOpaque(parsed.data.token),
    p_fence: parsed.data.fence, p_owner_epoch: parsed.data.ownerEpoch, p_expected_revision: parsed.data.expectedRevision,
    p_timeline: bodies.timeline, p_investment: bodies.investment, p_terms: bodies.terms,
  });
  if (error) return privateJson({ error: error.code === "40001" ? "This draft changed. Reload before refreshing pricing and terms." : "Pricing and terms could not be refreshed." }, error.code === "42501" ? 403 : 409);
  return privateJson({ revision: data });
}
