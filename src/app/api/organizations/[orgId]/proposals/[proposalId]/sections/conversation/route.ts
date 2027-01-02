import { z } from "zod";
import { privateJson, readJson } from "@/lib/supabase/response";
import { hashOpaque, sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";

const leaseSchema = z.object({
  versionId: z.string().uuid(), instanceId: z.string().uuid(), token: z.string().regex(/^[0-9a-f]{64}$/),
  fence: z.number().int().positive(), ownerEpoch: z.number().int().positive(),
});

export async function GET(_request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  const { orgId, proposalId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  const { data: proposal } = await context.supabase.from("proposals").select("current_version_id").eq("org_id", orgId).eq("id", proposalId).maybeSingle();
  if (!proposal?.current_version_id) return privateJson({ error: "Proposal unavailable." }, 404);
  const scope = { p_org_id: orgId, p_proposal_id: proposalId, p_version_id: proposal.current_version_id };
  const [{ data, error }, { data: revision, error: revisionError }] = await Promise.all([
    context.supabase.rpc("ensure_proposal_section_versions", scope),
    context.supabase.rpc("get_section_revision_context", scope),
  ]);
  if (error || revisionError) return privateJson({ error: "Section history could not be loaded." }, 503);
  return privateJson({ versions: [], messages: [], selections: [], ...(data as Record<string, unknown> | null), revision });
}

const messageSchema = leaseSchema.extend({
  action: z.literal("message"),
  sectionKey: z.enum(["executive_summary", "objectives", "solution", "scope", "deliverables", "timeline", "investment", "assumptions", "terms", "next_steps"]),
  role: z.enum(["user", "assistant"]),
  body: z.string().trim().min(1).max(8000),
  sectionVersionNo: z.number().int().positive().optional(),
}).strict();

const revisionSchema = leaseSchema.extend({
  action: z.literal("revision"),
  sectionKey: z.enum(["executive_summary", "objectives", "solution", "scope", "deliverables", "assumptions", "next_steps"]),
  body: z.string().trim().min(1).max(8000),
  instruction: z.string().trim().max(2000).default(""),
  candidateId: z.string().uuid(),
}).strict();

const selectSchema = leaseSchema.extend({
  action: z.literal("select"),
  expectedRevision: z.number().int().nonnegative(),
  sectionKey: z.enum(["executive_summary", "objectives", "solution", "scope", "deliverables", "timeline", "investment", "assumptions", "terms", "next_steps"]),
  sectionVersionNo: z.number().int().positive(),
}).strict();

const addressSchema = leaseSchema.extend({
  action: z.literal("address"),
  sectionKey: z.enum(["executive_summary", "objectives", "solution", "scope", "deliverables", "timeline", "investment", "assumptions", "terms", "next_steps"]),
  addressed: z.boolean(),
}).strict();

export async function POST(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params;
  const context = await verifiedWorkspace(orgId);
  if ("error" in context) return context.error;
  let raw: unknown;
  try { raw = await readJson(request); } catch { return privateJson({ error: "Section conversation request is invalid." }, 400); }
  const action = raw && typeof raw === "object" && "action" in raw ? String((raw as { action?: unknown }).action ?? "") : "";
  if (action === "message") {
    const parsed = messageSchema.safeParse(raw);
    if (!parsed.success) return privateJson({ error: "The section message could not be saved." }, 400);
    const { error } = await context.supabase.rpc("record_proposal_section_message", {
      p_org_id: orgId, p_proposal_id: proposalId, p_version_id: parsed.data.versionId, p_client_instance_id: parsed.data.instanceId,
      p_token_hash_hex: hashOpaque(parsed.data.token), p_fence: parsed.data.fence, p_owner_epoch: parsed.data.ownerEpoch,
      p_section_key: parsed.data.sectionKey, p_role: parsed.data.role, p_body: parsed.data.body, p_section_version_no: parsed.data.sectionVersionNo ?? null,
    });
    if (error) return privateJson({ error: "The section message could not be saved." }, 409);
    return privateJson({ saved: true });
  }
  if (action === "revision") {
    const parsed = revisionSchema.safeParse(raw);
    if (!parsed.success) return privateJson({ error: "The section revision could not be saved." }, 400);
    const { data, error } = await context.supabase.rpc("record_proposal_section_revision", {
      p_org_id: orgId, p_proposal_id: proposalId, p_version_id: parsed.data.versionId, p_client_instance_id: parsed.data.instanceId,
      p_token_hash_hex: hashOpaque(parsed.data.token), p_fence: parsed.data.fence, p_owner_epoch: parsed.data.ownerEpoch,
      p_section_key: parsed.data.sectionKey, p_body: parsed.data.body, p_instruction: parsed.data.instruction, p_candidate_id: parsed.data.candidateId,
    });
    if (error) return privateJson({ error: "The section revision could not be saved." }, 409);
    return privateJson({ versionNo: data });
  }
  if (action === "select") {
    const parsed = selectSchema.safeParse(raw);
    if (!parsed.success) return privateJson({ error: "Select a saved section version with the current edit lease." }, 400);
    const { data, error } = await context.supabase.rpc("select_proposal_section_version", {
      p_org_id: orgId, p_proposal_id: proposalId, p_version_id: parsed.data.versionId, p_client_instance_id: parsed.data.instanceId,
      p_token_hash_hex: hashOpaque(parsed.data.token), p_fence: parsed.data.fence, p_owner_epoch: parsed.data.ownerEpoch,
      p_expected_revision: parsed.data.expectedRevision, p_section_key: parsed.data.sectionKey, p_section_version_no: parsed.data.sectionVersionNo,
    });
    if (error) return privateJson({ error: error.code === "40001" ? "This draft changed. Reload before selecting a section version." : "That section version could not be applied." }, error.code === "42501" ? 403 : 409);
    return privateJson({ revision: data });
  }
  if (action === "address") {
    const parsed = addressSchema.safeParse(raw);
    if (!parsed.success) return privateJson({ error: "The change request could not be updated." }, 400);
    const { data, error } = await context.supabase.rpc("set_change_request_addressed", {
      p_org_id: orgId, p_proposal_id: proposalId, p_version_id: parsed.data.versionId, p_client_instance_id: parsed.data.instanceId,
      p_token_hash_hex: hashOpaque(parsed.data.token), p_fence: parsed.data.fence, p_owner_epoch: parsed.data.ownerEpoch,
      p_section_key: parsed.data.sectionKey, p_addressed: parsed.data.addressed,
    });
    if (error) return privateJson({ error: error.code === "55000" ? "Revise this section and select the new version before marking it as addressed." : "The change request could not be updated." }, error.code === "42501" ? 403 : 409);
    return privateJson({ revision: data });
  }
  return privateJson({ error: "Unknown section conversation action." }, 400);
}
