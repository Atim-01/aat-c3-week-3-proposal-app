"use client";
import { useEffect, useState } from "react";

type Lease = { token: string; instanceId: string; fence: number; ownerEpoch: number; revision: number };
type Preferences = { deliveryMode: "export_only" | "email"; recipientEmail: string | null; emailConfirmed: boolean; subject: string | null; body: string | null; revision: number };

export function DeliveryPreferencesPanel(props: {
  orgId: string; proposalId: string; versionId: string; contactEmail: string; lease: Lease | null; leaseActive: boolean; canSave: boolean; revision: number;
  onRevision: (revision: number) => void;
}) {
  const endpoint = `/api/organizations/${props.orgId}/proposals/${props.proposalId}/delivery-preferences`;
  const [mode, setMode] = useState<"export_only" | "email">("export_only");
  const [recipient, setRecipient] = useState(props.contactEmail);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let active = true;
    void fetch(`${endpoint}?versionId=${encodeURIComponent(props.versionId)}`, { cache: "no-store" }).then(async (response) => {
      const data = await response.json().catch(() => null) as Preferences | null;
      if (!active || !response.ok || !data) return;
      setMode(data.deliveryMode); setRecipient(data.recipientEmail ?? props.contactEmail); setSubject(data.subject ?? ""); setBody(data.body ?? ""); setConfirmed(data.emailConfirmed);
      if (data.emailConfirmed) setMessage("Recipient and message saved.");
    }).catch(() => { if (active) setMessage("Delivery preferences could not be loaded."); });
    return () => { active = false; };
  }, [endpoint, props.contactEmail, props.versionId]);

  async function save() {
    if (!props.lease || !props.leaseActive || !props.canSave) { setMessage("Wait for autosave before saving delivery preferences."); return; }
    setBusy(true); setMessage("Saving…");
    try {
      const response = await fetch(endpoint, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({
        versionId: props.versionId, clientInstanceId: props.lease.instanceId, token: props.lease.token, fence: props.lease.fence,
        ownerEpoch: props.lease.ownerEpoch, expectedRevision: props.revision, deliveryMode: mode, recipientEmail: recipient,
        subject, body, confirmed: mode === "email" && confirmed,
      }) }).catch(() => null);
      const data = await response?.json().catch(() => ({}));
      if (!response?.ok || !Number.isInteger(data?.revision)) { setMessage(data?.error ?? "Save could not be verified."); return; }
      props.onRevision(data.revision);
      setMessage(data.changed ? "Delivery preferences saved." : "No changes to save.");
    } finally { setBusy(false); }
  }

  return <div aria-labelledby="delivery-preferences-heading" style={{ marginTop: 16 }}>
    <h3 id="delivery-preferences-heading">Delivery preference</h3>
    <div className="demo-field"><label htmlFor="delivery-method">Delivery method</label>
      <select id="delivery-method" disabled={!props.leaseActive || !props.canSave || busy} value={mode} onChange={(event) => setMode(event.target.value as "export_only" | "email")}>
        <option value="export_only">Private PDF export only</option>
        <option value="email">Email after approval</option>
      </select>
    </div>
    {mode === "email" && <>
      <div className="demo-field"><label htmlFor="delivery-recipient">Approved recipient</label><input id="delivery-recipient" disabled={!props.leaseActive || !props.canSave || busy} type="email" maxLength={320} value={recipient} onChange={(event) => setRecipient(event.target.value)} /></div>
      <p className="form-hint">Must match {props.contactEmail || "the saved contact email"}</p>
      <div className="demo-field"><label htmlFor="delivery-subject">Email subject</label><input id="delivery-subject" disabled={!props.leaseActive || !props.canSave || busy} maxLength={180} value={subject} onChange={(event) => setSubject(event.target.value)} /></div>
      <div className="demo-field"><label htmlFor="delivery-body">Plain-text email body</label><textarea id="delivery-body" disabled={!props.leaseActive || !props.canSave || busy} rows={7} maxLength={12000} value={body} onChange={(event) => setBody(event.target.value)} /></div>
      <label className="check-label"><input disabled={!props.leaseActive || !props.canSave || busy} type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /> I confirmed this recipient and message are intended for the approved version.</label>
    </>}
    <div className="demo-actions stack"><button type="button" className="quiet-button" disabled={busy || !props.leaseActive || !props.lease || !props.canSave || (mode === "email" && !confirmed)} onClick={() => void save()}>{busy ? "Saving…" : "Save delivery preference"}</button></div>
    {message ? <p className="form-hint" role="status">{message}</p> : null}
  </div>;
}
