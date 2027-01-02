import { z } from "zod";
import { privateJson, readJson } from "@/lib/supabase/response";
import { hashOpaque, sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
import { formatCanonicalInvestment, formatCanonicalTerms, formatCanonicalTimeline } from "@/lib/proposals/canonical-sections";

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
  const { data: version } = await context.supabase.from("proposal_versions").select("id,intake,commercial,revision").eq("org_id", orgId).eq("proposal_id", proposalId).eq("id", parsed.data.versionId).maybeSingle();
  if (!version) return privateJson({ error: "Current draft version unavailable." }, 404);
  const intake = (version.intake ?? {}) as Record<string, unknown>;
  const { data, error } = await context.supabase.rpc("refresh_canonical_proposal_sections", {
    p_org_id: orgId, p_proposal_id: proposalId, p_version_id: parsed.data.versionId,
    p_client_instance_id: parsed.data.instanceId, p_token_hash_hex: hashOpaque(parsed.data.token),
    p_fence: parsed.data.fence, p_owner_epoch: parsed.data.ownerEpoch, p_expected_revision: parsed.data.expectedRevision,
    p_timeline: formatCanonicalTimeline(String(intake.proposed_timeline ?? "")),
    p_investment: formatCanonicalInvestment(version.commercial, String(intake.estimated_pricing ?? "")),
    p_terms: formatCanonicalTerms(version.commercial),
  });
  if (error) return privateJson({ error: error.code === "40001" ? "This draft changed. Reload before refreshing pricing and terms." : "Pricing and terms could not be refreshed." }, error.code === "42501" ? 403 : 409);
  return privateJson({ revision: data });
}
