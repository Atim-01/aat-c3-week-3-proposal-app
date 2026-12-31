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
  const [message, setMessage] = useState("Delivery preferences are not saved until you confirm them.");
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let active = true;
    void fetch(`${endpoint}?versionId=${encodeURIComponent(props.versionId)}`, { cache: "no-store" }).then(async (response) => {
      const data = await response.json().catch(() => null) as Preferences | null;
      if (!active || !response.ok || !data) return;
      setMode(data.deliveryMode); setRecipient(data.recipientEmail ?? props.contactEmail); setSubject(data.subject ?? ""); setBody(data.body ?? ""); setConfirmed(data.emailConfirmed); setLoaded(true);
      if (data.emailConfirmed) setMessage("The selected recipient and plain-text message are saved for this draft version. They will be frozen at submission.");
    }).catch(() => { if (active) setMessage("Delivery preferences could not be loaded. No preferences were changed."); });
    return () => { active = false; };
  }, [endpoint, props.contactEmail, props.versionId]);

  async function save() {
    if (!props.lease || !props.leaseActive || !props.canSave) { setMessage("Acquire the current edit lease, finish autosave, and verify the saved revision first."); return; }
    setBusy(true); setMessage("Saving with the current lease and revision check…");
    try {
      const response = await fetch(endpoint, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({
        versionId: props.versionId, clientInstanceId: props.lease.instanceId, token: props.lease.token, fence: props.lease.fence,
        ownerEpoch: props.lease.ownerEpoch, expectedRevision: props.revision, deliveryMode: mode, recipientEmail: recipient,
        subject, body, confirmed: mode === "email" && confirmed,
      }) }).catch(() => null);
      const data = await response?.json().catch(() => ({}));
      if (!response?.ok || !Number.isInteger(data?.revision)) { setMessage(data?.error ?? "The save could not be verified. Reload preferences and check the draft revision."); return; }
      props.onRevision(data.revision); setLoaded(true);
      setMessage(data.changed ? "Delivery preferences saved as a new draft revision. Submission will freeze this exact message." : "No preference change was needed; the saved revision is unchanged.");
    } finally { setBusy(false); }
  }

  return <section className="team-section" aria-labelledby="delivery-preferences-heading">
    <h2 id="delivery-preferences-heading">Delivery preference for this version</h2>
    <p>This is saved draft data. It does not send email. At submission, any confirmed recipient and message are frozen into the approval snapshot.</p>
    <label>Delivery method<select disabled={!props.leaseActive || !props.canSave || busy} value={mode} onChange={(event) => setMode(event.target.value as "export_only" | "email")}><option value="export_only">Private PDF export only</option><option value="email">Email after approval</option></select></label>
    {mode === "email" && <>
      <label>Approved recipient<input disabled={!props.leaseActive || !props.canSave || busy} type="email" maxLength={320} value={recipient} onChange={(event) => setRecipient(event.target.value)} /></label>
      <p className="form-hint">The recipient must match the contact email saved on this proposal: <strong>{props.contactEmail || "No saved contact email"}</strong></p>
      <label>Email subject<input disabled={!props.leaseActive || !props.canSave || busy} maxLength={180} value={subject} onChange={(event) => setSubject(event.target.value)} /></label>
      <label>Plain-text email body<textarea disabled={!props.leaseActive || !props.canSave || busy} rows={7} maxLength={12000} value={body} onChange={(event) => setBody(event.target.value)} /></label>
      <label className="check-label"><input disabled={!props.leaseActive || !props.canSave || busy} type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /> I confirmed this recipient and message are intended for the approved version.</label>
    </>}
    <button type="button" className="quiet-button" disabled={busy || !props.leaseActive || !props.lease || !props.canSave || (mode === "email" && !confirmed)} onClick={() => void save()}>{busy ? "Saving…" : "Save delivery preference"}</button>
    <p className="form-hint" role="status">{message}{loaded ? " · loaded" : ""}</p>
  </section>;
}
