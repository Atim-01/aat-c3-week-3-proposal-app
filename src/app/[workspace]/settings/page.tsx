import { notFound, redirect } from "next/navigation";
import { getWorkspaceContext } from "@/lib/auth/workspace-context";
import { SettingsPanel } from "./panel";

export default async function SettingsPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params;
  const { user, org, member } = await getWorkspaceContext(workspace);
  if (!user?.email_confirmed_at) redirect("/login");
  if (!org || !member || !["owner", "admin"].includes(member.role)) notFound();
  return <section className="workspace-content"><div className="page-title-row"><div><p className="eyebrow">Workspace administration</p><h1>Workspace settings</h1></div><span className="role-pill">{member.role === "owner" ? "Organization owner" : "Administrator"}</span></div><SettingsPanel orgId={org.id} /></section>;
}
