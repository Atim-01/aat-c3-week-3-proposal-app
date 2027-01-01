import { notFound, redirect } from "next/navigation";
import { WorkspaceShell } from "@/components/workspace-shell";
import { getWorkspaceContext } from "@/lib/auth/workspace-context";

export const dynamic = "force-dynamic";

export default async function WorkspaceLayout({ children, params }: { children: React.ReactNode; params: Promise<{ workspace: string }> }) {
  const { workspace } = await params;
  const { supabase, user, org, member } = await getWorkspaceContext(workspace);
  if (!user) redirect("/login");
  if (!user.email_confirmed_at) redirect("/verify");
  if (!org || !member) notFound();
  const { data: memberships } = await supabase.from("memberships").select("role,status,organizations(id,slug,display_name)").eq("user_id", user.id).eq("status", "active");
  const workspaces = (memberships ?? []).flatMap((entry) => {
    const value = Array.isArray(entry.organizations) ? entry.organizations[0] : entry.organizations;
    return value ? [{ slug: value.slug, name: value.display_name }] : [];
  });
  return <WorkspaceShell workspace={org.slug} workspaceName={org.display_name} role={member.role} userName={String(user.user_metadata.full_name ?? user.email ?? "Account")} email={user.email ?? ""} workspaces={workspaces}>{children}</WorkspaceShell>;
}
