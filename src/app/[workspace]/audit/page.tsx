import { notFound, redirect } from "next/navigation";
import { getWorkspaceContext } from "@/lib/auth/workspace-context";
import { AuditPanel } from "./panel";
export default async function AuditPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params;
  const { user, org, member } = await getWorkspaceContext(workspace);
  if (!user?.email_confirmed_at) redirect("/login");
  if (!org || !member || !["owner", "admin"].includes(member.role)) notFound();
  return <section className="workspace-content"><p className="eyebrow">Governance</p><h1>Audit &amp; usage</h1><AuditPanel orgId={org.id} /></section>;
}
