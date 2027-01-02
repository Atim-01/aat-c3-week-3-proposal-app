import { notFound, redirect } from "next/navigation";
import { getWorkspaceContext } from "@/lib/auth/workspace-context";
import { DraftEditor } from "./editor";
import { FrozenWorkspace } from "./frozen-workspace";
import { sha256Hex } from "@/lib/files/hash";
import { REVIEWER_CHOICE_RELIABLE_FROM } from "@/lib/proposals/reviewer-selection";
import { canDuplicateProposal } from "@/lib/proposals/duplicate";

export default async function ProposalPage({ params, searchParams }: { params: Promise<{ workspace: string; proposalId: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { workspace, proposalId } = await params;
  const { tab } = await searchParams;
  const { supabase, user, org, member: membership } = await getWorkspaceContext(workspace);
  if (!user?.email_confirmed_at) redirect("/login");
  if (!org || !membership) notFound();
  const { data: proposal } = await supabase.from("proposals").select("id,client_id,title,status,owner_id,created_by,owner_epoch,current_version_id,updated_at,archived_at").eq("org_id", org.id).eq("id", proposalId).maybeSingle();
  if (!proposal) notFound();
  const [{ data: version }, { data: client }, { data: files }, { data: members }, historyResponse, { data: assignment }, { data: ownerProfile }] = await Promise.all([
    supabase.from("proposal_versions").select("id,version_no,revision,intake,commercial,proposal_document,client_snapshot,document_gaps,document_warnings,attention_acknowledgements,submitted_at,submitted_by,frozen_snapshot,snapshot_hash,updated_at").eq("org_id", org.id).eq("proposal_id", proposal.id).eq("id", proposal.current_version_id).maybeSingle(),
    supabase.from("clients").select("id,company_name,contact_name,contact_email").eq("org_id", org.id).eq("id", proposal.client_id).maybeSingle(),
    supabase.from("supporting_files").select("id,original_name,mime_type,byte_size,state,extraction_error,include_in_generation,created_at,sha256").eq("org_id", org.id).eq("proposal_id", proposal.id).eq("version_id", proposal.current_version_id).order("created_at"),
    membership.role === "owner" || membership.role === "admin" ? supabase.rpc("list_team_members", { p_org_id: org.id }) : Promise.resolve({ data: [] }),
    supabase.rpc("list_proposal_version_history", { p_org_id: org.id, p_proposal_id: proposal.id, p_limit: 100 }),
    supabase.from("proposal_review_assignments").select("reviewer_id,assignment_no").eq("org_id", org.id).eq("proposal_id", proposal.id).eq("version_id", proposal.current_version_id).order("assignment_no", { ascending: false }).limit(1).maybeSingle(),
    supabase.from("profiles").select("full_name,email").eq("id", proposal.owner_id).maybeSingle(),
  ]);
  if (!version) notFound();
  const { data: reviewerProfile } = assignment?.reviewer_id ? await supabase.from("profiles").select("full_name,email").eq("id", assignment.reviewer_id).maybeSingle() : { data: null };
  const frozenSnapshot = version.frozen_snapshot;
  const canExport = membership.role === "owner" || membership.role === "admin" || membership.role === "manager" || (membership.role === "sales_rep" && proposal.owner_id === user.id);
  const canResolveDelivery = membership.role === "owner" || membership.role === "admin" || membership.role === "manager";
  const ownerName = ownerProfile?.full_name || ownerProfile?.email || "Assigned owner";
  const reviewerName = reviewerProfile?.full_name || reviewerProfile?.email || "";
  const gaps = (Array.isArray(version.document_gaps) ? version.document_gaps : []).flatMap((gap) => gap && typeof gap === "object" && "message" in gap ? [{ field: String((gap as { field?: unknown }).field ?? ""), kind: String((gap as { kind?: unknown }).kind ?? ""), message: String((gap as { message?: unknown }).message ?? "") }] : []);
  let canDecide = false;
  let sectionReviews: unknown;
  let revisionContext: unknown;
  if (frozenSnapshot && version.snapshot_hash && proposal.status === "in_review") {
    const { data: detail } = await supabase.rpc("get_proposal_review_detail", { p_org_id: org.id, p_proposal_id: proposal.id, p_version_id: version.id });
    canDecide = Boolean(detail && typeof detail === "object" && !Array.isArray(detail) && (detail as { canDecide?: unknown }).canDecide === true);
    if (canDecide) {
      sectionReviews = (detail as { sectionReviews?: unknown }).sectionReviews;
      revisionContext = (await supabase.rpc("get_section_revision_context", { p_org_id: org.id, p_proposal_id: proposal.id, p_version_id: version.id })).data;
    }
  }
  if (frozenSnapshot && version.snapshot_hash) {
    return <FrozenWorkspace orgId={org.id} workspace={org.slug} proposalId={proposal.id} versionId={version.id} versionNo={version.version_no} status={proposal.status} title={proposal.title} clientName={client?.company_name ?? "Client"} ownerName={ownerName} reviewerName={reviewerName} snapshot={frozenSnapshot} snapshotHash={sha256Hex(version.snapshot_hash) ?? ""} ownerId={proposal.owner_id} currentUserId={user.id} history={historyResponse.data ?? []} canExport={canExport} canResolveDelivery={canResolveDelivery} canDuplicate={canDuplicateProposal(membership.role)} initialTab={tab} canDecide={canDecide} sectionReviews={sectionReviews} revisionContext={revisionContext} />;
  }
  // A revision keeps the reviewer last assigned to this proposal; the author can still change it.
  const { data: previousAssignment } = version.version_no > 1 ? await supabase.from("proposal_review_assignments").select("reviewer_id").eq("org_id", org.id).eq("proposal_id", proposal.id).gte("assigned_at", REVIEWER_CHOICE_RELIABLE_FROM).order("assigned_at", { ascending: false }).limit(1).maybeSingle() : { data: null };
  return <DraftEditor orgId={org.id} proposalId={proposal.id} workspace={org.slug} currentUserId={user.id} ownerId={proposal.owner_id} ownerEpoch={proposal.owner_epoch} status={proposal.status} versionId={version.id} versionNo={version.version_no} title={proposal.title} clientName={client?.company_name ?? "Client"} clientContactName={client?.contact_name ?? ""} ownerName={ownerName} reviewerName={reviewerName} initialReviewerId={previousAssignment?.reviewer_id ?? ""} initialTab={tab} initialRevision={version.revision} initialAcknowledged={version.attention_acknowledgements ?? {}} initialIntake={version.intake} initialCommercial={version.commercial} initialDocument={version.proposal_document as import("@/lib/db/database.types").ProposalDocument} members={(members ?? []).filter((member) => member.status === "active")} canReassign={membership.role === "owner" || membership.role === "admin"} canDuplicate={canDuplicateProposal(membership.role)} contactEmail={String(client?.contact_email ?? "")} files={(files ?? []).map((file) => ({ ...file, sha256: sha256Hex(file.sha256) }))} history={historyResponse.data ?? []} gaps={gaps} />;
}
