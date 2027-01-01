"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";

export function WorkspaceStart({ isEmpty = false }: { isEmpty?: boolean }) {
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/organizations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
      const data = await response.json();
      if (response.ok) router.push(`/${data.workspace.slug}/overview`);
      else setMessage(data.error ?? "Workspace could not be created. Check the name and try again.");
    } catch { setMessage("We couldn't connect. Your workspace was not confirmed as created. Try again."); }
    finally { setBusy(false); }
  }
  return <section className={`onboarding-create${isEmpty ? " is-first-workspace" : ""}`}>
    {!isEmpty && <details><summary>Create a workspace</summary><WorkspaceForm name={name} setName={setName} message={message} busy={busy} create={create} /></details>}
    {isEmpty && <><div className="workspace-create-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3.75 20.25h16.5M5.25 20.25V7.5l6.75-3.75 6.75 3.75v12.75M8.25 10.5h1.5m4.5 0h1.5m-7.5 3.75h1.5m4.5 0h1.5m-4.5 6v-4.5h3v4.5" /></svg></div><div className="onboarding-heading"><h1>Create your first workspace</h1><p>Set up a workspace to manage your clients, proposals and team in one place.</p></div><WorkspaceForm name={name} setName={setName} message={message} busy={busy} create={create} /></>}
  </section>;
}

function WorkspaceForm({ name, setName, message, busy, create }: { name: string; setName: (name: string) => void; message: string; busy: boolean; create: (event: React.FormEvent<HTMLFormElement>) => void }) {
  return <form onSubmit={create}>
    <label htmlFor="workspace-name"><span>Workspace name <b className="required-mark" aria-hidden="true">*</b></span></label>
    <input id="workspace-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Acme Consulting" minLength={2} maxLength={100} required aria-required="true" />
    <small className="workspace-helper">You can use your company or team name.</small>
    {message && <p className="auth-alert is-error" role="alert">{message}</p>}
    <button className="primary-button" disabled={busy}>{busy ? "Creating…" : "Create workspace"}</button>
  </form>;
}
