import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
export default async function ReviewQueuePage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user?.email_confirmed_at) redirect("/login");
  const { data: org } = await supabase.from("organizations").select("id,slug,display_name").eq("slug", workspace).maybeSingle();
  if (!org) notFound();
  const { data: member } = await supabase.from("memberships").select("role,status").eq("org_id", org.id).eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!member || !["owner", "manager"].includes(member.role)) notFound();
  const { data: reviews, error } = await supabase.rpc("list_assigned_proposal_reviews", { p_org_id: org.id, p_limit: 100, p_before: null });
  return <main className="workspace-shell"><header className="workspace-header"><Link className="brand" href="/workspaces"><span className="brand-mark">P</span> Proposal Platform</Link><div className="header-actions"><Link href={`/${org.slug}/proposals`}>Proposals</Link><form action="/api/auth/logout" method="post"><button className="quiet-button">Sign out</button></form></div></header><section className="workspace-content">
    <p className="eyebrow">{org.display_name} · Independent review</p><h1>Assigned reviews</h1><p>Review the exact frozen version and hash. A recorded decision applies to that version only.</p>
    {error ? <p role="alert">The review queue is temporarily unavailable.</p> : reviews?.length ? <div className="proposal-list">{reviews.map((review) => <article className="proposal-card" key={review.version_id}><div><p className="eyebrow">Version {review.version_no} · submitted {new Date(review.submitted_at).toLocaleString()}</p><h2>{review.title}</h2><p>{review.company_name} · {review.contact_name}</p><small>Snapshot SHA-256 {review.snapshot_hash}</small></div><Link className="primary-button link-button" href={`/${org.slug}/review/${review.proposal_id}/${review.version_id}`}>Review frozen version</Link></article>)}</div> : <p className="empty-state">No proposals are currently assigned to you.</p>}
  </section></main>;
}
