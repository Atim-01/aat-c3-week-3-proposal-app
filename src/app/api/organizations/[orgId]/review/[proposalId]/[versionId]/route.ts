import { z } from "zod";
import { notifyWorkflowEvent } from "@/lib/notifications/dispatch";
import { privateJson, readJson } from "@/lib/supabase/response";
import { sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";

const decisionSchema = z.object({ expectedHash: z.string().regex(/^[a-f0-9]{64}$/), decision: z.enum(["approved", "changes_requested", "rejected"]), reason: z.string().max(2000).default(""), approvalNote: z.string().max(1000).default(""), requestKey: z.string().uuid() }).strict();
const reassignSchema = z.object({ reviewerId: z.string().uuid(), reason: z.string().trim().min(8).max(500) }).strict();
type Context = { params: Promise<{ orgId: string; proposalId: string; versionId: string }> };

export async function GET(_request: Request, { params }: Context) {
  const { orgId, proposalId, versionId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const { data, error } = await workspace.supabase.rpc("get_proposal_review_detail", { p_org_id: orgId, p_proposal_id: proposalId, p_version_id: versionId });
  if (error) return privateJson({ error: "Review version unavailable." }, 404);
  let reassignmentCandidates: { user_id: string; full_name: string; role: string }[] = [];
  if (workspace.member.role === "owner" || workspace.member.role === "admin") {
    const { data: candidates } = await workspace.supabase.rpc("list_review_reassignment_candidates", { p_org_id: orgId, p_proposal_id: proposalId });
    reassignmentCandidates = candidates ?? [];
  }
  return privateJson({ detail: data, reassignmentCandidates });
}

export async function POST(request: Request, { params }: Context) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId, versionId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const parsed = decisionSchema.safeParse(await readJson(request).catch(() => null));
  if (!parsed.success) return privateJson({ error: "Provide a valid decision and a reason for changes requested or rejection." }, 400);
  const value = parsed.data;
  const { data, error } = await workspace.supabase.rpc("decide_proposal_review", {
    p_org_id: orgId, p_proposal_id: proposalId, p_version_id: versionId, p_expected_hash_hex: value.expectedHash,
    p_decision: value.decision, p_reason: value.reason, p_approval_note: value.approvalNote, p_request_key: value.requestKey,
  });
  if (error) return privateJson({ error: error.code === "42501" ? "This account is not the currently assigned independent reviewer." : "This decision is stale or already recorded. Reload the immutable version." }, error.code === "42501" ? 403 : 409);
  const decisionId = data?.[0]?.decision_id;
  if (decisionId) {
    const eventKind = value.decision === "approved" ? "proposal.approved" : value.decision === "rejected" ? "proposal.rejected" : "proposal.changes_requested";
    await notifyWorkflowEvent(workspace.supabase, request, { orgId, eventKind, resourceId: decisionId });
  }
  return privateJson({ result: data?.[0] ?? null });
}

export async function PATCH(request: Request, { params }: Context) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId, versionId } = await params;
  const workspace = await verifiedWorkspace(orgId);
  if ("error" in workspace) return workspace.error;
  const parsed = reassignSchema.safeParse(await readJson(request).catch(() => null));
  if (!parsed.success) return privateJson({ error: "Select an eligible independent reviewer and explain the reassignment." }, 400);
  const { data, error } = await workspace.supabase.rpc("reassign_proposal_reviewer", { p_org_id: orgId, p_proposal_id: proposalId, p_version_id: versionId, p_new_reviewer_id: parsed.data.reviewerId, p_reason: parsed.data.reason });
  if (error) return privateJson({ error: "Reviewer could not be reassigned. Confirm owner/admin permission and reviewer eligibility." }, 403);
  if (data) await notifyWorkflowEvent(workspace.supabase, request, { orgId, eventKind: "proposal.reviewer_reassigned", resourceId: data });
  return privateJson({ assignmentId: data });
}
