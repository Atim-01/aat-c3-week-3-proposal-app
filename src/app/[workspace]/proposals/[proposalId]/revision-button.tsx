"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useConfirm } from "@/components/confirm-dialog";
export function RevisionButton(props: { orgId: string; proposalId: string; versionId: string; snapshotHash: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  async function start() {
    if (!await confirm({ title: "Start a new revision?", description: "This creates an editable copy that will need a new review. The reviewed version and its decision history stay unchanged. Supporting documents are not copied, but you can attach them again.", confirmLabel: "Start revision" })) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/organizations/${props.orgId}/proposals/${props.proposalId}/revision`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, expectedHash: props.snapshotHash, requestKey: crypto.randomUUID() }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setMessage(data.error ?? "A revision could not be started."); return; }
      setMessage("A new editable version was created."); router.refresh();
    } finally { setBusy(false); }
  }
  return <div><button className="primary-button" type="button" disabled={busy} onClick={() => void start()}>{busy ? "Starting revision…" : "Start a new revision"}</button><p className="form-hint" role="status">{message}</p>{confirmDialog}</div>;
}
