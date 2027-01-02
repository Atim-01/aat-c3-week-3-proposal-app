"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { ProposalSection } from "@/lib/db/database.types";
import { parseRevisionContext, parseSectionReviews, reviewProgress, unsavedFeedbackSections, type SectionReview as Review } from "@/lib/proposals/section-review";
import { SectionContent } from "../proposals/[proposalId]/section-content";
import { proposalSectionLabels, proposalSectionOrder } from "../proposals/[proposalId]/proposal-preview";
import { ReviewDecisionPanel, type Reviewer } from "./review-decision-panel";
import { PreviousReview } from "./section-feedback";

const INDICATORS = {
  accepted: { dot: "good", mark: "✓", badge: "green", label: "Accepted" },
  changes_requested: { dot: "changes", mark: "!", badge: "amber", label: "Changes requested" },
  pending: { dot: "pending", mark: "○", badge: "gray", label: "Not reviewed" },
};

export function SectionReview(props: { orgId: string; proposalId: string; versionId: string; versionNo: number; snapshotHash: string; sections: ProposalSection[]; commercial: unknown; initialReviews: unknown; revisionContext?: unknown; canReassign: boolean; reviewers: Reviewer[]; reviewerName: string }) {
  const [reviews, setReviews] = useState<Review[]>(() => parseSectionReviews(props.initialReviews));
  const [index, setIndex] = useState(() => Math.max(0, proposalSectionOrder.findIndex((section) => !reviews.some((item) => item.section === section))));
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const router = useRouter();

  const total = proposalSectionOrder.length;
  const key = proposalSectionOrder[index];
  const label = proposalSectionLabels[key];
  const body = props.sections.find((item) => item.key === key)?.body ?? "";
  const reviewFor = (section: string) => reviews.find((item) => item.section === section);
  const current = reviewFor(key);
  const feedback = typed[key] ?? current?.feedback ?? "";
  const progress = reviewProgress(reviews, total);
  const indicator = INDICATORS[current?.decision ?? "pending"];
  const context = parseRevisionContext(props.revisionContext);
  const carried = reviews.filter((item) => item.carriedFrom).length;
  const labelFor = (review: Review | undefined) => review?.carriedFrom ? `Accepted in version ${review.carriedFrom}` : INDICATORS[review?.decision ?? "pending"].label;

  function open(next: number) { setIndex(next); setMessage(""); }

  async function save(decision: Review["decision"]) {
    if (decision === "changes_requested" && feedback.trim().length < 8) { setMessage(`Describe what should change in ${label} (at least eight characters).`); return; }
    setSaving(true); setMessage("");
    try {
      const response = await fetch(`/api/organizations/${props.orgId}/review/${props.proposalId}/${props.versionId}`, {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedHash: props.snapshotHash, sectionKey: key, decision, feedback: decision === "accepted" ? "" : feedback }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setMessage(data.error ?? "This section decision was not saved. Try again."); return; }
      setReviews(parseSectionReviews(data.sectionReviews));
      setTyped((value) => Object.fromEntries(Object.entries(value).filter(([section]) => section !== key)));
      setMessage(`${label}: ${INDICATORS[decision].label.toLowerCase()}. Saved as a draft.`);
      router.refresh();
    } catch { setMessage("This section decision was not saved. Check your connection and try again."); }
    finally { setSaving(false); }
  }

  return <>
    <div className="review-summary">
      <div className="demo-between"><div><h2 style={{ margin: "0 0 3px", fontSize: 20 }}>Section review</h2><span className="muted tiny">Frozen proposal · Version {props.versionNo} · Assigned to you{carried ? ` · ${carried} unchanged ${carried === 1 ? "section keeps its" : "sections keep their"} earlier acceptance` : ""}</span></div>
        <span className="tiny">{progress.reviewed} of {total} reviewed · {progress.accepted} accepted · {progress.changes} need changes</span></div>
      <progress className="review-progress" value={progress.reviewed} max={total} aria-label="Sections reviewed" />
    </div>
    <div className="review-layout">
      <section className="demo-panel review-sections"><h3>Proposal sections</h3><div className="section-list">{proposalSectionOrder.map((section, position) => {
        const state = INDICATORS[reviewFor(section)?.decision ?? "pending"];
        const stateLabel = labelFor(reviewFor(section));
        return <button key={section} type="button" className={position === index ? "active" : ""} aria-current={position === index ? "true" : undefined} disabled={saving} onClick={() => open(position)}><span>{proposalSectionLabels[section]}</span><span className={`review-dot ${state.dot}`} role="img" aria-label={stateLabel} title={stateLabel}>{state.mark}</span></button>;
      })}</div></section>
      <section className="demo-panel review-current">
        <div className="demo-between"><div><span className="labeltop">Section {index + 1} of {total}</span><h2 style={{ margin: 0 }}>{label}</h2></div><span className={`demo-badge ${indicator.badge}`}>{labelFor(current)}</span></div>
        <PreviousReview context={context} section={key} />
        <div className="review-body">{body.trim() || key === "investment" || key === "terms" ? <SectionContent sectionKey={key} body={body} commercial={props.commercial} /> : "This section is empty."}</div>
        <div className="demo-field"><label htmlFor="section-feedback">Feedback for {label}</label><textarea id="section-feedback" rows={3} maxLength={1000} value={feedback} disabled={saving} onChange={(event) => setTyped((value) => ({ ...value, [key]: event.target.value }))} placeholder="Required when requesting changes to this section." /></div>
        <div className="demo-actions"><button type="button" className="quiet-button" disabled={saving} onClick={() => void save("accepted")}>Accept section</button><button type="button" className="quiet-button" disabled={saving} onClick={() => void save("changes_requested")}>{current?.decision === "changes_requested" ? "Update feedback" : "Request changes to section"}</button></div>
        <p className="form-hint" role="status">{message || "Section decisions are private drafts until you submit the review."}</p>
        <div className="wizardfoot"><button type="button" className="quiet-button" disabled={saving || index === 0} onClick={() => open(index - 1)}>← Previous</button><button type="button" className="quiet-button" disabled={saving || index === total - 1} onClick={() => open(index + 1)}>Next section →</button></div>
      </section>
      <section className="demo-panel review-decision"><ReviewDecisionPanel orgId={props.orgId} proposalId={props.proposalId} versionId={props.versionId} expectedHash={props.snapshotHash} canDecide canReassign={props.canReassign} reviewers={props.reviewers} reviewerName={props.reviewerName} versionNo={props.versionNo} changeCount={progress.changes} remainingCount={progress.remaining} unsavedSections={unsavedFeedbackSections(typed, reviews).map((section) => proposalSectionLabels[section])} saving={saving} /></section>
    </div>
  </>;
}
