"use client";

import { useState } from "react";
import { proposalReference, statusLabel } from "@/lib/intake/fields";
import { formatCanonicalCommercial } from "@/lib/proposals/commercial-presentation";
import { PdfExportPanel } from "./pdf-export-panel";
import { DeliveryPanel } from "./delivery-panel";
import { RevisionButton } from "./revision-button";
import { DuplicateProposalButton } from "../duplicate-proposal-dialog";
import { ReviewDecisionPanel } from "../../review/review-decision-panel";
import type { ProposalSection } from "@/lib/db/database.types";

type Entry = Record<string, unknown>;
function record(value: unknown): Entry { return value && typeof value === "object" && !Array.isArray(value) ? value as Entry : {}; }
const labels: Record<string, string> = { executive_summary: "Executive summary", objectives: "Objectives", solution: "Solution", scope: "Scope", deliverables: "Deliverables", timeline: "Timeline", investment: "Investment", assumptions: "Assumptions", terms: "Terms", next_steps: "Next steps" };
const order = Object.keys(labels);
type Tab = "intake" | "editor" | "review" | "delivery" | "history";

export function FrozenWorkspace(props: { orgId: string; workspace: string; proposalId: string; versionId: string; versionNo: number; status: string; title: string; clientName: string; ownerName: string; reviewerName: string; snapshot: unknown; snapshotHash: string; ownerId: string; currentUserId: string; history: unknown; canExport: boolean; canResolveDelivery: boolean; canDuplicate: boolean; initialTab?: string; canDecide: boolean; canReassign?: boolean; reviewers?: { user_id: string; full_name: string; role: string }[] }) {
  const [tab, setTab] = useState<Tab>(["intake", "editor", "review", "delivery", "history"].includes(props.initialTab ?? "") ? props.initialTab as Tab : props.status === "approved" || props.status === "released" ? "delivery" : "review");
  const snapshot = record(props.snapshot);
  const client = record(snapshot.client);
  const sections = (Array.isArray(snapshot.sections) ? snapshot.sections : []) as ProposalSection[];
  const history = Array.isArray(props.history) ? props.history as Entry[] : [];
  const canDecide = props.canDecide;

  const preview = <div className="document-preview">
    <div className="document-hero">
      <p>Prepared for</p>
      <h2>{String(client.companyName ?? props.clientName)}</h2>
      <p>{props.title} · {proposalReference(props.proposalId)} · version {props.versionNo}</p>
    </div>
    {order.map((key) => {
      const section = sections.find((item) => item.key === key);
      if (key === "investment") {
        const commercial = record(snapshot.commercial);
        const frozenInvestment = section?.body ?? "";
        const body = commercial.kind === "fixed" || commercial.kind === "range" || !frozenInvestment.startsWith("Currency:") ? formatCanonicalCommercial(commercial) : frozenInvestment;
        return <article key={key}><h3>{labels[key]}</h3><pre className="frozen-commercial">{body}</pre></article>;
      }
      if (!section) return null;
      return <article key={key}><h3>{labels[key]}</h3><p className="frozen-body">{section.body}</p></article>;
    })}
  </div>;

  return <div className="proposal-workspace">
    <header className="workspace-hero">
      <div>
        <div className="hero-meta"><span className="mono-ref">{proposalReference(props.proposalId)}</span><span>Version {props.versionNo}</span><span className={`status-chip status-${props.status}`}>{statusLabel(props.status)}</span></div>
        <h1>{props.title}</h1>
        <p>{props.clientName} · Owner: {props.ownerName} · Reviewer: {props.reviewerName || "Not assigned"}</p>
      </div>
      <div className="hero-actions">
        <span className="save-badge">Read-only · frozen version</span>
        {props.canDuplicate && <DuplicateProposalButton orgId={props.orgId} workspace={props.workspace} proposalId={props.proposalId} title={props.title} />}
        {props.ownerId === props.currentUserId && ["approved", "released", "changes_requested", "rejected"].includes(props.status) && <RevisionButton orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} snapshotHash={props.snapshotHash} />}
      </div>
    </header>
    <div className="workspace-tabs" role="tablist" aria-label="Proposal workspace">
      {([["intake", "Intake"], ["editor", "Editor"], ["review", "Review"], ["delivery", "Delivery"], ["history", "History"]] as const).map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "is-active" : ""} onClick={() => setTab(id)}>{label}</button>)}
    </div>
    {(tab === "intake" || tab === "editor") && <section className="team-section"><h2>{tab === "intake" ? "Submitted intake" : "Submitted proposal"}</h2>{preview}</section>}
    {tab === "review" && <div className="review-layout">{preview}<aside className="team-section"><h2>Review and decision</h2><p>Reviewer: {props.reviewerName || "Not assigned"}</p>{props.status === "in_review" ? <ReviewDecisionPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} expectedHash={props.snapshotHash} canDecide={canDecide} canReassign={Boolean(props.canReassign)} reviewers={props.reviewers ?? []} /> : <p className="form-hint">{statusLabel(props.status)}</p>}</aside></div>}
    {tab === "delivery" && <div className="review-layout">{preview}<aside>{props.canExport && ["approved", "released"].includes(props.status) ? <><PdfExportPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} /><DeliveryPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} canResolve={props.canResolveDelivery} /></> : <section className="team-section"><h2>Delivery</h2><p>Export and delivery are not available for this account.</p></section>}</aside></div>}
    {tab === "history" && <section className="team-section"><h2>Version history</h2>{history.length ? history.map((item) => <div className="file-row" key={String(item.versionId)}><strong>Version {String(item.versionNo)}</strong><small>{statusLabel(String(item.status ?? ""))} · revision {String(item.revision ?? "")}</small></div>) : <p className="empty-state">No earlier submitted versions.</p>}</section>}
  </div>;
}
