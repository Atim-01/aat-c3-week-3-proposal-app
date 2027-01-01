import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { WorkspaceShell } from "@/components/workspace-shell";

export const dynamic = "force-dynamic";

export default async function WorkspaceLayout({ children, params }: { children: React.ReactNode; params: Promise<{ workspace: string }> }) {
  const { workspace } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  if (!user.email_confirmed_at) redirect("/verify");
  const [{ data: org }, { data: memberships }] = await Promise.all([
    supabase.from("organizations").select("id,slug,display_name").eq("slug", workspace).maybeSingle(),
    supabase.from("memberships").select("role,status,organizations(id,slug,display_name)").eq("user_id", user.id).eq("status", "active"),
  ]);
  if (!org) notFound();
  const { data: member } = await supabase.from("memberships").select("role,status").eq("org_id", org.id).eq("user_id", user.id).eq("status", "active").maybeSingle();
  if (!member) notFound();
  const workspaces = (memberships ?? []).flatMap((entry) => {
    const value = Array.isArray(entry.organizations) ? entry.organizations[0] : entry.organizations;
    return value ? [{ slug: value.slug, name: value.display_name }] : [];
  });
  return <WorkspaceShell workspace={org.slug} workspaceName={org.display_name} role={member.role} userName={String(user.user_metadata.full_name ?? user.email ?? "Account")} email={user.email ?? ""} workspaces={workspaces}>{children}</WorkspaceShell>;
}
