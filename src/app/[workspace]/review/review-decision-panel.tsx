"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { roleLabel } from "@/lib/ui/labels";
import { DemoIcon } from "../proposals/[proposalId]/demo-icons";

type Reviewer = { user_id: string; full_name: string; role: string };
export function ReviewDecisionPanel(props: { orgId: string; proposalId: string; versionId: string; expectedHash: string; canDecide: boolean; canReassign: boolean; reviewers: Reviewer[]; reviewerName?: string; versionNo?: number }) {
  const [reason, setReason] = useState("");
  const [approvalNote, setApprovalNote] = useState("");
  const [reviewerId, setReviewerId] = useState(props.reviewers[0]?.user_id ?? "");
  const [reassignReason, setReassignReason] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const endpoint = `/api/organizations/${props.orgId}/review/${props.proposalId}/${props.versionId}`;
  async function decide(decision: "approved" | "changes_requested" | "rejected") {
    if (decision !== "approved" && reason.trim().length < 8) { setMessage("Enter a clear reason of at least eight characters."); return; }
    if (!confirm(`Record ${decision.replaceAll("_", " ")} for this version? This decision cannot be changed.`)) return;
    setBusy(true);
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedHash: props.expectedHash, decision, reason, approvalNote: decision === "approved" ? approvalNote : "", requestKey: crypto.randomUUID() }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setMessage(data.error ?? "Decision was denied or the version is stale."); return; }
      setMessage(`Recorded ${decision.replaceAll("_", " ")}.`); router.refresh();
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
    <h3>Review decision</h3>
    {props.canDecide ? <>
      <div className="demo-alert info"><DemoIcon name="lock" /><div>Version {props.versionNo ?? ""} is frozen. Reviewer: {props.reviewerName || "Assigned reviewer"}.</div></div>
      <div className="demo-field"><label htmlFor="review-feedback">Review feedback</label><textarea id="review-feedback" rows={4} maxLength={2000} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="e.g. Clarify the exception escalation process and reporting cadence." /></div>
      <div className="demo-field"><label htmlFor="approval-note">Approval note (optional)</label><textarea id="approval-note" rows={3} maxLength={1000} value={approvalNote} onChange={(event) => setApprovalNote(event.target.value)} /></div>
      <div className="demo-actions stack"><button className="primary-button" type="button" disabled={busy} onClick={() => void decide("approved")}>Approve proposal</button><button className="quiet-button" type="button" disabled={busy} onClick={() => void decide("changes_requested")}>Request changes</button><button className="quiet-button is-danger" type="button" disabled={busy} onClick={() => void decide("rejected")}>Reject proposal</button></div>
    </> : <p className="smalltext muted">This account cannot decide this version.</p>}
    {props.canReassign && props.reviewers.length > 0 && <div className="demo-field"><h3>Reassign reviewer</h3><label>Eligible reviewer<select value={reviewerId} onChange={(event) => setReviewerId(event.target.value)}>{props.reviewers.map((reviewer) => <option value={reviewer.user_id} key={reviewer.user_id}>{reviewer.full_name} · {roleLabel(reviewer.role)}</option>)}</select></label><label>Reason<textarea value={reassignReason} maxLength={500} onChange={(event) => setReassignReason(event.target.value)} /></label><button className="quiet-button" type="button" disabled={busy} onClick={() => void reassign()}>Record reassignment</button></div>}
    <p className="form-hint" role="status">{message}</p>
  </div>;
}
