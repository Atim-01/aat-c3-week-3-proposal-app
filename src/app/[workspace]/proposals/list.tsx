"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BasketIcon, CopyIcon } from "@/components/action-icons";
import { AppDialog } from "@/components/app-dialog";
import { proposalReference, statusLabel } from "@/lib/intake/fields";
import { canDuplicateProposal } from "@/lib/proposals/duplicate";
import { DuplicateProposalDialog } from "./duplicate-proposal-dialog";
import { NewProposalDialog } from "./new-proposal-dialog";

type Proposal = {
  id: string; title: string; status: string; owner_id: string; owner_name: string; reviewer_id: string | null; reviewer_name: string;
  updated_at: string; version_no: number; reference: string; client: { company_name: string } | null;
};

export function ProposalList({ orgId, workspace, currentUserId, role }: { orgId: string; workspace: string; currentUserId: string; role: string }) {
  const wide = role === "manager" || role === "owner" || role === "admin";
  const [items, setItems] = useState<Proposal[]>([]);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [owner, setOwner] = useState("all");
  const [view, setView] = useState(wide ? "team" : "active");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<Proposal | null>(null);
  const [duplicateTarget, setDuplicateTarget] = useState<Proposal | null>(null);
  const canDuplicate = canDuplicateProposal(role);

  const load = useCallback(async () => {
    setLoading(true); setMessage("");
    const url = new URL(`/api/organizations/${orgId}/proposals`, location.origin);
    if (q.trim()) url.searchParams.set("q", q.trim());
    if (status) url.searchParams.set("status", status);
    if (view === "archived") url.searchParams.set("view", "archived");
    if (view === "my") url.searchParams.set("view", "my");
    if (view === "assigned") url.searchParams.set("view", "assigned");
    try {
      const response = await fetch(url, { cache: "no-store" });
      const data = await response.json();
      if (response.ok) setItems(data.proposals ?? []);
      else setMessage(data.error ?? "Proposals could not be loaded.");
    } catch { setMessage("Proposals could not be reached. Check your connection and retry."); }
    finally { setLoading(false); }
  }, [orgId, q, status, view]);

  useEffect(() => { const timer = setTimeout(() => void load(), q.trim() ? 180 : 0); return () => clearTimeout(timer); }, [load, q]);

  const owners = useMemo(() => [...new Set(items.map((item) => item.owner_name).filter(Boolean))], [items]);
  const visible = items.filter((item) => owner === "all" || item.owner_name === owner);

  async function archive() {
    if (!archiveTarget) return;
    setBusyId(archiveTarget.id); setMessage("");
    try {
      const response = await fetch(`/api/organizations/${orgId}/proposals/${archiveTarget.id}`, { method: "DELETE" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) setMessage(data.error ?? "Proposal could not be archived.");
      else { setMessage("Draft archived."); setArchiveTarget(null); await load(); }
    } catch { setMessage("Connection lost. Archive status could not be confirmed."); }
    finally { setBusyId(""); }
  }

  function actionFor(proposal: Proposal) {
    if ((role === "manager" || role === "owner") && proposal.reviewer_id === currentUserId && proposal.status === "in_review") return { href: `/${workspace}/proposals/${proposal.id}?tab=review`, label: "Open review" };
    if (proposal.status === "draft") return { href: `/${workspace}/proposals/${proposal.id}?tab=${proposal.owner_id === currentUserId ? "intake" : "editor"}`, label: proposal.owner_id === currentUserId ? "Continue editing" : "View draft" };
    if (proposal.status === "changes_requested" || proposal.status === "rejected" || proposal.status === "in_review") return { href: `/${workspace}/proposals/${proposal.id}?tab=review`, label: proposal.status === "in_review" ? "View review" : "View feedback" };
    if (proposal.status === "approved") return { href: `/${workspace}/proposals/${proposal.id}?tab=delivery`, label: "Deliver" };
    return { href: `/${workspace}/proposals/${proposal.id}?tab=history`, label: "View history" };
  }

  const views = wide
    ? [["team", "Team proposals"], ["my", "My proposals"], ["assigned", "Assigned reviews"], ["archived", "Archived"]]
    : [["active", "Active"], ["archived", "Archived"]];

  return (
    <div className="directory-page proposals-directory">
      <div className="page-title-row">
        <div>
          <h1>{wide ? "Team proposals" : "Proposals"}</h1>
        </div>
        {role !== "admin" && <button type="button" className="primary-button" onClick={() => setCreateOpen(true)}>+ New proposal</button>}
      </div>
      <section className="directory-card proposals-card">
        <div className="directory-toolbar proposals-toolbar">
          <div className="view-tabs" role="tablist" aria-label="Proposal views">
            {views.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={view === id} className={view === id ? "is-active" : ""} onClick={() => setView(id)}>{label}</button>)}
          </div>
          <div className="directory-filters proposals-filters">
            <label className="directory-search"><span className="sr-only">Search proposals</span><input type="search" value={q} onChange={(event) => setQ(event.target.value)} placeholder="Title, client or reference" maxLength={120} /></label>
            {wide && <label><span className="sr-only">Owner</span><select value={owner} onChange={(event) => setOwner(event.target.value)}><option value="all">All owners</option>{owners.map((name) => <option key={name}>{name}</option>)}</select></label>}
            <label><span className="sr-only">Status</span><select value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">All statuses</option>
              <option value="draft">Draft</option>
              <option value="in_review">In review</option>
              <option value="changes_requested">Changes requested</option>
              <option value="rejected">Rejected</option>
              <option value="approved">Approved</option>
              <option value="released">Released</option>
            </select></label>
          </div>
        </div>
        {message && <p className="status-banner" role="status">{message}</p>}
        {loading ? <p className="empty-state" role="status">Loading proposals…</p> : visible.length ? (
          <div className="table-scroll">
            <table className="directory-table proposals-table">
              <thead>
                <tr>
                  <th>Proposal and client</th>
                  <th>Owner / reviewer</th>
                  <th>Reference</th>
                  <th>Version</th>
                  <th>Status</th>
                  <th>Updated</th>
                  <th className="is-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((proposal) => {
                  const action = actionFor(proposal);
                  const canArchive = proposal.status === "draft" && (proposal.owner_id === currentUserId || role === "owner" || role === "admin");
                  return (
                    <tr key={proposal.id}>
                      <td>
                        <Link href={`/${workspace}/proposals/${proposal.id}`}><strong>{proposal.title}</strong></Link>
                        <div className="table-sub">{proposal.client?.company_name ?? "Client unavailable"}{proposal.owner_id === currentUserId ? " · Owned by you" : ""}</div>
                      </td>
                      <td>
                        <div>{proposal.owner_name || "Owner"}</div>
                        <div className="table-sub">Reviewer: {proposal.reviewer_name || "Not assigned"}</div>
                      </td>
                      <td className="mono-ref">{proposal.reference || proposalReference(proposal.id)}</td>
                      <td className="proposals-version">v{proposal.version_no}</td>
                      <td><span className={`status-chip status-${proposal.status}`}>{statusLabel(proposal.status)}</span></td>
                      <td className="proposals-updated">{new Date(proposal.updated_at).toLocaleString()}</td>
                      <td className="is-right">
                        <div className="directory-actions">
                          {canDuplicate && <button type="button" className="icon-action" disabled={Boolean(busyId)} aria-label={`Duplicate intake from ${proposal.title}`} title="Duplicate intake" onClick={() => setDuplicateTarget(proposal)}><CopyIcon /></button>}
                          {canArchive && <button type="button" className="icon-action is-danger" disabled={Boolean(busyId)} aria-label={`Archive ${proposal.title}`} title="Archive" onClick={() => setArchiveTarget(proposal)}><BasketIcon /></button>}
                          <Link className="text-action is-primary" href={action.href}>{action.label} →</Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="empty-state">No proposals match this view. Start with a client and a verified intake.</p>}
      </section>
      <NewProposalDialog orgId={orgId} workspace={workspace} open={createOpen} onClose={() => setCreateOpen(false)} />
      {duplicateTarget && <DuplicateProposalDialog orgId={orgId} workspace={workspace} proposalId={duplicateTarget.id} title={duplicateTarget.title} open onClose={() => setDuplicateTarget(null)} />}
      <AppDialog title={archiveTarget ? `Archive “${archiveTarget.title}”?` : "Archive proposal"} open={Boolean(archiveTarget)} onClose={() => setArchiveTarget(null)} danger>
        <p>The saved draft and history will be retained. Editing on this draft will stop.</p>
        <div className="dialog-actions">
          <button type="button" className="quiet-button" onClick={() => setArchiveTarget(null)}>Cancel</button>
          <button type="button" className="danger-button" disabled={Boolean(busyId)} onClick={() => void archive()}>{busyId ? "Archiving…" : "Archive proposal"}</button>
        </div>
      </AppDialog>
    </div>
  );
}
