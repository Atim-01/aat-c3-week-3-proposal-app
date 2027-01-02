"use client";
import { useCallback, useEffect, useState } from "react";

type Delivery = {
  operationId: string;
  channel: string;
  status: string;
  retryable: boolean;
  synthetic?: boolean;
  providerMode?: string | null;
  errorCode?: string | null;
  reason?: string | null;
  createdAt?: string;
  acceptedAt?: string | null;
  deliveredAt?: string | null;
};
type Preview = {
  proposalStatus: string;
  current: boolean;
  emailAvailable: boolean;
  emailMode?: "mock" | "smtp" | "disabled";
  recipientEmail?: string | null;
  subject?: string | null;
  body?: string | null;
  artifact?: { id: string; pdfSha256: string; byteSize: number };
  latestDelivery?: Delivery | null;
  history?: Delivery[];
};

function deliveryStatusLabel(item: Pick<Delivery, "status" | "synthetic">) {
  if (item.status === "accepted") return item.synthetic ? "Synthetic acceptance" : "Sent";
  if (item.status === "queued") return "Waiting";
  if (item.status === "sending") return "Sending";
  if (item.status === "unknown") return "Unconfirmed";
  if (item.status === "failed") return "Failed";
  if (item.status === "external_recorded") return "Recorded";
  return item.status;
}

