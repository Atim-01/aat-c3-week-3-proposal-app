"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AppDialog } from "@/components/app-dialog";
// Autofill / CSV import is paused for now.
// import { GOOGLE_FORM_HEADERS, INTAKE_FIELD_KEYS, INTAKE_FIELD_LABELS } from "@/lib/intake/fields";
import { defaultCommercial } from "@/lib/intake/validate";

type Client = { id: string; company_name: string; contact_name: string; contact_email: string };
// type PreviewRow = {
//   rowNumber: number;
//   intake: Record<string, string>;
//   commercial: Record<string, unknown>;
//   commercialConfirmed: boolean;
//   issues: { field: string; message: string }[];
//   missing: string[];
//   clientMatch: Client | null;
//   clientMatchKind: string;
// };

export function NewProposalDialog(props: { orgId: string; workspace: string; open: boolean; initialClientId?: string; onClose: () => void }) {
  const router = useRouter();
  const [clients, setClients] = useState<Client[]>([]);
  // const [method, setMethod] = useState<"manual" | "import">("manual");
  const [clientId, setClientId] = useState(props.initialClientId ?? "");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  // const [previewRows, setPreviewRows] = useState<PreviewRow[]>([]);
  // const [unknownHeaders, setUnknownHeaders] = useState<string[]>([]);
  // const [selectedRow, setSelectedRow] = useState(0);
  // const [confirmReplace, setConfirmReplace] = useState(false);
  // const [createClient, setCreateClient] = useState(false);
  // const [newClient, setNewClient] = useState({ company_name: "", contact_name: "", contact_email: "", industry: "" });

  useEffect(() => {
    if (!props.open) return;
    const timer = window.setTimeout(() => {
      void fetch(`/api/organizations/${props.orgId}/clients`, { cache: "no-store" }).then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (response.ok) {
          const next = (data.clients ?? []) as Client[];
          setClients(next);
          setClientId((current) => current || props.initialClientId || next[0]?.id || "");
        } else setMessage(data.error ?? "Clients could not be loaded.");
      }).catch(() => setMessage("Clients could not be loaded."));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [props.open, props.orgId, props.initialClientId]);

  function resetAndClose() {
    // setMethod("manual"); setTitle(""); setMessage(""); setPreviewRows([]); setUnknownHeaders([]); setSelectedRow(0); setConfirmReplace(false); setCreateClient(false); setClientId(props.initialClientId ?? "");
    setTitle(""); setMessage(""); setClientId(props.initialClientId ?? "");
    props.onClose();
  }

  // const selected = previewRows[selectedRow];
  const selectedClient = clients.find((client) => client.id === clientId);

  // const mapping = useMemo(() => INTAKE_FIELD_KEYS.map((key) => ({ field: key, label: INTAKE_FIELD_LABELS[key], header: GOOGLE_FORM_HEADERS[key] })), []);

  // async function uploadCsv(file?: File) {
  //   if (!file) return;
  //   setBusy(true); setMessage("Reading CSV responses…");
  //   const body = new FormData(); body.set("file", file);
  //   const response = await fetch(`/api/organizations/${props.orgId}/intake/csv`, { method: "POST", body }).catch(() => null);
  //   const data = await response?.json().catch(() => ({}));
  //   setBusy(false);
  //   if (!response?.ok) { setMessage(data.error ?? "The CSV could not be parsed."); return; }
  //   const rows = (data.preview?.rows ?? []) as PreviewRow[];
  //   setPreviewRows(rows); setUnknownHeaders(data.preview?.unknownHeaders ?? []); setSelectedRow(0);
  //   if (rows[0]?.clientMatch?.id) setClientId(rows[0].clientMatch.id);
  //   setMessage(rows.length ? `${rows.length} response${rows.length === 1 ? "" : "s"} parsed. Review the mapped fields before creating a draft.` : "No responses were found in this CSV.");
  // }

  // async function ensureClient(): Promise<string | null> {
  //   if (!createClient) return clientId || null;
  //   const response = await fetch(`/api/organizations/${props.orgId}/clients`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ companyName: newClient.company_name, contactName: newClient.contact_name, contactEmail: newClient.contact_email, industry: newClient.industry }) });
  //   const data = await response.json().catch(() => ({}));
  //   if (!response.ok) { setMessage(data.error ?? "Client could not be created."); return null; }
  //   return String(data.clientId ?? "");
  // }

  async function createDraft() {
    if (title.trim().length < 2) { setMessage("Enter a proposal title of at least two characters."); return; }
    // if (method === "import") {
    //   if (!selected) { setMessage("Upload a CSV and select a response first."); return; }
    //   if (unknownHeaders.length) { setMessage("Remove unknown CSV columns or use the downloadable template before importing."); return; }
    //   if (selected.issues.some((issue) => issue.field !== "csv")) { setMessage("Fix the highlighted field issues before creating a draft."); return; }
    //   if (!confirmReplace) { setMessage("Confirm that imported values will prefill the new draft intake."); return; }
    // }
    setBusy(true); setMessage("");
    // const resolvedClientId = await ensureClient();
    const resolvedClientId = clientId || null;
    if (!resolvedClientId) { setBusy(false); setMessage("Select an active client or create one before continuing."); return; }
    const client = clients.find((item) => item.id === resolvedClientId);
    // const intake = method === "import" && selected ? {
    //   ...selected.intake,
    //   company_name: selected.intake.company_name || client?.company_name || newClient.company_name,
    //   client_name: selected.intake.client_name || client?.contact_name || newClient.contact_name,
    //   client_email: selected.intake.client_email || client?.contact_email || newClient.contact_email,
    // } : {
    const intake = {
      client_name: client?.contact_name ?? "",
      client_email: client?.contact_email ?? "",
      company_name: client?.company_name ?? "",
      date_of_call: "",
      salesperson_name: "",
      client_needs_summary: "",
      project_scope: "",
      goals_and_objectives: "",
      recommended_services: "",
      proposed_timeline: "",
      estimated_pricing: "",
    };
    // const commercial = method === "import" && selected?.commercialConfirmed ? selected.commercial : defaultCommercial("USD");
    const commercial = defaultCommercial("USD");
    const response = await fetch(`/api/organizations/${props.orgId}/proposals`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientId: resolvedClientId, title: title.trim(), intake, commercial }) }).catch(() => null);
    const data = await response?.json().catch(() => ({}));
    setBusy(false);
    if (!response?.ok) { setMessage(data?.error ?? "The draft could not be created."); return; }
    resetAndClose();
    router.push(`/${props.workspace}/proposals/${data.proposalId}?tab=intake`);
  }

  return (
    <AppDialog title="New proposal" open={props.open} onClose={resetAndClose} wide>
      {/* Autofill / CSV import is paused for now.
      <div className="intake-method-tabs" role="tablist" aria-label="Intake method">
        <button type="button" role="tab" aria-selected={method === "manual"} className={method === "manual" ? "is-active" : ""} onClick={() => setMethod("manual")}>Manual entry</button>
        <button type="button" role="tab" aria-selected={method === "import"} className={method === "import" ? "is-active" : ""} onClick={() => setMethod("import")}>Import client requirements</button>
      </div>
      */}
      <div className="dialog-form">
        <label><span>Proposal title <span className="required-mark">*</span></span><input maxLength={180} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Operations workflow assessment" /></label>
        {/* {!createClient && ( */}
        <label><span>Active client <span className="required-mark">*</span></span>
          <select value={clientId} onChange={(event) => setClientId(event.target.value)}>
            <option value="">Select a client</option>
            {clients.map((client) => <option key={client.id} value={client.id}>{client.company_name}</option>)}
          </select>
        </label>
        {/* )} */}
        {/* {method === "manual" && ( */}
        {/* )} */}
        {/* {method === "import" && <>
          <p className="form-hint">Import only prefills intake fields. It does not generate, submit, approve or deliver a proposal, and it does not call an AI provider.</p>
          <p><a className="text-action is-primary" href={`/api/organizations/${props.orgId}/intake/csv`}>Download CSV template</a></p>
          <details className="mapping-help">
            <summary>Google Form question mapping</summary>
            <p>Export responses from Google Sheets as CSV. Use these exact question titles as column headers:</p>
            <ul>{mapping.map((item) => <li key={item.field}><strong>{item.header}</strong> → {item.label}</li>)}</ul>
            <p>Timestamp and Email Address columns are ignored. Optional commercial columns: pricing_kind, currency, line_item_description, quantity, unit_price, discount, tax_percent, range_min, range_max. Amounts in notes stay unverified until you confirm them in intake.</p>
          </details>
          <label>Upload CSV<input type="file" accept=".csv,text/csv" onChange={(event) => { void uploadCsv(event.target.files?.[0]); event.currentTarget.value = ""; }} /></label>
          {previewRows.length > 1 && <label>Select response
            <select value={selectedRow} onChange={(event) => { const index = Number(event.target.value); setSelectedRow(index); if (previewRows[index]?.clientMatch?.id) setClientId(previewRows[index].clientMatch!.id); }}>
              {previewRows.map((row, index) => <option key={row.rowNumber} value={index}>Row {row.rowNumber}: {row.intake.company_name || row.intake.client_name || "Untitled response"}</option>)}
            </select>
          </label>}
          {selected && <div className="import-preview">
            <h3>Parsed response</h3>
            {unknownHeaders.length > 0 && <p className="status-banner is-error">Unknown columns: {unknownHeaders.join(", ")}</p>}
            <dl>{INTAKE_FIELD_KEYS.filter((key) => key !== "salesperson_name").map((key) => <div key={key}><dt>{INTAKE_FIELD_LABELS[key]}</dt><dd>{selected.intake[key] || <span className="missing-field">Missing</span>}</dd></div>)}</dl>
            {selected.missing.length > 0 && <p className="form-hint">Missing fields can stay blank and be completed in intake: {selected.missing.map((key) => INTAKE_FIELD_LABELS[key as keyof typeof INTAKE_FIELD_LABELS] ?? key).join(", ")}.</p>}
            {selected.issues.length > 0 && <ul className="issue-list">{selected.issues.map((issue) => <li key={`${issue.field}-${issue.message}`}>{issue.message}</li>)}</ul>}
            <p className="form-hint">{selected.clientMatch ? `Matched workspace client: ${selected.clientMatch.company_name}.` : "No matching client was found. Select an existing client or create one."}</p>
            {!selected.commercialConfirmed && <p className="form-hint">Verified commercial amounts were not imported. Pricing will start as TBD.</p>}
            <label className="check-label"><input type="checkbox" checked={confirmReplace} onChange={(event) => setConfirmReplace(event.target.checked)} /> I confirm these imported values will prefill the new draft. Existing intake is empty until this draft is created.</label>
          </div>}
          {selected && !selected.clientMatch && <label className="check-label"><input type="checkbox" checked={createClient} onChange={(event) => { setCreateClient(event.target.checked); if (event.target.checked) setNewClient({ company_name: selected.intake.company_name, contact_name: selected.intake.client_name, contact_email: selected.intake.client_email, industry: "" }); }} /> Create a new client from this response</label>}
          {createClient && <>
            <label><span>Company name <span className="required-mark">*</span></span><input value={newClient.company_name} onChange={(event) => setNewClient({ ...newClient, company_name: event.target.value })} /></label>
            <label><span>Primary contact <span className="required-mark">*</span></span><input value={newClient.contact_name} onChange={(event) => setNewClient({ ...newClient, contact_name: event.target.value })} /></label>
            <label>Contact email<input type="email" value={newClient.contact_email} onChange={(event) => setNewClient({ ...newClient, contact_email: event.target.value })} /></label>
            <label>Industry<input value={newClient.industry} onChange={(event) => setNewClient({ ...newClient, industry: event.target.value })} /></label>
          </>}
        </>} */}
        {/* {selectedClient && method === "manual" && ( */}
        {selectedClient && <p className="form-hint">Client contact: {selectedClient.contact_name}{selectedClient.contact_email ? ` · ${selectedClient.contact_email}` : ""}</p>}
        {/* )} */}
        {message && <p className="status-banner" role="status">{message}</p>}
        <div className="dialog-actions">
          <button type="button" className="quiet-button" onClick={resetAndClose}>Cancel</button>
          <button type="button" className="primary-button" disabled={busy} onClick={() => void createDraft()}>{busy ? "Creating draft…" : "Create and open intake"}</button>
        </div>
      </div>
    </AppDialog>
  );
}
