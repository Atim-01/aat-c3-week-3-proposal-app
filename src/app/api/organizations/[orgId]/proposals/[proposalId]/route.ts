import { z } from "zod";
import { privateJson } from "@/lib/supabase/response";
import { commercialSchema, hashOpaque, intakeSchema, sameOrigin, verifiedWorkspace } from "@/lib/proposals/server";
import { canonicalCommercial } from "@/lib/proposals/commercial";
import { validateDraftPayload } from "@/lib/intake/validate";
import { autoAppliedCommercial, extractFromDraft } from "@/lib/proposals/commercial-apply";

export async function GET(_request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  const { orgId, proposalId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const { data: proposal, error } = await context.supabase.from("proposals").select("id,client_id,title,status,owner_id,created_by,owner_epoch,current_version_id,updated_at,archived_at").eq("org_id", orgId).eq("id", proposalId).maybeSingle();
  if (error || !proposal) return privateJson({ error: "Proposal unavailable." }, 404);
  const [{ data: version }, { data: client }, { data: files }] = await Promise.all([
    context.supabase.from("proposal_versions").select("id,version_no,revision,intake,commercial,proposal_document,updated_at").eq("org_id", orgId).eq("proposal_id", proposalId).eq("id", proposal.current_version_id).maybeSingle(),
    context.supabase.from("clients").select("id,company_name,contact_name,contact_email").eq("org_id", orgId).eq("id", proposal.client_id).maybeSingle(),
    context.supabase.from("supporting_files").select("id,original_name,mime_type,byte_size,state,extraction_error,include_in_generation,created_at").eq("org_id", orgId).eq("proposal_id", proposalId).eq("version_id", proposal.current_version_id).order("created_at"),
  ]);
  if (!version) return privateJson({ error: "Current draft version unavailable." }, 404);
  const canReassign = context.member.role === "owner" || context.member.role === "admin";
  return privateJson({ proposal, version, client, files: files ?? [], canEdit: proposal.owner_id === context.user.id && proposal.status === "draft", canReassign });
}

const saveInput = z.object({ versionId: z.string().uuid(), instanceId: z.string().uuid(), token: z.string().regex(/^[0-9a-f]{64}$/), fence: z.number().int().positive(), ownerEpoch: z.number().int().positive(), expectedRevision: z.number().int().nonnegative(), intake: intakeSchema, commercial: commercialSchema }).strict();
export async function PATCH(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const parsed = saveInput.safeParse(await request.json().catch(() => null)); if (!parsed.success) return privateJson({ error: "Draft contains invalid or oversized fields." }, 400);
  const checked = validateDraftPayload(parsed.data.intake, parsed.data.commercial);
  if (!checked.ok) return privateJson({ error: checked.error, issues: checked.issues }, 400);
  let commercial; try { commercial = canonicalCommercial(checked.commercial); } catch (error) { return privateJson({ error: error instanceof Error ? error.message : "Invalid commercial values." }, 400); }
  if (commercial.kind === "tbd") {
    const { data: files } = await context.supabase.from("supporting_files").select("original_name,extracted_text,include_in_generation,state").eq("org_id", orgId).eq("proposal_id", proposalId).eq("version_id", parsed.data.versionId).order("created_at");
    const applied = autoAppliedCommercial(commercial, extractFromDraft({ intake: checked.intake, commercial, files }));
    if (applied) commercial = applied;
  }
  const { data, error } = await context.supabase.rpc("save_draft", { p_org_id: orgId, p_proposal_id: proposalId, p_version_id: parsed.data.versionId, p_client_instance_id: parsed.data.instanceId, p_token_hash_hex: hashOpaque(parsed.data.token), p_fence: parsed.data.fence, p_owner_epoch: parsed.data.ownerEpoch, p_expected_revision: parsed.data.expectedRevision, p_intake: checked.intake, p_commercial: commercial });
  if (error) return privateJson({ error: error.code === "40001" ? "This draft changed or the edit lease expired. Reload the latest saved version before continuing." : "Draft save was denied. Your unsaved text remains on this page." }, error.code === "42501" ? 403 : 409);
  return privateJson({ revision: data, savedAt: new Date().toISOString(), commercial });
}

const ownerInput = z.object({ ownerId: z.string().uuid(), reason: z.string().trim().min(8).max(500) }).strict();
export async function PUT(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const parsed = ownerInput.safeParse(await request.json().catch(() => null)); if (!parsed.success) return privateJson({ error: "Select an active teammate and provide a reason." }, 400);
  const { data, error } = await context.supabase.rpc("reassign_draft_owner", { p_org_id: orgId, p_proposal_id: proposalId, p_new_owner_id: parsed.data.ownerId, p_reason: parsed.data.reason });
  if (error) return privateJson({ error: "Ownership could not be changed. Confirm your permission and the teammate's active membership." }, 403);
  return privateJson({ ownerEpoch: data });
}

export async function DELETE(request: Request, { params }: { params: Promise<{ orgId: string; proposalId: string }> }) {
  if (!sameOrigin(request)) return privateJson({ error: "Request origin could not be verified." }, 403);
  const { orgId, proposalId } = await params; const context = await verifiedWorkspace(orgId); if ("error" in context) return context.error;
  const { error } = await context.supabase.rpc("archive_proposal", { p_org_id: orgId, p_proposal_id: proposalId });
  if (error) return privateJson({ error: "Proposal could not be archived." }, 403);
  return privateJson({ archived: true });
}
