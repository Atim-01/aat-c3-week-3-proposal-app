import { notFound, redirect } from "next/navigation";
import { FrozenWorkspace } from "../../../proposals/[proposalId]/frozen-workspace";
import { getWorkspaceContext } from "@/lib/auth/workspace-context";
import { canDuplicateProposal } from "@/lib/proposals/duplicate";

type Entry = Record<string, unknown>;
function record(value: unknown): Entry { return value && typeof value === "object" && !Array.isArray(value) ? value as Entry : {}; }

export default async function ProposalReviewPage({ params }: { params: Promise<{ workspace: string; proposalId: string; versionId: string }> }) {
  const { workspace, proposalId, versionId } = await params;
  const { supabase, user, org, member } = await getWorkspaceContext(workspace);
  if (!user?.email_confirmed_at) redirect("/login");
  if (!org || !member) notFound();
  const { data: detail, error } = await supabase.rpc("get_proposal_review_detail", { p_org_id: org.id, p_proposal_id: proposalId, p_version_id: versionId });
  if (error || !detail) notFound();
  const value = record(detail); const proposal = record(value.proposal); const version = record(value.version); const assignment = record(value.assignment);
  const snapshot = record(version.snapshot); const client = record(snapshot.client);
  const [historyResponse, reviewerResponse, ownerProfile, reviewerProfile, revisionResponse] = await Promise.all([
    supabase.rpc("list_proposal_version_history", { p_org_id: org.id, p_proposal_id: proposalId, p_limit: 100 }),
    member.role === "owner" || member.role === "admin" ? supabase.rpc("list_review_reassignment_candidates", { p_org_id: org.id, p_proposal_id: proposalId }) : Promise.resolve({ data: [], error: null }),
    proposal.ownerId || proposal.owner_id ? supabase.from("profiles").select("full_name,email").eq("id", String(proposal.ownerId ?? proposal.owner_id)).maybeSingle() : Promise.resolve({ data: null }),
    assignment.reviewerId ? supabase.from("profiles").select("full_name,email").eq("id", String(assignment.reviewerId)).maybeSingle() : Promise.resolve({ data: null }),
    value.canDecide === true ? supabase.rpc("get_section_revision_context", { p_org_id: org.id, p_proposal_id: proposalId, p_version_id: versionId }) : Promise.resolve({ data: null }),
  ]);
  return <FrozenWorkspace orgId={org.id} workspace={org.slug} proposalId={proposalId} versionId={versionId} versionNo={Number(version.versionNo ?? 0)} status={String(proposal.status ?? "in_review")} title={String(proposal.title ?? "Proposal review")} clientName={String(client.companyName ?? "Client")} ownerName={ownerProfile.data?.full_name || ownerProfile.data?.email || "Assigned owner"} reviewerName={reviewerProfile.data?.full_name || reviewerProfile.data?.email || ""} snapshot={version.snapshot} snapshotHash={String(version.snapshotHash ?? "")} ownerId={String(proposal.ownerId ?? proposal.owner_id ?? record(snapshot.proposal).ownerId ?? "")} currentUserId={user.id} history={historyResponse.data ?? []} canExport={false} canResolveDelivery={false} canDuplicate={canDuplicateProposal(member.role)} initialTab="review" canDecide={value.canDecide === true} sectionReviews={value.sectionReviews} revisionContext={revisionResponse.data} canReassign={(member.role === "owner" || member.role === "admin") && !record(value.decision).id} reviewers={reviewerResponse.data ?? []} />;
}
