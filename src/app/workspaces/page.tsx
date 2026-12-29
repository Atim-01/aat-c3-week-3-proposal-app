import { createClient } from "@/lib/supabase/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { WorkspaceStart } from "@/app/workspaces/start";

export const dynamic = "force-dynamic";
export default async function WorkspacesPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  if (!user.email_confirmed_at) redirect("/verify");
  const { data: memberships } = await supabase.from("memberships").select("role,organizations(id,slug,display_name)").eq("user_id", user.id).eq("status", "active");
  return <main className="workspace-shell"><header className="workspace-header"><Link className="brand" href="/workspaces"><span className="brand-mark">P</span> Proposal Platform</Link><form action="/api/auth/logout" method="post"><button className="quiet-button">Sign out</button></form></header><section className="workspace-content"><p className="eyebrow">Your workspaces</p><h1>Choose a workspace</h1><p>Membership and access are checked by the database for every workspace.</p><div className="workspace-grid">{(memberships ?? []).map((item) => {
    const org = Array.isArray(item.organizations) ? item.organizations[0] : item.organizations;
    return org ? <Link className="workspace-card" href={`/${org.slug}/overview`} key={org.id}><strong>{org.display_name}</strong><span>{item.role.replace("_", " ")}</span></Link> : null;
  })}</div><WorkspaceStart /></section></main>;
}
