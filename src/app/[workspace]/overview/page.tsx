import { createClient } from "@/lib/supabase/server";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

export const dynamic = "force-dynamic";
export default async function OverviewPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params; const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login"); if (!user.email_confirmed_at) redirect("/verify");
  const { data: organizations } = await supabase.from("organizations").select("id,slug,display_name").eq("slug", workspace).limit(1);
  const org = organizations?.[0]; if (!org) notFound();
  const { data: memberships } = await supabase.from("memberships").select("role,status").eq("org_id", org.id).eq("user_id", user.id).eq("status", "active").limit(1);
  const membership = memberships?.[0]; if (!membership) notFound();
  return <main className="workspace-shell"><header className="workspace-header"><Link className="brand" href="/workspaces"><span className="brand-mark">P</span> Proposal Platform</Link><div className="header-actions"><span>{org.display_name}</span><span className="role-pill">{membership.role.replace("_", " ")}</span><form action="/api/auth/logout" method="post"><button className="quiet-button">Sign out</button></form></div></header><section className="workspace-content"><p className="eyebrow">Workspace overview</p><h1>{org.display_name}</h1><p>Create client records and keep proposal drafts under an exclusive, server-checked editing lease.</p><nav className="workspace-nav"><Link href="/workspaces">Switch workspace</Link><Link href={`/${org.slug}/clients`}>Clients</Link><Link href={`/${org.slug}/proposals`}>Proposals</Link>{["owner", "admin"].includes(membership.role) && <Link href={`/${org.slug}/team`}>Manage team</Link>}</nav><div className="foundation-card"><span className="card-icon">✓</span><div><h2>Draft workspace ready</h2><p>Client and proposal records are isolated to this workspace. Editing requires the current assigned owner and a valid lease.</p></div></div></section></main>;
}
