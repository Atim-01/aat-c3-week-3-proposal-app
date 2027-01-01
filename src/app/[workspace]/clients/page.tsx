import { notFound, redirect } from "next/navigation";
import { getWorkspaceContext } from "@/lib/auth/workspace-context";
import { ClientPanel } from "./panel";

export default async function ClientsPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params;
  const { user, org, member } = await getWorkspaceContext(workspace);
  if (!user?.email_confirmed_at) redirect("/login");
  if (!org || !member) notFound();
  return <ClientPanel orgId={org.id} workspace={org.slug} />;
}
