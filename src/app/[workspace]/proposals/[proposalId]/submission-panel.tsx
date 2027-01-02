"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/confirm-dialog";
import { resolveReviewer, type EligibleReviewer } from "@/lib/proposals/reviewer-selection";
import { roleLabel } from "@/lib/ui/labels";
import { DemoIcon } from "./demo-icons";

type Readiness = { ready: boolean; blockers: { code: string; message: string; section?: string }[]; warnings: string[]; eligibleReviewers: EligibleReviewer[] };
type Lease = { token: string; instanceId: string; fence: number; ownerEpoch: number; revision: number } | null;

export function SubmissionPanel(props: { orgId: string; proposalId: string; versionId: string; revision: number; ownerEpoch: number; lease: Lease; canSubmit: boolean; pendingChanges: boolean; reviewerId: string; onReviewerChange: (reviewerId: string) => void }) {
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [status, setStatus] = useState("");
  const [loadState, setLoadState] = useState<"loading" | "ready" | "failed" | "denied">("loading");
  const [loading, setLoading] = useState(false);
  const { reviewer, unavailable } = resolveReviewer(props.reviewerId, readiness?.eligibleReviewers ?? []);
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const endpoint = `/api/organizations/${props.orgId}/proposals/${props.proposalId}/submission`;
  const refresh = useCallback(async () => {
    setLoadState("loading");
    const requestReadiness = () => fetch(`${endpoint}?versionId=${encodeURIComponent(props.versionId)}`, { cache: "no-store" }).catch(() => null);
    let response = await requestReadiness();
    if (response?.status === 401) {
      await new Promise((resolve) => window.setTimeout(resolve, 250));
      response = await requestReadiness();
    }
    const data = await response?.json().catch(() => null);
    if (response?.status === 401 || response?.status === 403 || response?.status === 404) {
      setReadiness(null); setLoadState("denied");
      setStatus("Review readiness could not be loaded because this draft is not available to the current session.");
      return;
    }
    if (!response?.ok || !data || !Array.isArray(data.blockers) || !Array.isArray(data.eligibleReviewers)) {
      setReadiness(null); setLoadState("failed");
      setStatus("Submission readiness could not be confirmed. Retry before freezing this version.");
      return;
    }
    const next = data as Readiness;
    setReadiness(next);
    setLoadState("ready");
    setStatus("");
  }, [endpoint, props.versionId]);
  useEffect(() => { const timer = window.setTimeout(() => void refresh(), 0); return () => window.clearTimeout(timer); }, [refresh, props.revision]);

  async function submit() {
    if (!props.lease || !readiness?.ready || !reviewer || props.pendingChanges) return;
    if (!await confirm({ title: "Submit for review?", description: `${reviewer.fullName} (${roleLabel(reviewer.role)}) will review this saved version. You won’t be able to edit it after submitting, and any AI suggestions you haven’t used will no longer be available.`, confirmLabel: "Submit for review" })) return;
    setLoading(true); setStatus("Checking that the proposal is ready…");
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        versionId: props.versionId, expectedRevision: props.revision, ownerEpoch: props.ownerEpoch,
        instanceId: props.lease.instanceId, token: props.lease.token, fence: props.lease.fence,
        reviewerId: reviewer.userId, requestKey: crypto.randomUUID(),
      }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { await refresh(); setStatus(data.error ?? "Submission failed. Your saved draft remains unchanged."); return; }
      setStatus("Submitted for review. This version can no longer be edited."); router.refresh();
    } finally { setLoading(false); }
  }

  return <section className="demo-panel" aria-labelledby="submission-heading">
    <h2 id="submission-heading">Submit for independent review</h2>
    <p className="muted smalltext">Submission freezes the current proposal version. The assigned reviewer cannot be the author.</p>
    {loadState === "loading" ? <p className="form-hint">Loading reviewers…</p> : null}
    {loadState === "failed" || loadState === "denied" ? <div className="demo-alert">Reviewers could not be loaded.</div> : null}
    {loadState === "ready" && readiness?.eligibleReviewers.length ? <div className="demo-field"><label htmlFor="assigned-reviewer">Assigned reviewer</label><select id="assigned-reviewer" value={reviewer?.userId ?? ""} onChange={(event) => { props.onReviewerChange(event.target.value); setStatus(""); }}><option value="" disabled>Choose a reviewer</option>{readiness.eligibleReviewers.map((reviewer) => <option key={reviewer.userId} value={reviewer.userId}>{reviewer.fullName} · {roleLabel(reviewer.role)}</option>)}</select></div> : null}
    {loadState === "ready" && unavailable ? <div className="demo-alert" role="alert"><DemoIcon name="warn" /><div>The reviewer selected earlier can no longer review this proposal. Choose another reviewer.</div></div> : null}
    {loadState === "ready" && readiness && !readiness.eligibleReviewers.length ? <p className="form-hint">No independent active owner or manager is currently eligible.</p> : null}
    {readiness?.blockers.length ? <div className="demo-alert"><DemoIcon name="warn" /><div><strong>Resolve these blockers before submission</strong><ul>{readiness.blockers.map((item, index) => <li key={`${item.code}-${index}`}>{item.message}</li>)}</ul></div></div> : null}
    {readiness?.warnings.length ? <div className="demo-alert"><DemoIcon name="warn" /><div><strong>Review before freezing</strong><ul>{readiness.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div></div> : null}
    {readiness?.ready && !props.pendingChanges ? <div className="demo-alert good"><DemoIcon name="check" /><div>Proposal sections complete. Ready for independent review.</div></div> : null}
    {props.pendingChanges && <p className="editor-message">Save intake and section edits before submission.</p>}
    {!props.lease && <p className="form-hint">Editing access is required to submit.</p>}
    <div className="demo-actions"><button type="button" className="quiet-button" disabled={loading} onClick={() => void refresh()}>Refresh checks</button><button type="button" className="primary-button" disabled={loading || !readiness?.ready || !props.canSubmit || props.pendingChanges || !reviewer || !props.lease} onClick={() => void submit()}>{loading ? "Submitting…" : "Submit for review"}</button></div>
    <p className="form-hint" role="status">{status}</p>
    {confirmDialog}
  </section>;
}
