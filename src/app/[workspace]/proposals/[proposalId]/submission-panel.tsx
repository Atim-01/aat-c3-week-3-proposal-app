"use client";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { roleLabel } from "@/lib/ui/labels";

type Reviewer = { userId: string; fullName: string; role: "owner" | "manager" };
type Readiness = { ready: boolean; blockers: { code: string; message: string; section?: string }[]; warnings: string[]; eligibleReviewers: Reviewer[] };
type Lease = { token: string; instanceId: string; fence: number; ownerEpoch: number; revision: number } | null;

export function SubmissionPanel(props: { orgId: string; proposalId: string; versionId: string; revision: number; ownerEpoch: number; lease: Lease; canSubmit: boolean; pendingChanges: boolean }) {
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [reviewerId, setReviewerId] = useState("");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const endpoint = `/api/organizations/${props.orgId}/proposals/${props.proposalId}/submission`;
  const refresh = useCallback(async () => {
    const response = await fetch(`${endpoint}?versionId=${encodeURIComponent(props.versionId)}`, { cache: "no-store" }).catch(() => null);
    const data = await response?.json().catch(() => null);
    if (!response?.ok || !data || !Array.isArray(data.blockers)) { setStatus("Submission readiness could not be confirmed. Retry before freezing this version."); return; }
    const next = data as Readiness;
    setReadiness(next);
    setReviewerId((current) => next.eligibleReviewers.some((item) => item.userId === current) ? current : next.eligibleReviewers[0]?.userId ?? "");
    setStatus("");
  }, [endpoint, props.versionId]);
  useEffect(() => { const timer = window.setTimeout(() => void refresh(), 0); return () => window.clearTimeout(timer); }, [refresh, props.revision]);

  async function submit() {
    if (!props.lease || !readiness?.ready || !reviewerId || props.pendingChanges) return;
    if (!confirm("Submit this exact saved version for independent review? The version becomes immutable, its edit lease is revoked, and unfinished generation results will be marked stale.")) return;
    setLoading(true); setStatus("Rechecking authorization, revision, lease and review readiness…");
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        versionId: props.versionId, expectedRevision: props.revision, ownerEpoch: props.ownerEpoch,
        instanceId: props.lease.instanceId, token: props.lease.token, fence: props.lease.fence,
        reviewerId, requestKey: crypto.randomUUID(),
      }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setStatus(data.error ?? "Submission failed. Your saved draft remains unchanged."); await refresh(); return; }
      setStatus("Submitted as an immutable version for independent review."); router.refresh();
    } finally { setLoading(false); }
  }

  return <section className="team-section" aria-labelledby="submission-heading">
    <h2 id="submission-heading">Submit for independent review</h2>
    <p>Submission freezes the exact current revision and its canonical commercial data. The reviewer cannot be the creator, assigned owner or a proposal contributor.</p>
    {readiness?.eligibleReviewers.length ? <label>Assigned reviewer<select value={reviewerId} onChange={(event) => setReviewerId(event.target.value)}>{readiness.eligibleReviewers.map((reviewer) => <option key={reviewer.userId} value={reviewer.userId}>{reviewer.fullName} · {roleLabel(reviewer.role)}</option>)}</select></label> : <p className="form-hint">No independent active owner or manager is currently eligible.</p>}
    {readiness?.blockers.length ? <div className="recovery-callout"><strong>Resolve these blockers before submission</strong><ul>{readiness.blockers.map((item, index) => <li key={`${item.code}-${index}`}>{item.message}</li>)}</ul></div> : readiness?.ready ? <p className="form-hint">The saved version currently meets submission checks.</p> : <p className="form-hint">Checking completeness and canonical source references…</p>}
    {readiness?.warnings.length ? <div className="recovery-callout"><strong>Review before freezing</strong><ul>{readiness.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div> : null}
    {props.pendingChanges && <p className="editor-message">Save intake and section edits before submission. The server rechecks the saved revision.</p>}
    <div className="inline-actions"><button type="button" className="primary-button" disabled={loading || !readiness?.ready || !props.canSubmit || props.pendingChanges || !reviewerId || !props.lease} onClick={() => void submit()}>{loading ? "Submitting…" : "Freeze and submit"}</button><button type="button" className="quiet-button" disabled={loading} onClick={() => void refresh()}>Refresh checks</button></div>
    <p className="form-hint" role="status">{status}</p>
  </section>;
}
