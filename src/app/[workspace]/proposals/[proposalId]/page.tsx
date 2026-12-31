import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { DraftEditor } from "./editor";
import { FrozenProposalView } from "./frozen-proposal";

export default async function ProposalPage({ params }: { params: Promise<{ workspace: string; proposalId: string }> }) {
  const { workspace, proposalId } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) redirect("/login");
  const { data: org } = await supabase.from("organizations").select("id,slug,display_name").eq("slug", workspace).maybeSingle();
  if (!org) notFound();
  const { data: membership } = await supabase.from("memberships").select("role,status").eq("org_id", org.id).eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!membership) notFound();
  const { data: proposal } = await supabase.from("proposals").select("id,client_id,title,status,owner_id,created_by,owner_epoch,current_version_id,updated_at,archived_at").eq("org_id", org.id).eq("id", proposalId).maybeSingle();
  if (!proposal) notFound();
  const [{ data: version }, { data: client }, { data: files }, { data: members }, historyResponse] = await Promise.all([
    supabase.from("proposal_versions").select("id,version_no,revision,intake,commercial,proposal_document,client_snapshot,document_gaps,document_warnings,submitted_at,submitted_by,frozen_snapshot,snapshot_hash,updated_at").eq("org_id", org.id).eq("proposal_id", proposal.id).eq("id", proposal.current_version_id).maybeSingle(),
    supabase.from("clients").select("id,company_name,contact_name,contact_email").eq("org_id", org.id).eq("id", proposal.client_id).maybeSingle(),
    supabase.from("supporting_files").select("id,original_name,mime_type,byte_size,state,extraction_error,created_at").eq("org_id", org.id).eq("proposal_id", proposal.id).eq("version_id", proposal.current_version_id).order("created_at"),
    supabase.rpc("list_team_members", { p_org_id: org.id }),
    supabase.rpc("list_proposal_version_history", { p_org_id: org.id, p_proposal_id: proposal.id, p_limit: 100 }),
  ]);
  if (!version) notFound();
  const frozenSnapshot = version.frozen_snapshot;
  const canExport = membership.role === "owner" || membership.role === "admin" || membership.role === "manager" || (membership.role === "sales_rep" && proposal.owner_id === user.id);
  const canResolveDelivery = membership.role === "owner" || membership.role === "admin" || membership.role === "manager";
  return <main className="workspace-shell"><header className="workspace-header"><Link className="brand" href="/workspaces"><span className="brand-mark">P</span> Proposal Platform</Link><div className="header-actions"><Link href={`/${org.slug}/proposals`}>All proposals</Link>{(membership.role === "owner" || membership.role === "manager") && <Link href={`/${org.slug}/review`}>Review queue</Link>}{(membership.role === "owner" || membership.role === "admin" || membership.role === "manager") && <Link href={`/${org.slug}/operations`}>Operations</Link>}<form action="/api/auth/logout" method="post"><button className="quiet-button">Sign out</button></form></div></header>
    <section className="workspace-content"><p className="eyebrow">{proposal.status.replaceAll("_", " ")} · {org.display_name}</p><h1>{proposal.title}</h1><p>{client?.company_name ?? "Client"} · version {version.version_no}</p>
      {frozenSnapshot && version.snapshot_hash ? <FrozenProposalView orgId={org.id} workspace={org.slug} proposalId={proposal.id} versionId={version.id} versionNo={version.version_no} status={proposal.status} snapshot={frozenSnapshot} snapshotHash={version.snapshot_hash} ownerId={proposal.owner_id} currentUserId={user.id} history={historyResponse.data ?? []} canExport={canExport} canResolveDelivery={canResolveDelivery} /> : <DraftEditor orgId={org.id} proposalId={proposal.id} workspace={org.slug} currentUserId={user.id} ownerId={proposal.owner_id} ownerEpoch={proposal.owner_epoch} status={proposal.status} versionId={version.id} initialRevision={version.revision} initialIntake={version.intake} initialCommercial={version.commercial} initialDocument={version.proposal_document as import("@/lib/db/database.types").ProposalDocument} members={(members ?? []).filter((m) => m.status === "active")} canReassign={user.id === proposal.owner_id || (members ?? []).some((m) => m.user_id === user.id && (m.role === "owner" || m.role === "admin"))} contactEmail={String(client?.contact_email ?? "")} files={files ?? []} />}
    </section></main>;
}
