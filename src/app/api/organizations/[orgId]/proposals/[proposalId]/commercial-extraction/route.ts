import { z } from "zod";
import { privateJson, readJson } from "@/lib/supabase/response";
import { hashOpaque, sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
import { autoAppliedCommercial, extractFromDraft } from "@/lib/proposals/commercial-apply";
import { commercialSectionsStale } from "@/lib/proposals/canonical-sections";

const applySchema = z.object({
  versionId: z.string().uuid(),
  instanceId: z.string().uuid(),
  token: z.string().regex(/^[0-9a-f]{64}$/),
  fence: z.number().int().positive(),
  ownerEpoch: z.number().int().positive(),
  expectedRevision: z.number().int().nonnegative(),
}).strict();

export async function GET(_request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  const { orgId, proposalId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  const { data: proposal } = await context.supabase.from("proposals").select("id,current_version_id").eq("org_id", orgId).eq("id", proposalId).maybeSingle();
  if (!proposal) return privateJson({ error: "Proposal unavailable." }, 404);
  const [{ data: version }, { data: files }] = await Promise.all([
    context.supabase.from("proposal_versions").select("id,intake,commercial,revision").eq("org_id", orgId).eq("proposal_id", proposalId).eq("id", proposal.current_version_id).maybeSingle(),
    context.supabase.from("supporting_files").select("original_name,extracted_text,include_in_generation,state").eq("org_id", orgId).eq("proposal_id", proposalId).eq("version_id", proposal.current_version_id).order("created_at"),
  ]);
  if (!version) return privateJson({ error: "Current draft version unavailable." }, 404);
  const intake = (version.intake ?? {}) as Record<string, unknown>;
  const commercial = (version.commercial ?? {}) as Record<string, unknown>;
  const extraction = extractFromDraft({ intake, commercial, files });
  return privateJson({ extraction, commercialKind: commercial.kind ?? "tbd", autoApply: extraction.autoApply && String(commercial.kind ?? "tbd") === "tbd" });
}

export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  let raw: unknown;
  try { raw = await readJson(request); } catch { return privateJson({ error: "Pricing could not be saved from the intake." }, 400); }
  const parsed = applySchema.safeParse(raw);
  if (!parsed.success) return privateJson({ error: "Acquire the current edit lease before saving pricing from the intake." }, 400);
  const [{ data: version }, { data: files }] = await Promise.all([
    context.supabase.from("proposal_versions").select("id,intake,commercial,revision,proposal_document").eq("org_id", orgId).eq("proposal_id", proposalId).eq("id", parsed.data.versionId).maybeSingle(),
    context.supabase.from("supporting_files").select("original_name,extracted_text,include_in_generation,state").eq("org_id", orgId).eq("proposal_id", proposalId).eq("version_id", parsed.data.versionId).order("created_at"),
  ]);
  if (!version) return privateJson({ error: "Current draft version unavailable." }, 404);
  const intake = (version.intake ?? {}) as Record<string, unknown>;
  const commercial = (version.commercial ?? {}) as Record<string, unknown>;
  const extraction = extractFromDraft({ intake, commercial, files });
  const applied = autoAppliedCommercial(commercial, extraction);
  if (!applied) {
    const sections = (version.proposal_document as { sections?: { key: string; body: string }[] } | null)?.sections;
    return privateJson({ extraction, commercial, revision: version.revision, applied: false, sectionsStale: commercialSectionsStale(commercial, sections) });
  }
  const { data, error } = await context.supabase.rpc("save_draft", {
    p_org_id: orgId, p_proposal_id: proposalId, p_version_id: parsed.data.versionId,
    p_client_instance_id: parsed.data.instanceId, p_token_hash_hex: hashOpaque(parsed.data.token),
    p_fence: parsed.data.fence, p_owner_epoch: parsed.data.ownerEpoch, p_expected_revision: parsed.data.expectedRevision,
    p_intake: intake, p_commercial: applied,
  });
  if (error) return privateJson({ error: error.code === "40001" ? "This draft changed. Reload before saving pricing from the intake." : "Pricing from the intake could not be saved." }, error.code === "42501" ? 403 : 409);
  return privateJson({ extraction, commercial: applied, revision: data, applied: true, savedAt: new Date().toISOString() });
}
