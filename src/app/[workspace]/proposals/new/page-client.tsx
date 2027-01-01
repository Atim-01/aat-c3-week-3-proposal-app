"use client";

import { useState } from "react";
import Link from "next/link";
import { NewProposalDialog } from "../new-proposal-dialog";

export function NewProposalPageClient({ orgId, workspace }: { orgId: string; workspace: string }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="directory-page">
      <div className="page-title-row">
        <div>
          <h1>New proposal</h1>
        </div>
        <Link className="quiet-button" href={`/${workspace}/proposals`}>Back to proposals</Link>
      </div>
      <NewProposalDialog orgId={orgId} workspace={workspace} open={open} onClose={() => setOpen(false)} />
      {!open && <p className="empty-state">Create a draft to continue.</p>}
      {!open && <button type="button" className="primary-button" onClick={() => setOpen(true)}>+ New proposal</button>}
    </div>
  );
}
