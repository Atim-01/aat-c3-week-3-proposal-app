"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useConfirm, type ConfirmOptions } from "@/components/confirm-dialog";
import { roleLabel } from "@/lib/ui/labels";
import { DemoIcon } from "../proposals/[proposalId]/demo-icons";

type Decision = "approved" | "changes_requested" | "rejected";
const DECISIONS: Record<Decision, ConfirmOptions & { done: string }> = {
  approved: { title: "Approve this proposal?", description: "This version will be approved for client delivery. This decision cannot be changed.", confirmLabel: "Approve", done: "Proposal approved." },
  changes_requested: { title: "Submit feedback and request changes?", description: "All your feedback will be shared with the proposal owner, who will need to submit a new version for review. This decision cannot be changed.", confirmLabel: "Submit feedback", done: "Feedback submitted. Changes requested." },
  rejected: { title: "Reject this proposal?", description: "This version will be rejected and cannot be sent to the client. This decision cannot be changed.", confirmLabel: "Reject", danger: true, done: "Proposal rejected." },
};

export type Reviewer = { user_id: string; full_name: string; role: string };
export function ReviewDecisionPanel(props: { orgId: string; proposalId: string; versionId: string; expectedHash: string; canDecide: boolean; canReassign: boolean; reviewers: Reviewer[]; reviewerName?: string; versionNo?: number; changeCount?: number; remainingCount?: number; unsavedSections?: string[]; saving?: boolean }) {
  const [reason, setReason] = useState("");
  const [approvalNote, setApprovalNote] = useState("");
  const [reviewerId, setReviewerId] = useState("");
  const [reassignReason, setReassignReason] = useState("");
  const [message, setMessage] = useState("");
  const [working, setBusy] = useState(false);
  const busy = working || Boolean(props.saving);
  const changeCount = props.changeCount ?? 0;
  const remaining = props.remainingCount ?? 0;
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const endpoint = `/api/organizations/${props.orgId}/review/${props.proposalId}/${props.versionId}`;
  async function decide(decision: Decision) {
    if (props.unsavedSections?.length) { setMessage(`Save or clear your feedback for ${props.unsavedSections.join(", ")} first.`); return; }
    const sectionsExplain = decision === "changes_requested" && changeCount > 0 && !reason.trim();
    if (decision !== "approved" && !sectionsExplain && reason.trim().length < 8) { setMessage(decision === "changes_requested" ? "Request changes to at least one section, or enter overall feedback of at least eight characters." : "Enter a clear reason of at least eight characters."); return; }
    if (decision === "approved" && remaining > 0) { setMessage("Accept every section before approving the proposal."); return; }
    const notReviewed = remaining > 0 ? ` ${remaining} ${remaining === 1 ? "section has" : "sections have"} not been reviewed individually.` : "";
    if (!await confirm({ ...DECISIONS[decision], description: DECISIONS[decision].description + notReviewed })) return;
    setBusy(true);
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedHash: props.expectedHash, decision, reason, approvalNote: decision === "approved" ? approvalNote : "", requestKey: crypto.randomUUID() }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setMessage(data.error ?? "Your decision was not recorded. Refresh the page and try again."); return; }
      setMessage(DECISIONS[decision].done); router.refresh();
    } finally { setBusy(false); }
  }
  async function reassign() {
    if (!reviewerId || reassignReason.trim().length < 8) { setMessage("Select an eligible reviewer and provide a reason."); return; }
    setBusy(true);
    try {
      const response = await fetch(endpoint, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ reviewerId, reason: reassignReason }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setMessage(data.error ?? "Reviewer reassignment failed."); return; }
      setMessage("A new reviewer assignment was recorded."); router.refresh();
    } finally { setBusy(false); }
  }
  return <div>
    <h3>{props.canDecide ? "Finish review" : "Review decision"}</h3>
    {props.canDecide ? <>
      <div className="demo-alert info"><DemoIcon name="lock" /><div>Version {props.versionNo ?? ""} is frozen. Reviewer: {props.reviewerName || "Assigned reviewer"}.</div></div>
      <div className="demo-field"><label htmlFor="review-feedback">Overall feedback{changeCount > 0 ? " (optional when submitting feedback)" : ""}</label><textarea id="review-feedback" rows={4} maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="e.g. Clarify the exception escalation process and reporting cadence." /></div>
      <div className="demo-field"><label htmlFor="approval-note">Approval note (optional)</label><textarea id="approval-note" rows={3} maxLength={1000} value={approvalNote} onChange={(event) => setApprovalNote(event.target.value)} /></div>
      {changeCount === 0 && remaining > 0 ? <p className="form-hint">Accept the remaining {remaining === 1 ? "section" : `${remaining} sections`} to approve the proposal.</p> : null}
      {changeCount > 0 ? <p className="form-hint">{changeCount} {changeCount === 1 ? "section needs" : "sections need"} changes, so the proposal cannot be approved. Submit your feedback, or accept {changeCount === 1 ? "that section" : "those sections"}.</p> : null}
      <div className="demo-actions stack"><button className="primary-button" type="button" disabled={busy || changeCount > 0 || remaining > 0} onClick={() => void decide("approved")}>Approve proposal</button><button className="quiet-button" type="button" disabled={busy} onClick={() => void decide("changes_requested")}>Submit feedback{changeCount > 0 ? ` (${changeCount})` : ""}</button><button className="quiet-button is-danger" type="button" disabled={busy} onClick={() => void decide("rejected")}>Reject proposal</button></div>
    </> : <p className="smalltext muted">This account cannot decide this version.</p>}
    {props.canReassign && props.reviewers.length > 0 && <div className="demo-field"><h3>Reassign reviewer</h3><label>Eligible reviewer<select value={reviewerId} onChange={(event) => setReviewerId(event.target.value)}><option value="" disabled>Choose a reviewer</option>{props.reviewers.map((reviewer) => <option value={reviewer.user_id} key={reviewer.user_id}>{reviewer.full_name} · {roleLabel(reviewer.role)}</option>)}</select></label><label>Reason<textarea value={reassignReason} maxLength={500} onChange={(event) => setReassignReason(event.target.value)} /></label><button className="quiet-button" type="button" disabled={busy} onClick={() => void reassign()}>Record reassignment</button></div>}
    <p className="form-hint" role="status">{message}</p>
    {confirmDialog}
  </div>;
}
