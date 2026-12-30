"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
type Client = { id: string; company_name: string; contact_name: string; contact_email: string };
export function NewProposalForm({ orgId, workspace, clients }: { orgId: string; workspace: string; clients: Client[] }) {
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState(""); const router = useRouter();
  const [selectedClientId, setSelectedClientId] = useState(clients[0]?.id ?? "");
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = event.currentTarget; const fields = new FormData(form); setBusy(true); setMessage("");
    const value = (name: string) => String(fields.get(name) ?? "");
    const selectedClient = clients.find((client) => client.id === selectedClientId);
    const body = { clientId: value("clientId"), title: value("title"), intake: { client_name: value("client_name"), client_email: value("client_email"), company_name: selectedClient?.company_name ?? "", date_of_call: value("date_of_call"), salesperson_name: "", client_needs_summary: value("client_needs_summary"), project_scope: value("project_scope"), goals_and_objectives: value("goals_and_objectives"), recommended_services: value("recommended_services"), proposed_timeline: value("proposed_timeline"), estimated_pricing: value("estimated_pricing") }, commercial: { kind: "tbd", currency: value("currency") || "USD", items: [] } };
    const response = await fetch(`/api/organizations/${orgId}/proposals`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null); const data = await response?.json().catch(() => ({})); setBusy(false);
    if (!response?.ok) { setMessage(data?.error ?? "Connection failed. Your entries are still on this page; retry when connected."); return; }
    router.push(`/${workspace}/proposals/${data.proposalId}`);
  }
  return <form className="intake-form" onSubmit={submit}>
    <div className="form-grid"><label>Client record<select name="clientId" required value={selectedClientId} onChange={(e) => setSelectedClientId(e.target.value)}><option value="" disabled>Select a client</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.company_name}</option>)}</select></label><label>Proposal title<input name="title" minLength={2} maxLength={180} required placeholder="e.g. Operations workflow assessment" /></label></div>
    <details open><summary>Client and discovery</summary><p className="form-hint">Company name: {clients.find((client) => client.id === selectedClientId)?.company_name ?? "Select a client"}</p><div className="form-grid"><label>Client contact name<input name="client_name" maxLength={120} defaultValue={clients[0]?.contact_name ?? ""} /></label><label>Client email<input type="email" name="client_email" maxLength={320} defaultValue={clients[0]?.contact_email ?? ""} /></label><label>Date of call<input name="date_of_call" type="date" /></label></div><label>Summary of client needs<textarea name="client_needs_summary" rows={4} maxLength={16000} /></label></details>
    <details open><summary>Project scope and outcomes</summary><label>Project scope<textarea name="project_scope" rows={4} maxLength={16000} /></label><label>Goals and objectives<textarea name="goals_and_objectives" rows={3} maxLength={12000} /></label><label>Recommended services or deliverables<textarea name="recommended_services" rows={3} maxLength={12000} /></label><label>Proposed timeline<textarea name="proposed_timeline" rows={2} maxLength={4000} /></label></details>
    <details open><summary>Commercial details</summary><div className="form-grid"><label>Currency<select name="currency" defaultValue="USD"><option>USD</option><option>NGN</option><option>GBP</option><option>EUR</option></select></label><label>Estimated pricing notes<input name="estimated_pricing" maxLength={3000} placeholder="Optional notes; canonical amount remains TBD" /></label></div><p className="form-hint">No amount is inferred. A verified fixed price or range can be entered in the draft.</p></details>
    <button className="primary-button" disabled={busy}>{busy ? "Creating draft…" : "Create draft"}</button><p role="status">{message}</p>
  </form>;
}