export function DeliveryPanel(props: { orgId: string; proposalId: string; versionId: string; canResolve: boolean }) {
  const endpoint = `/api/organizations/${props.orgId}/proposals/${props.proposalId}/delivery`;
  const pdfEndpoint = `/api/organizations/${props.orgId}/proposals/${props.proposalId}/pdf`;
  const [preview, setPreview] = useState<Preview | null>(null);
  const [pdfStatus, setPdfStatus] = useState("loading");
  const [method, setMethod] = useState("existing_email");
  const [reportedAt, setReportedAt] = useState(() => new Date().toISOString().slice(0, 16));
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [resolution, setResolution] = useState<"accepted" | "no_effect">("no_effect");
  const [providerMessageId, setProviderMessageId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [sendConfirmed, setSendConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const refresh = useCallback(async () => {
    const exportResponse = await fetch(`${pdfEndpoint}?versionId=${encodeURIComponent(props.versionId)}`, { cache: "no-store" }).catch(() => null);
    const exportData = await exportResponse?.json().catch(() => null);
    const artifactId = exportData?.artifact?.id;
    const nextPdfStatus = typeof exportData?.status === "string" ? exportData.status : "unavailable";
    setPdfStatus(nextPdfStatus);
    if (!exportResponse?.ok || typeof artifactId !== "string") { setPreview(null); setMessage(nextPdfStatus === "queued" || nextPdfStatus === "running" ? "Approved PDF export is still in progress." : "Create and verify the approved PDF before release or delivery."); return; }
    const response = await fetch(`${endpoint}?versionId=${encodeURIComponent(props.versionId)}&artifactId=${encodeURIComponent(artifactId)}`, { cache: "no-store" }).catch(() => null);
    const data = await response?.json().catch(() => null);
    if (response?.ok && data && typeof data.proposalStatus === "string") setPreview(data as Preview);
    else setMessage("Release and delivery status could not be verified.");
  }, [endpoint, pdfEndpoint, props.versionId]);
  useEffect(() => { const timer = window.setTimeout(() => void refresh(), 0); return () => clearTimeout(timer); }, [refresh]);
  useEffect(() => {
    const onPdfStatus = () => void refresh();
    window.addEventListener("proposal-pdf-status", onPdfStatus);
    window.addEventListener("focus", onPdfStatus);
    return () => { window.removeEventListener("proposal-pdf-status", onPdfStatus); window.removeEventListener("focus", onPdfStatus); };
  }, [refresh]);
  useEffect(() => {
    const status = preview?.latestDelivery?.status;
    if (status !== "queued" && status !== "sending") return;
    const timer = window.setInterval(() => void refresh(), 1800);
    return () => clearInterval(timer);
  }, [preview?.latestDelivery?.status, refresh]);
  useEffect(() => {
    if (pdfStatus !== "queued" && pdfStatus !== "running") return;
    const timer = window.setInterval(() => void refresh(), 2500);
    return () => clearInterval(timer);
  }, [pdfStatus, refresh]);

  async function submit(path: string, payload: Record<string, unknown>, methodName: "POST" | "PUT" = "POST") {
    setBusy(true); setMessage("Recording the confirmed release action…");
    try {
      const response = await fetch(path, { method: methodName, headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }).catch(() => null);
      const data = await response?.json().catch(() => ({}));
      if (!response?.ok) { setMessage(data?.error ?? "The action could not be confirmed. Refresh status before trying again."); return; }
      if (methodName === "POST" && path === endpoint) {
        setMessage(preview?.emailMode === "smtp" ? "Approved proposal email queued. SMTP acceptance will be recorded as Sent, not as confirmed delivery." : "Synthetic delivery intent queued locally. No external email was sent.");
      } else {
        setMessage(data?.synthetic ? "Synthetic provider acceptance was recorded locally. No external email was sent." : "Release record saved.");
      }
      setConfirmed(false); setSendConfirmed(false); setReason(""); setNote("");
      await refresh();
    } finally { setBusy(false); }
  }

  const latest = preview?.latestDelivery;
  const pending = latest?.status === "queued" || latest?.status === "sending";
  const liveEmail = preview?.emailMode === "smtp";
  const sendReady = preview?.emailAvailable && preview.current && preview.proposalStatus === "approved" && preview.emailMode !== "disabled";
  return <div aria-labelledby="delivery-heading">
    <h3 id="delivery-heading">Release and delivery</h3>
    <p><strong>Proposal:</strong> {preview?.proposalStatus ?? "Checking…"}{preview && !preview.current ? " · this version is no longer current" : ""}</p>
    {latest && <p><strong>Latest operation:</strong> {latest.channel} · {deliveryStatusLabel(latest)}{latest.synthetic ? " · synthetic provider" : ""}{latest.errorCode ? ` · ${latest.errorCode}` : ""}</p>}
    {latest?.operationId && <p className="form-hint">Reference <code>{latest.operationId}</code></p>}
    {latest?.status === "accepted" && !latest.synthetic ? <p className="form-hint">The mail server accepted the message. This records Sent, not confirmed recipient delivery.</p> : null}

    {sendReady && <div className="delivery-message-preview">
      <h3>Frozen email snapshot</h3><p><strong>Recipient:</strong> {preview.recipientEmail}</p><p><strong>Subject:</strong> {preview.subject}</p><pre className="frozen-body">{preview.body}</pre>
      <p className="form-hint">{liveEmail ? "Sends the approved PDF to the confirmed recipient. SMTP acceptance is recorded as Sent." : "Local synthetic delivery. No email is sent."}</p>
      {liveEmail ? <label className="check-label"><input type="checkbox" checked={sendConfirmed} onChange={(event) => setSendConfirmed(event.target.checked)} /> I confirm sending this approved PDF to the frozen recipient.</label> : null}
      <button type="button" className="primary-button" disabled={busy || pending || !preview.artifact?.id || (liveEmail && !sendConfirmed)} onClick={() => void submit(endpoint, { versionId: props.versionId, artifactId: preview.artifact?.id, requestKey: crypto.randomUUID(), confirmed: true })}>{busy ? "Queueing…" : liveEmail ? "Send approved proposal" : "Run local synthetic delivery"}</button>
    </div>}
    {preview?.emailAvailable && preview.current && preview.proposalStatus === "approved" && preview.emailMode === "disabled" ? <p className="form-hint">Email delivery is turned off. Export the approved PDF or record an external delivery.</p> : null}

    {preview?.current && preview.proposalStatus === "approved" && <details className="delivery-record-form">
      <summary>Record an independently completed delivery</summary>
      <p className="form-hint">Records a delivery completed outside the app.</p>
      <label>Method<select value={method} onChange={(event) => setMethod(event.target.value)}><option value="existing_email">Existing email</option><option value="secure_portal">Secure portal</option><option value="in_person">In person</option><option value="paper">Paper</option><option value="other">Other</option></select></label>
      <label>Reported date and time<input type="datetime-local" value={reportedAt} onChange={(event) => setReportedAt(event.target.value)} /></label>
      <label>Reason<textarea required minLength={8} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      <label>Internal note (optional)<textarea maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} /></label>
      <label className="check-label"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /> I confirm this exact approved PDF was delivered by the method and time above.</label>
      <button type="button" className="quiet-button" disabled={busy || !confirmed || reason.trim().length < 8 || !preview.artifact?.id || Number.isNaN(Date.parse(reportedAt))} onClick={() => void submit(endpoint, { versionId: props.versionId, artifactId: preview.artifact?.id, requestKey: crypto.randomUUID(), method, reportedAt: new Date(reportedAt).toISOString(), reason, note, confirmed: true }, "PUT")}>Record completed delivery</button>
    </details>}

    {latest?.status === "unknown" && props.canResolve && <details className="delivery-record-form">
      <summary>Resolve an uncertain provider outcome</summary>
      <p className="form-hint">Check provider records before resolving.</p>
      <label>Resolution<select value={resolution} onChange={(event) => setResolution(event.target.value as "accepted" | "no_effect")}><option value="no_effect">Provider confirms no send occurred</option><option value="accepted">Provider confirms acceptance</option></select></label>
      {resolution === "accepted" && <label>Provider message reference<input required maxLength={140} value={providerMessageId} onChange={(event) => setProviderMessageId(event.target.value)} /></label>}
      <label>Evidence and reason<textarea required minLength={20} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      <label className="check-label"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /> I checked authoritative provider records and confirm this resolution.</label>
      <button type="button" className="quiet-button" disabled={busy || !confirmed || reason.trim().length < 20 || (resolution === "accepted" && providerMessageId.trim().length < 9)} onClick={() => void submit(`${endpoint}/resolve`, { operationId: latest.operationId, resolution, providerMessageId, reason, confirmed: true })}>Save provider resolution</button>
    </details>}
    {latest?.status === "failed" && latest.retryable && <button type="button" className="quiet-button" disabled={busy} onClick={() => void submit(`${endpoint}/retry`, { operationId: latest.operationId })}>Retry safe pre-provider failure</button>}

    {preview?.history?.length ? <details><summary>Delivery history</summary>{preview.history.map((item) => <div className="file-row" key={item.operationId}><strong>{item.channel} · {deliveryStatusLabel(item)}</strong><small>{item.createdAt}</small>{item.reason && <small>{item.reason}</small>}{item.operationId && <small>Reference {item.operationId}</small>}</div>)}</details> : null}
    <p className="form-hint" role="status">{message}</p>
  </div>;
}
