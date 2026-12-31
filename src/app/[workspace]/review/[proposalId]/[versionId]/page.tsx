import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { FrozenProposalView } from "../../../proposals/[proposalId]/frozen-proposal";
import { ReviewDecisionPanel } from "../../review-decision-panel";
import { createClient } from "@/lib/supabase/server";
type Entry = Record<string, unknown>;
function record(value: unknown): Entry { return value && typeof value === "object" && !Array.isArray(value) ? value as Entry : {}; }
export default async function ProposalReviewPage({ params }: { params: Promise<{ workspace: string; proposalId: string; versionId: string }> }) {
  const { workspace, proposalId, versionId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) redirect("/login");
  const { data: org } = await supabase.from("organizations").select("id,slug,display_name").eq("slug", workspace).maybeSingle();
  if (!org) notFound();
  const { data: member } = await supabase.from("memberships").select("role,status").eq("org_id", org.id).eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!member) notFound();
  const { data: detail, error } = await supabase.rpc("get_proposal_review_detail", { p_org_id: org.id, p_proposal_id: proposalId, p_version_id: versionId });
  if (error || !detail) notFound();
  const value = record(detail); const proposal = record(value.proposal); const version = record(value.version); const assignment = record(value.assignment); const decision = record(value.decision);
  const [historyResponse, reviewerResponse] = await Promise.all([
    supabase.rpc("list_proposal_version_history", { p_org_id: org.id, p_proposal_id: proposalId, p_limit: 100 }),
    member.role === "owner" || member.role === "admin" ? supabase.rpc("list_review_reassignment_candidates", { p_org_id: org.id, p_proposal_id: proposalId }) : Promise.resolve({ data: [], error: null }),
  ]);
  const reviewers = reviewerResponse.data ?? [];
  return <main className="workspace-shell"><header className="workspace-header"><Link className="brand" href="/workspaces"><span className="brand-mark">P</span> Proposal Platform</Link><div className="header-actions"><Link href={`/${org.slug}/review`}>Review queue</Link><Link href={`/${org.slug}/proposals`}>Proposals</Link></div></header><section className="workspace-content">
    <p className="eyebrow">Independent review · version {String(version.versionNo ?? "")}</p><h1>{String(proposal.title ?? "Proposal review")}</h1>
    <div className="team-section"><p><strong>Current assignment:</strong> {String(assignment.reviewerId) === user.id ? "You" : String(assignment.reviewerId ?? "Unavailable")}</p><p><strong>Exact frozen hash:</strong> <code>{String(version.snapshotHash ?? "")}</code></p>{decision.id ? <p><strong>Decision:</strong> {String(decision.decision)} · {String(decision.reason ?? "")}</p> : null}</div>
    <ReviewDecisionPanel orgId={org.id} proposalId={proposalId} versionId={versionId} expectedHash={String(version.snapshotHash ?? "")} canDecide={value.canDecide === true} canReassign={(member.role === "owner" || member.role === "admin") && !decision.id} reviewers={reviewers} />
    <FrozenProposalView orgId={org.id} workspace={org.slug} proposalId={proposalId} versionId={versionId} versionNo={Number(version.versionNo ?? 0)} status={String(proposal.status ?? "in_review")} snapshot={version.snapshot} snapshotHash={String(version.snapshotHash ?? "")} ownerId={String((record(version.snapshot).proposal as Entry | undefined)?.ownerId ?? "")} currentUserId={user.id} history={historyResponse.data ?? []} canExport={false} canResolveDelivery={false} />
  </section></main>;
}
