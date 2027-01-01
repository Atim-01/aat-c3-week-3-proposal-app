"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { BasketIcon, PenIcon } from "@/components/action-icons";
import { AppDialog } from "@/components/app-dialog";
import { NewProposalDialog } from "../proposals/new-proposal-dialog";

type Client = { id: string; company_name: string; contact_name: string; contact_email: string; industry: string; created_by: string; archived_at: string | null };
type ClientFields = Pick<Client, "company_name" | "contact_name" | "contact_email" | "industry">;
const emptyFields: ClientFields = { company_name: "", contact_name: "", contact_email: "", industry: "" };

export function ClientPanel({ orgId, workspace }: { orgId: string; workspace: string }) {
  const [clients, setClients] = useState<Client[]>([]);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [dialogError, setDialogError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [currentUserId, setCurrentUserId] = useState("");
  const [canManage, setCanManage] = useState(false);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"active" | "archived">("active");
  const [dialog, setDialog] = useState<"add" | "edit" | "archive" | "restore" | "proposal" | null>(null);
  const [fields, setFields] = useState<ClientFields>(emptyFields);
  const [activeClient, setActiveClient] = useState<Client | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError("");
    const response = await fetch(`/api/organizations/${orgId}/clients?view=${view}`, { cache: "no-store" }).catch(() => null);
    const data = await response?.json().catch(() => ({}));
    setLoading(false);
    if (!response?.ok) { setError(data.error ?? "Clients could not be loaded."); return; }
    setClients(data.clients ?? []); setCurrentUserId(data.currentUserId); setCanManage(Boolean(data.canManage));
  }, [orgId, view]);

  useEffect(() => { const timer = setTimeout(() => void load(), 0); return () => clearTimeout(timer); }, [load]);

  const visibleClients = useMemo(() => {
    const q = search.toLocaleLowerCase().trim();
    return clients.filter((client) => `${client.company_name} ${client.contact_name} ${client.contact_email} ${client.industry}`.toLocaleLowerCase().includes(q));
  }, [clients, search]);

  const closeDialog = useCallback(() => { if (!busy) setDialog(null); }, [busy]);

  function canEdit(client: Client) { return canManage || client.created_by === currentUserId; }

  function openAdd() { setFields(emptyFields); setDialogError(""); setError(""); setDialog("add"); }
  function openEdit(client: Client) {
    setActiveClient(client);
    setFields({ company_name: client.company_name, contact_name: client.contact_name, contact_email: client.contact_email, industry: client.industry });
    setDialogError(""); setError(""); setDialog("edit");
  }

  async function saveClient(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setDialogError(""); setMessage("");
    const payload = { companyName: fields.company_name, contactName: fields.contact_name, contactEmail: fields.contact_email, industry: fields.industry };
    const response = dialog === "edit" && activeClient
      ? await fetch(`/api/organizations/${orgId}/clients/${activeClient.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) })
      : await fetch(`/api/organizations/${orgId}/clients`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const data = await response.json().catch(() => ({}));
    setBusy(false);
    if (!response.ok) { setDialogError(data.error ?? "Client was not saved."); return; }
    setDialog(null); setFields(emptyFields); setActiveClient(null);
    setMessage(dialog === "edit" ? "Client updated." : "Client saved.");
    await load();
  }

  async function archiveClient() {
    if (!activeClient) return;
    setBusy(true); setDialogError("");
    const response = await fetch(`/api/organizations/${orgId}/clients/${activeClient.id}`, { method: "DELETE" });
    const data = await response.json().catch(() => ({}));
    setBusy(false);
    if (!response.ok) { setDialogError(data.error ?? "Client could not be archived."); return; }
    setDialog(null); setActiveClient(null); setMessage("Client archived. Existing proposals keep their client snapshot.");
    await load();
  }

  async function restoreClient() {
    if (!activeClient) return;
    setBusy(true); setDialogError("");
    const response = await fetch(`/api/organizations/${orgId}/clients/${activeClient.id}/restore`, { method: "POST" });
    const data = await response.json().catch(() => ({}));
    setBusy(false);
    if (!response.ok) { setDialogError(data.error ?? "Client could not be restored."); return; }
    setDialog(null); setActiveClient(null); setMessage("Client restored. Linked proposals and history were kept.");
    setView("active");
    if (view === "active") await load();
  }

  return (
    <div className="directory-page">
      <div className="page-title-row">
        <div>
          <h1>Clients</h1>
        </div>
        <button type="button" className="primary-button" onClick={openAdd}>+ Add client</button>
      </div>
      <section className="directory-card">
        <div className="directory-toolbar">
          <div className="view-tabs" role="tablist" aria-label="Client views">
            <button type="button" role="tab" aria-selected={view === "active"} className={view === "active" ? "is-active" : ""} onClick={() => setView("active")}>Active</button>
            <button type="button" role="tab" aria-selected={view === "archived"} className={view === "archived" ? "is-active" : ""} onClick={() => setView("archived")}>Archived</button>
          </div>
          <label className="directory-search">Search clients
            <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Company, contact, email or industry" />
          </label>
        </div>
        {message && <p className="status-banner is-success" role="status">{message}</p>}
        {error && <p className="status-banner is-error" role="alert">{error}</p>}
        {loading ? <p className="empty-state" role="status">Loading clients…</p> : visibleClients.length ? (
          <div className="table-scroll">
            <table className="directory-table">
              <thead>
                <tr>
                  <th>Company</th>
                  <th>Primary contact</th>
                  <th>Email</th>
                  <th>Industry</th>
                  <th className="is-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibleClients.map((client) => (
                  <tr key={client.id}>
                    <td><strong>{client.company_name}</strong></td>
                    <td>{client.contact_name || "—"}</td>
                    <td>{client.contact_email || "—"}</td>
                    <td>{client.industry || "—"}</td>
                    <td className="is-right directory-actions">
                      {canEdit(client) && view === "active" && <button type="button" className="icon-action" aria-label={`Edit ${client.company_name}`} title="Edit" onClick={() => openEdit(client)}><PenIcon /></button>}
                      {canEdit(client) && view === "active" && <button type="button" className="icon-action is-danger" aria-label={`Archive ${client.company_name}`} title="Archive" onClick={() => { setActiveClient(client); setDialogError(""); setDialog("archive"); }}><BasketIcon /></button>}
                      {canEdit(client) && view === "archived" && <button type="button" className="text-action is-primary" onClick={() => { setActiveClient(client); setDialogError(""); setDialog("restore"); }}>Restore client</button>}
                      {view === "active" && <button type="button" className="text-action is-primary" onClick={() => { setActiveClient(client); setDialog("proposal"); }}>New proposal →</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="empty-state">{clients.length ? "No clients match your search." : view === "archived" ? "No archived clients." : "No clients yet. Add one to start a proposal draft."}</p>}
      </section>

      <AppDialog title={dialog === "edit" ? "Edit client" : "Add client"} open={dialog === "add" || dialog === "edit"} onClose={closeDialog}>
        <form className="dialog-form" onSubmit={(event) => void saveClient(event)}>
          <label><span>Company name <span className="required-mark">*</span></span><input required minLength={2} maxLength={160} value={fields.company_name} onChange={(event) => setFields({ ...fields, company_name: event.target.value })} /></label>
          <label><span>Primary contact <span className="required-mark">*</span></span><input required maxLength={120} value={fields.contact_name} onChange={(event) => setFields({ ...fields, contact_name: event.target.value })} /></label>
          <label><span>Contact email</span><input type="email" maxLength={320} value={fields.contact_email} onChange={(event) => setFields({ ...fields, contact_email: event.target.value })} /></label>
          <label><span>Industry</span><input maxLength={120} value={fields.industry} onChange={(event) => setFields({ ...fields, industry: event.target.value })} /></label>
          {dialogError && <p className="status-banner is-error" role="alert">{dialogError}</p>}
          <div className="dialog-actions">
            <button type="button" className="quiet-button" onClick={closeDialog} disabled={busy}>Cancel</button>
            <button className="primary-button" disabled={busy}>{busy ? "Saving…" : dialog === "edit" ? "Save changes" : "Save client"}</button>
          </div>
        </form>
      </AppDialog>

      <AppDialog title={activeClient ? `Archive ${activeClient.company_name}?` : "Archive client"} open={dialog === "archive"} onClose={closeDialog} danger>
        <p>Archived clients cannot be used for a new proposal.</p>
        {dialogError && <p className="status-banner is-error" role="alert">{dialogError}</p>}
        <div className="dialog-actions">
          <button type="button" className="quiet-button" onClick={closeDialog} disabled={busy}>Cancel</button>
          <button type="button" className="danger-button" disabled={busy} onClick={() => void archiveClient()}>{busy ? "Archiving…" : "Archive client"}</button>
        </div>
      </AppDialog>

      <AppDialog title={activeClient ? `Restore ${activeClient.company_name}?` : "Restore client"} open={dialog === "restore"} onClose={closeDialog}>
        <p>Linked proposals and history stay in place.</p>
        {dialogError && <p className="status-banner is-error" role="alert">{dialogError}</p>}
        <div className="dialog-actions">
          <button type="button" className="quiet-button" onClick={closeDialog} disabled={busy}>Cancel</button>
          <button type="button" className="primary-button" disabled={busy} onClick={() => void restoreClient()}>{busy ? "Restoring…" : "Restore client"}</button>
        </div>
      </AppDialog>

      <NewProposalDialog orgId={orgId} workspace={workspace} open={dialog === "proposal"} initialClientId={activeClient?.id} onClose={() => setDialog(null)} />
    </div>
  );
}
