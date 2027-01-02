"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
export function RevisionButton(props: { orgId: string; proposalId: string; versionId: string; snapshotHash: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const router = useRouter();
  async function start() {
    if (!confirm("Start an editable revision from this immutable reviewed version? The approved snapshot and decision history will remain unchanged. Supporting documents are not carried over; you can attach them again if needed.")) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/organizations/${props.orgId}/proposals/${props.proposalId}/revision`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, expectedHash: props.snapshotHash, requestKey: crypto.randomUUID() }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setMessage(data.error ?? "A revision could not be started."); return; }
      setMessage("A new editable version was created."); router.refresh();
    } finally { setBusy(false); }
  }
  return <div><button className="primary-button" type="button" disabled={busy} onClick={() => void start()}>{busy ? "Starting revision…" : "Start a new revision"}</button><p className="form-hint" role="status">{message}</p></div>;
}
