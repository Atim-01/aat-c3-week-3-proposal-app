import { notFound, redirect } from "next/navigation";
import { dashboardErrorResponse } from "@/lib/dashboard/errors";
import { getWorkspaceContext } from "@/lib/auth/workspace-context";
import { Dashboard } from "./dashboard";

export const dynamic = "force-dynamic";

export default async function OverviewPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params;
  const { supabase, user, org, member } = await getWorkspaceContext(workspace);
  if (!user) redirect("/login");
  if (!user.email_confirmed_at) redirect("/verify");
  if (!org || !member) notFound();
  const [{ data: stats, error: statsError }, { data: proposals, error: proposalsError }] = await Promise.all([
    supabase.rpc("get_dashboard_stats", { p_org_id: org.id }),
    supabase.from("proposals").select("id,title,status,updated_at,client_id").eq("org_id", org.id).is("archived_at", null).order("updated_at", { ascending: false }).limit(5),
  ]);
  const clientIds = [...new Set((proposals ?? []).map((proposal) => proposal.client_id))];
  const { data: clients } = clientIds.length ? await supabase.from("clients").select("id,company_name").eq("org_id", org.id).in("id", clientIds) : { data: [] };
  const clientNames = new Map((clients ?? []).map((client) => [client.id, client.company_name]));
  const recent = (proposals ?? []).map((proposal) => ({
    id: proposal.id,
    title: proposal.title,
    status: proposal.status,
    updated_at: proposal.updated_at,
    client: clientNames.has(proposal.client_id) ? { company_name: clientNames.get(proposal.client_id) ?? "Client" } : null,
  }));
  const statsRecord = stats && typeof stats === "object" && !Array.isArray(stats) ? stats as Record<string, number> : null;
  return <Dashboard orgId={org.id} workspace={org.slug} name={String(user.user_metadata.full_name ?? user.email ?? "there")} role={member.role} initialStats={statsError ? null : statsRecord} initialProposals={proposalsError ? null : recent} initialStatsError={statsError ? dashboardErrorResponse(statsError.code).error : ""} initialProposalsError={proposalsError ? "Proposals could not be loaded." : ""} />;
}
