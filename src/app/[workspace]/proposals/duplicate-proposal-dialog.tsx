"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AppDialog } from "@/components/app-dialog";
import { duplicateProposalTitle } from "@/lib/proposals/duplicate";

export function DuplicateProposalDialog(props: {
  orgId: string;
  workspace: string;
  proposalId: string;
  title: string;
  open: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [title, setTitle] = useState(() => duplicateProposalTitle(props.title));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function duplicate() {
    if (title.trim().length < 2) { setMessage("Enter a proposal title of at least two characters."); return; }
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/organizations/${props.orgId}/proposals/${props.proposalId}/duplicate`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: title.trim() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setMessage(data.error ?? "The intake could not be duplicated."); return; }
      props.onClose();
      router.push(`/${props.workspace}/proposals/${data.proposalId}?tab=intake`);
    } catch {
      setMessage("Connection lost. Duplicate status could not be confirmed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AppDialog title="Duplicate intake" open={props.open} onClose={props.onClose}>
      <div className="dialog-form">
        <p>This creates a new draft with the saved intake and pricing from “{props.title}”. Generated proposal text, supporting files, review and delivery stay on the original.</p>
        <label>
          <span>New proposal title <span className="required-mark">*</span></span>
          <input maxLength={180} value={title} onChange={(event) => setTitle(event.target.value)} />
        </label>
        {message && <p className="status-banner" role="status">{message}</p>}
        <div className="dialog-actions">
          <button type="button" className="quiet-button" onClick={props.onClose}>Cancel</button>
          <button type="button" className="primary-button" disabled={busy} onClick={() => void duplicate()}>{busy ? "Duplicating intake…" : "Create draft from intake"}</button>
        </div>
      </div>
    </AppDialog>
  );
}

export function DuplicateProposalButton(props: {
  orgId: string;
  workspace: string;
  proposalId: string;
  title: string;
  className?: string;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={props.className ?? "quiet-button"} onClick={() => setOpen(true)}>{props.label ?? "Duplicate intake"}</button>
      {open && <DuplicateProposalDialog orgId={props.orgId} workspace={props.workspace} proposalId={props.proposalId} title={props.title} open onClose={() => setOpen(false)} />}
    </>
  );
}
