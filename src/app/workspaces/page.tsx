import { createClient } from "@/lib/supabase/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { WorkspaceStart } from "@/app/workspaces/start";
import { AuthFrame } from "@/app/auth-frame";
import { roleLabel } from "@/lib/ui/labels";

export const dynamic = "force-dynamic";
export default async function WorkspacesPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  if (!user.email_confirmed_at) redirect("/verify");
  const { data: memberships } = await supabase.from("memberships").select("role,organizations(id,slug,display_name)").eq("user_id", user.id).eq("status", "active");
  const activeWorkspaces = (memberships ?? []).flatMap((item) => {
    const org = Array.isArray(item.organizations) ? item.organizations[0] : item.organizations;
    return org ? [{ id: org.id, slug: org.slug, name: org.display_name, role: item.role }] : [];
  });
  return <AuthFrame><section className="auth-card onboarding-card" aria-labelledby="workspace-selection-title">
    {activeWorkspaces.length ? <><div className="onboarding-heading"><h1 id="workspace-selection-title">Select a workspace</h1><p>Choose a workspace to continue or create a new one.</p></div><div className="onboarding-workspace-list">{activeWorkspaces.map((org) => <Link className="onboarding-workspace" href={`/${org.slug}/overview`} key={org.id}><span className="onboarding-workspace-mark" aria-hidden="true">{org.name.trim().slice(0, 1).toUpperCase()}</span><span className="onboarding-workspace-copy"><strong>{org.name}</strong><small>{roleLabel(org.role)}</small></span><span className="onboarding-workspace-arrow" aria-hidden="true">→</span></Link>)}</div><WorkspaceStart /></> : <WorkspaceStart isEmpty />}
    <form className="onboarding-signout" action="/api/auth/logout" method="post"><button type="submit" className="text-button">Sign out</button></form>
  </section></AuthFrame>;
}
