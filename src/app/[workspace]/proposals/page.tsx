import { notFound, redirect } from "next/navigation";
import { getWorkspaceContext } from "@/lib/auth/workspace-context";
import { ProposalList } from "./list";

export default async function ProposalsPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params;
  const { user, org, member } = await getWorkspaceContext(workspace);
  if (!user?.email_confirmed_at) redirect("/login");
  if (!org || !member) notFound();
  return <ProposalList orgId={org.id} workspace={org.slug} currentUserId={user.id} role={member.role} />;
}
