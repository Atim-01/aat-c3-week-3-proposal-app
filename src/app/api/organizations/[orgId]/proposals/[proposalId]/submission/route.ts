import { createHash } from "node:crypto";
import { z } from "zod";
import { notifyWorkflowEvent } from "@/lib/notifications/dispatch";
import { privateJson, readJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
import { containsInstructions } from "@/lib/ai/untrusted-text";
import { attentionItems } from "@/lib/proposals/attention";
import { evidenceFromFiles, extractFromDraft } from "@/lib/proposals/commercial-apply";

const uuid = z.string().uuid();
const submitSchema = z.object({ versionId: uuid, expectedRevision: z.number().int().nonnegative(), ownerEpoch: z.number().int().positive(), instanceId: uuid, token: z.string().regex(/^[0-9a-f]{64}$/), fence: z.number().int().positive(), reviewerId: uuid, requestKey: uuid }).strict();
type Context = { params: Promise<{ orgId: string; proposalId: string }> };
type Supabase = Extract<Awaited<ReturnType<typeof verifiedWorkspace>>, { supabase: unknown }>["supabase"];

/** Price discrepancies must be corrected before review. Returns null when the saved draft could not be read. */
async function financialDiscrepancies(supabase: Supabase, orgId: string, proposalId: string, versionId: string) {
  const [{ data: version, error }, { data: files, error: filesError }] = await Promise.all([
    supabase.from("proposal_versions").select("intake,commercial,proposal_document,submitted_at").eq("org_id", orgId).eq("proposal_id", proposalId).eq("id", versionId).maybeSingle(),
    supabase.from("supporting_files").select("original_name,extracted_text,include_in_generation,state").eq("org_id", orgId).eq("proposal_id", proposalId).eq("version_id", versionId).order("created_at"),
  ]);
  if (error || filesError || !version) return null;
  if (version.submitted_at) return [];
  const { intake, commercial } = version;
  return attentionItems({ intake, commercial, sections: version.proposal_document?.sections ?? [], background: evidenceFromFiles(files).map((file) => file.text).filter((text) => !containsInstructions(text)), extractionConflicts: extractFromDraft({ intake, commercial, files }).conflicts })
    .filter((item) => item.required && item.action === "pricing").map((item) => ({ code: "financial_discrepancy", message: `${item.title}. ${item.detail}` }));
}

export async function GET(request: Request, { params }: Context) {
  const { orgId, proposalId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const versionId = new URL(request.url).searchParams.get("versionId");
  if (!versionId || !uuid.safeParse(versionId).success) return privateJson({ error: "A current proposal version is required." }, 400);
  const { data, error } = await workspace.supabase.rpc("get_proposal_submission_readiness", { p_org_id: orgId, p_proposal_id: proposalId, p_version_id: versionId });
  if (error) return privateJson({ error: "Submission readiness is unavailable for this proposal." }, error.code === "42501" ? 403 : 503);
  const discrepancies = await financialDiscrepancies(workspace.supabase, orgId, proposalId, versionId);
  if (!discrepancies) return privateJson({ error: "Submission readiness is unavailable for this proposal." }, 503);
  const readiness = data as { ready?: boolean; blockers?: unknown[] };
  return privateJson({ ...readiness, ready: Boolean(readiness.ready) && !discrepancies.length, blockers: [...(readiness.blockers ?? []), ...discrepancies] });
}

export async function POST(request: Request, { params }: Context) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const raw = await readJson(request).catch(() => null);
  const parsed = submitSchema.safeParse(raw);
  if (!parsed.success) return privateJson({ error: "Submission requires the current editing lease and an independent reviewer." }, 400);
  const value = parsed.data;
  const discrepancies = await financialDiscrepancies(workspace.supabase, orgId, proposalId, value.versionId);
  if (!discrepancies) return privateJson({ error: "Submission could not be completed. Refresh readiness and compare the latest revision." }, 409);
  if (discrepancies.length) return privateJson({ error: discrepancies[0]!.message }, 409);
  const { data, error } = await workspace.supabase.rpc("submit_proposal_for_review", {
    p_org_id: orgId, p_proposal_id: proposalId, p_version_id: value.versionId, p_expected_revision: value.expectedRevision,
    p_owner_epoch: value.ownerEpoch, p_client_instance_id: value.instanceId,
    p_token_hash_hex: createHash("sha256").update(value.token).digest("hex"), p_fence: value.fence,
    p_reviewer_id: value.reviewerId, p_request_key: value.requestKey,
  });
  if (error) return privateJson({ error: error.code === "42501" ? "Submission was denied. Verify your assigned owner status and current editing lease." : "Submission could not be completed. Refresh readiness and compare the latest revision." }, error.code === "42501" ? 403 : 409);
  await notifyWorkflowEvent(workspace.supabase, request, { orgId, eventKind: "proposal.submitted", resourceId: value.versionId });
  return privateJson({ submitted: true, result: data?.[0] ?? null });
}
