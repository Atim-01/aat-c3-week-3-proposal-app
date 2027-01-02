import { notFound, redirect } from "next/navigation";
import { getWorkspaceContext } from "@/lib/auth/workspace-context";
import { liveProposalEmailEnabled, readSmtpSettings } from "@/lib/delivery/config";
import { entries, record } from "@/lib/operations/overview";
import { OperationsDashboard } from "./dashboard";

export const dynamic = "force-dynamic";

type GenerationRow = {
  id: string;
  proposal_id: string;
  kind: string;
  section_key: string | null;
  status: string;
  last_error_code: string | null;
  updated_at: string;
};

export default async function OperationsPage({ params }: { params: Promise<{ workspace: string }> }) {
  const { workspace } = await params;
  const { supabase, user, org, member } = await getWorkspaceContext(workspace);
  if (!user?.email_confirmed_at) redirect("/login");
  if (!org || !member || !["owner", "admin", "manager"].includes(member.role)) notFound();

  const { data, error } = await supabase.rpc("get_phase5_operations_overview", { p_org_id: org.id });
  if (error) notFound();
  const overview = record(data);
  overview.liveEmailConfigured = readSmtpSettings() !== null;
  overview.liveEmailEnabled = liveProposalEmailEnabled();
  const unresolved = entries(record(overview.delivery).recent);

  const [generationResult, pdfResult, fileResult, proposalResult, generationCountResult, pdfCountResult, fileCountResult] = await Promise.all([
    supabase.from("generation_operations").select("id,proposal_id,kind,section_key,status,last_error_code,updated_at").eq("org_id", org.id).in("kind", ["generate_full", "regenerate_section"]).order("updated_at", { ascending: false }).limit(40),
    supabase.from("generation_operations").select("id,proposal_id,kind,section_key,status,last_error_code,updated_at").eq("org_id", org.id).eq("kind", "export_pdf").order("updated_at", { ascending: false }).limit(40),
    supabase.from("supporting_files").select("id,proposal_id,original_name,state,updated_at").eq("org_id", org.id).order("updated_at", { ascending: false }).limit(80),
    supabase.from("proposals").select("id,title,client_id,status,updated_at").eq("org_id", org.id).is("archived_at", null).order("updated_at", { ascending: false }).limit(40),
    supabase.from("generation_operations").select("status").eq("org_id", org.id).in("kind", ["generate_full", "regenerate_section"]),
    supabase.from("generation_operations").select("status").eq("org_id", org.id).eq("kind", "export_pdf"),
    supabase.from("supporting_files").select("state").eq("org_id", org.id),
  ]);

  const generationRows = (generationResult.data ?? []) as GenerationRow[];
  const pdfRows = (pdfResult.data ?? []) as GenerationRow[];
  const fileRows = fileResult.data ?? [];
  const generationCountRows = generationCountResult.data ?? generationRows;
  const pdfCountRows = pdfCountResult.data ?? pdfRows;
  const fileCountRows = fileCountResult.data ?? fileRows;
  const proposalRows = proposalResult.data ?? [];
  const clientIds = [...new Set(proposalRows.map((proposal) => proposal.client_id))];
  const { data: clients } = clientIds.length ? await supabase.from("clients").select("id,company_name").eq("org_id", org.id).in("id", clientIds) : { data: [] };
  const clientNames = new Map((clients ?? []).map((client) => [client.id, client.company_name]));
  const proposals = new Map(proposalRows.map((proposal) => [proposal.id, { id: proposal.id, title: proposal.title, clientName: clientNames.get(proposal.client_id) ?? "Client" }]));

  const historyProposalIds = [...new Set([
    ...unresolved.map((item) => String(item.proposalId ?? "")).filter(Boolean),
    ...proposalRows.filter((proposal) => ["approved", "released"].includes(proposal.status)).map((proposal) => proposal.id),
    ...pdfRows.map((row) => row.proposal_id),
  ])].slice(0, 20);

  const historyResults = await Promise.all(historyProposalIds.map(async (proposalId) => {
    const result = await supabase.rpc("list_proposal_delivery_history", { p_org_id: org.id, p_proposal_id: proposalId, p_limit: 10 });
    return result.error ? [] : entries(result.data).map((item) => ({
      operationId: String(item.operationId ?? ""),
      proposalId,
      channel: String(item.channel ?? ""),
      status: String(item.status ?? ""),
      updatedAt: String(item.createdAt ?? item.acceptedAt ?? item.deliveredAt ?? ""),
      errorCode: item.errorCode ? String(item.errorCode) : null,
    }));
  }));

  const deliveryHistory = [...historyResults.flat(), ...unresolved.map((item) => ({
    operationId: String(item.operationId ?? ""),
    proposalId: String(item.proposalId ?? ""),
    channel: String(item.channel ?? ""),
    status: String(item.status ?? ""),
    updatedAt: String(item.updatedAt ?? ""),
    errorCode: item.errorCode ? String(item.errorCode) : null,
  }))]
    .filter((item, index, list) => item.operationId && list.findIndex((entry) => entry.operationId === item.operationId) === index)
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));

  const missingProposalIds = [...new Set([
    ...generationRows.map((row) => row.proposal_id),
    ...pdfRows.map((row) => row.proposal_id),
    ...fileRows.map((row) => row.proposal_id),
    ...deliveryHistory.map((row) => row.proposalId),
  ])].filter((id) => id && !proposals.has(id));
  if (missingProposalIds.length) {
    const { data: extraProposals } = await supabase.from("proposals").select("id,title,client_id").eq("org_id", org.id).in("id", missingProposalIds);
    const extraClientIds = [...new Set((extraProposals ?? []).map((proposal) => proposal.client_id).filter((id) => !clientNames.has(id)))];
    if (extraClientIds.length) {
      const { data: extraClients } = await supabase.from("clients").select("id,company_name").eq("org_id", org.id).in("id", extraClientIds);
      for (const client of extraClients ?? []) clientNames.set(client.id, client.company_name);
    }
    for (const proposal of extraProposals ?? []) {
      proposals.set(proposal.id, { id: proposal.id, title: proposal.title, clientName: clientNames.get(proposal.client_id) ?? "Client" });
    }
  }

  const loadWarning = [generationResult.error, pdfResult.error, fileResult.error, proposalResult.error, generationCountResult.error, pdfCountResult.error, fileCountResult.error].some(Boolean)
    ? "Some operational activity could not be loaded. Summary figures from the workspace overview are still shown."
    : "";

  return <OperationsDashboard
    workspace={org.slug}
    workspaceName={org.display_name}
    role={member.role}
    overview={overview}
    generationRows={generationRows}
    pdfRows={pdfRows}
    fileRows={fileRows}
    generationCountRows={generationCountRows}
    pdfCountRows={pdfCountRows}
    fileCountRows={fileCountRows}
    deliveryHistory={deliveryHistory}
    proposals={proposals}
    loadWarning={loadWarning}
  />;
}
