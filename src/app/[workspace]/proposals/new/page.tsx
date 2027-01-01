import { notFound, redirect } from "next/navigation";
import { getWorkspaceContext } from "@/lib/auth/workspace-context";
import { NewProposalPageClient } from "./page-client";

export default async function NewProposalPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params;
  const { user, org, member } = await getWorkspaceContext(workspace);
  if (!user?.email_confirmed_at) redirect("/login");
  if (!org || !member) notFound();
  return <NewProposalPageClient orgId={org.id} workspace={org.slug} />;
}
