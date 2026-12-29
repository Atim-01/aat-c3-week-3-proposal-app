"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
export function WorkspaceStart() {
  const [name, setName] = useState(""); const [message, setMessage] = useState(""); const [busy, setBusy] = useState(false); const router = useRouter();
  async function create(event: React.FormEvent) { event.preventDefault(); setBusy(true); setMessage(""); try { const r = await fetch("/api/organizations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) }); const d = await r.json(); if (r.ok) router.push(`/${d.workspace.slug}/overview`); else setMessage(d.error ?? "Workspace could not be created."); } catch { setMessage("Workspace could not be created."); } finally { setBusy(false); } }
  return <form className="create-workspace" onSubmit={create}><h2>Create a workspace</h2><label>Workspace name<input value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={100} required /></label><button className="primary-button" disabled={busy}>{busy ? "Creating…" : "Create workspace"}</button><p role="status">{message}</p></form>;
}
