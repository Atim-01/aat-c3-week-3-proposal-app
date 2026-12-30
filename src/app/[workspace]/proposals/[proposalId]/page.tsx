import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { DraftEditor } from "./editor";
export default async function ProposalPage({ params }: { params: Promise<{ workspace: string; proposalId: string }> }) {
  const { workspace, proposalId } = await params; const supabase = await createClient(); const { data: { user } } = await supabase.auth.getUser(); if (!user?.email_confirmed_at) redirect("/login");
  const { data: org } = await supabase.from("organizations").select("id,slug,display_name").eq("slug", workspace).maybeSingle(); if (!org) notFound();
  const { data: membership } = await supabase.from("memberships").select("status").eq("org_id", org.id).eq("user_id", user.id).eq("status", "active").maybeSingle(); if (!membership) notFound();
  const { data: proposal } = await supabase.from("proposals").select("id,client_id,title,status,owner_id,created_by,owner_epoch,current_version_id,updated_at").eq("org_id", org.id).eq("id", proposalId).maybeSingle(); if (!proposal) notFound();
  const [{ data: version }, { data: client }, { data: files }] = await Promise.all([
    supabase.from("proposal_versions").select("id,version_no,revision,intake,commercial,proposal_document,updated_at").eq("org_id", org.id).eq("proposal_id", proposal.id).eq("id", proposal.current_version_id).maybeSingle(),
    supabase.from("clients").select("id,company_name,contact_name,contact_email").eq("org_id", org.id).eq("id", proposal.client_id).maybeSingle(),
    supabase.from("supporting_files").select("id,original_name,mime_type,byte_size,state,extraction_error,created_at").eq("org_id", org.id).eq("proposal_id", proposal.id).eq("version_id", proposal.current_version_id).order("created_at"),
  ]); if (!version) notFound();
  const { data: members } = await supabase.rpc("list_team_members", { p_org_id: org.id });
  return <main className="workspace-shell"><header className="workspace-header"><Link className="brand" href="/workspaces"><span className="brand-mark">P</span> Proposal Platform</Link><div className="header-actions"><Link href={`/${org.slug}/proposals`}>All proposals</Link><form action="/api/auth/logout" method="post"><button className="quiet-button">Sign out</button></form></div></header><section className="workspace-content"><p className="eyebrow">Draft · {org.display_name}</p><h1>{proposal.title}</h1><p>{client?.company_name ?? "Client"} · version {version.version_no}</p><DraftEditor orgId={org.id} proposalId={proposal.id} workspace={org.slug} currentUserId={user.id} ownerId={proposal.owner_id} ownerEpoch={proposal.owner_epoch} status={proposal.status} versionId={version.id} initialRevision={version.revision} initialIntake={version.intake} initialCommercial={version.commercial} initialDocument={version.proposal_document as import("@/lib/db/database.types").ProposalDocument} members={(members ?? []).filter((m) => m.status === "active")} canReassign={user.id === proposal.owner_id || (members ?? []).some((m) => m.user_id === user.id && (m.role === "owner" || m.role === "admin"))} files={files ?? []} /></section></main>;
}
