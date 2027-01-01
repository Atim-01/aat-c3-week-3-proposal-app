import { notFound, redirect } from "next/navigation";
import { TeamPanel } from "@/app/[workspace]/team/panel";
import { getWorkspaceContext } from "@/lib/auth/workspace-context";

export const dynamic = "force-dynamic";
export default async function TeamPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params;
  const { user, org, member } = await getWorkspaceContext(workspace);
  if (!user) redirect("/login");
  if (!user.email_confirmed_at) redirect("/verify");
  if (!org || !member || !["owner", "admin"].includes(member.role)) notFound();
  return <TeamPanel orgId={org.id} role={member.role} workspaceName={org.display_name} />;
}
