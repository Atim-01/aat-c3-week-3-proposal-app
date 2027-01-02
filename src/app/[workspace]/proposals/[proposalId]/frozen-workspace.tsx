"use client";

import { useState } from "react";
import { proposalReference, statusLabel } from "@/lib/intake/fields";
import { formatCanonicalCommercial } from "@/lib/proposals/commercial-presentation";
import { previewTermsBody } from "@/lib/proposals/canonical-sections";
import { PdfExportPanel } from "./pdf-export-panel";
import { DeliveryPanel } from "./delivery-panel";
import { RevisionButton } from "./revision-button";
import { DuplicateProposalButton } from "../duplicate-proposal-dialog";
import { ReviewDecisionPanel } from "../../review/review-decision-panel";
import { ProposalDocumentPreview, proposalSectionLabels, proposalSectionOrder, statusBadgeClass } from "./proposal-preview";
import { ProposalHistoryView } from "./history-view";
import { DemoIcon } from "./demo-icons";
import type { ProposalSection } from "@/lib/db/database.types";

type Entry = Record<string, unknown>;
function record(value: unknown): Entry { return value && typeof value === "object" && !Array.isArray(value) ? value as Entry : {}; }
type Tab = "intake" | "editor" | "review" | "delivery" | "history";

export function FrozenWorkspace(props: { orgId: string; workspace: string; proposalId: string; versionId: string; versionNo: number; status: string; title: string; clientName: string; ownerName: string; reviewerName: string; snapshot: unknown; snapshotHash: string; ownerId: string; currentUserId: string; history: unknown; canExport: boolean; canResolveDelivery: boolean; canDuplicate: boolean; initialTab?: string; canDecide: boolean; canReassign?: boolean; reviewers?: { user_id: string; full_name: string; role: string }[] }) {
  const [tab, setTab] = useState<Tab>(["intake", "editor", "review", "delivery", "history"].includes(props.initialTab ?? "") ? props.initialTab as Tab : props.status === "approved" || props.status === "released" ? "delivery" : "review");
  const [reviewSection, setReviewSection] = useState(0);
  const snapshot = record(props.snapshot);
  const client = record(snapshot.client);
  const salesperson = record(snapshot.salesperson);
  const sections = (Array.isArray(snapshot.sections) ? snapshot.sections : []) as ProposalSection[];
  const approved = props.status === "approved" || props.status === "released";
  const preview = <ProposalDocumentPreview title={props.title} company={String(client.companyName ?? props.clientName)} contact={String(client.contactName ?? "")} email={String(client.contactEmail ?? "")} salesperson={String(salesperson.displayName ?? props.ownerName)} versionNo={props.versionNo} sections={sections} commercial={snapshot.commercial} />;
  const currentKey = proposalSectionOrder[Math.min(reviewSection, proposalSectionOrder.length - 1)] ?? "executive_summary";
  const currentSection = sections.find((item) => item.key === currentKey);
  const currentBody = currentKey === "investment"
    ? (() => {
      const commercial = record(snapshot.commercial);
      const frozenInvestment = currentSection?.body ?? "";
      return commercial.kind === "fixed" || commercial.kind === "range" || !frozenInvestment.startsWith("Currency:") ? formatCanonicalCommercial(commercial) : frozenInvestment;
    })()
    : currentKey === "terms" ? previewTermsBody(snapshot.commercial, currentSection?.body ?? "") : currentSection?.body ?? "";

  return <div className="proposal-workspace">
    <header className="proposalhead">
      <div>
        <div className="demo-flex"><span className="tiny muted">{proposalReference(props.proposalId)}</span><span className="tiny">Version {props.versionNo}</span><span className={statusBadgeClass(props.status)}>{statusLabel(props.status)}</span></div>
        <h1>{props.title}</h1>
        <div className="propmeta">{props.clientName} · Owner: {props.ownerName} · Reviewer: {props.reviewerName || "Not assigned"}</div>
      </div>
      <div className="demo-flex">
        <span className="isreadonly"><DemoIcon name="lock" /> Read-only</span>
        {props.canDuplicate && <DuplicateProposalButton orgId={props.orgId} workspace={props.workspace} proposalId={props.proposalId} title={props.title} />}
        {props.status === "in_review" && props.canDecide ? <button type="button" className="primary-button" onClick={() => setTab("review")}>Review proposal</button> : null}
        {props.ownerId === props.currentUserId && ["approved", "released", "changes_requested", "rejected"].includes(props.status) && <RevisionButton orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} snapshotHash={props.snapshotHash} />}
      </div>
    </header>
    <div className="tabs" role="tablist" aria-label="Proposal workspace">
      {([["intake", "Intake"], ["editor", "Editor"], ["review", "Review"], ["delivery", "Delivery"], ["history", "History"]] as const).map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? "active" : ""} onClick={() => setTab(id)}>{label}</button>)}
    </div>
    {(tab === "intake" || tab === "editor") && <section className="demo-panel"><div className="demo-between"><h2>{tab === "intake" ? "Submitted intake" : "Submitted proposal"}</h2><span className={statusBadgeClass(props.status)}>{statusLabel(props.status)}</span></div>{preview}</section>}
    {tab === "review" && props.canDecide && props.status === "in_review" ? <>
      <div className="demo-between review-summary"><div><h2 style={{ margin: "0 0 3px", fontSize: 20 }}>Section review</h2><span className="muted tiny">Frozen proposal · Version {props.versionNo} · Assigned to you</span></div></div>
      <div className="review-layout">
        <section className="demo-panel review-sections"><h3>Proposal sections</h3><div className="section-list">{proposalSectionOrder.map((key, index) => <button key={key} type="button" className={index === reviewSection ? "active" : ""} onClick={() => setReviewSection(index)}><span>{proposalSectionLabels[key]}</span><span className="review-dot pending" title="Not reviewed">○</span></button>)}</div></section>
        <section className="demo-panel review-current">
          <div className="demo-between"><div><span className="labeltop">Section {reviewSection + 1} of {proposalSectionOrder.length}</span><h2 style={{ margin: 0 }}>{proposalSectionLabels[currentKey]}</h2></div></div>
          <div className="review-body">{currentBody || "This section is empty in the frozen snapshot."}</div>
          <div className="wizardfoot"><button type="button" className="quiet-button" disabled={reviewSection === 0} onClick={() => setReviewSection((value) => Math.max(0, value - 1))}>← Previous</button><button type="button" className="quiet-button" disabled={reviewSection === proposalSectionOrder.length - 1} onClick={() => setReviewSection((value) => Math.min(proposalSectionOrder.length - 1, value + 1))}>Next section →</button></div>
        </section>
        <section className="demo-panel review-decision"><ReviewDecisionPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} expectedHash={props.snapshotHash} canDecide={props.canDecide} canReassign={Boolean(props.canReassign)} reviewers={props.reviewers ?? []} reviewerName={props.reviewerName} versionNo={props.versionNo} /></section>
      </div>
    </> : null}
    {tab === "review" && !(props.canDecide && props.status === "in_review") ? <div className="demo-split"><section className="demo-panel"><div className="demo-between"><h2>Submitted proposal · v{props.versionNo}</h2><span className={statusBadgeClass(props.status)}>{statusLabel(props.status)}</span></div>{preview}</section><aside className="demo-panel">
      {props.status === "in_review" ? <><h2>Independent review</h2><div className="demo-alert info"><DemoIcon name="lock" /><div>Version {props.versionNo} is frozen. Reviewer: {props.reviewerName || "Not assigned"}.</div></div><p className="smalltext muted">Awaiting the assigned reviewer. You cannot approve your own proposal or edit this frozen version.</p></> : null}
      {props.status === "changes_requested" || props.status === "rejected" ? <><h2>Reviewer feedback</h2><div className="demo-alert">{statusLabel(props.status)}</div>{props.ownerId === props.currentUserId ? <RevisionButton orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} snapshotHash={props.snapshotHash} /> : <p className="muted">The assigned owner must revise the proposal.</p>}</> : null}
      {approved ? <><h2>Approval decision</h2><div className="demo-alert good"><DemoIcon name="check" /><div><strong>Approved version {props.versionNo}</strong><br />This version is read-only.</div></div><button type="button" className="primary-button" onClick={() => setTab("delivery")}>View delivery options</button></> : null}
      {!["in_review", "changes_requested", "rejected", "approved", "released"].includes(props.status) ? <p className="form-hint">{statusLabel(props.status)}</p> : null}
      {(props.canReassign && (props.reviewers ?? []).length > 0) ? <ReviewDecisionPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} expectedHash={props.snapshotHash} canDecide={false} canReassign={Boolean(props.canReassign)} reviewers={props.reviewers ?? []} reviewerName={props.reviewerName} versionNo={props.versionNo} /> : null}
    </aside></div> : null}
    {tab === "delivery" && <div className="demo-split"><section className="demo-panel"><h2>Client-ready proposal</h2>{approved ? preview : <div className="demo-empty"><DemoIcon name="lock" /><p style={{ marginTop: 10 }}>Client delivery is available only after independent approval.</p><span className="demo-badge gray">Approval required</span></div>}</section><aside className="demo-panel"><h2>Delivery options</h2>{approved && props.canExport ? <><div className="demo-alert good"><DemoIcon name="check" /><div>Approved version {props.versionNo} · Ready for export.</div></div><div className="pdfnotice"><DemoIcon name="file" /><div><strong>{proposalReference(props.proposalId)}-v{props.versionNo}.pdf</strong><div className="tiny muted">Approved proposal document</div></div></div><PdfExportPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} /><DeliveryPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} canResolve={props.canResolveDelivery} /><div className="demo-outline">PDF export does not automatically mark a proposal as delivered.</div></> : <><div className="demo-alert"><DemoIcon name="lock" /><div>The current version has not been approved. Export and sending are locked.</div></div><div className="demo-actions stack"><button type="button" className="primary-button" disabled>Download PDF</button><button type="button" className="quiet-button" disabled>Send client email</button></div></>}</aside></div>}
    {tab === "history" && <ProposalHistoryView history={props.history} status={props.status} versionNo={props.versionNo} workspace={props.workspace} proposalId={props.proposalId} />}
  </div>;
}
