"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { deliveryErrorText, deliveryHistoryLabel, filenameFromDisposition, isPdf } from "@/lib/delivery/presentation";
import { DemoIcon } from "./demo-icons";

type Delivery = {
  operationId: string; channel: string; status: string; retryable?: boolean; synthetic?: boolean;
  errorCode?: string | null; method?: string | null; reason?: string | null; createdAt?: string;
};
type Preview = {
  proposalStatus: string; current: boolean; emailAvailable: boolean; emailMode?: "mock" | "smtp" | "disabled";
  recipientEmail?: string | null; subject?: string | null; body?: string | null; filename: string;
  artifact?: { id: string } | null; latestDelivery?: Delivery | null; history?: Delivery[];
};
type PdfState = { status: string; operationId?: string; retryable?: boolean; artifactId?: string };
type Feedback = { tone: "info" | "good" | "error"; text: string } | null;

const PREPARE_FAILED = "The PDF could not be prepared. Try again, or ask a workspace owner for help if this continues.";
const DOWNLOAD_FAILED = "The PDF could not be downloaded. Try again.";

export function DeliveryPanel(props: { orgId: string; proposalId: string; versionId: string; filename: string; canResolve: boolean }) {
  const router = useRouter();
  const base = `/api/organizations/${props.orgId}/proposals/${props.proposalId}`;
  const [pdf, setPdf] = useState<PdfState>({ status: "loading" });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<"" | "download" | "send" | "record" | "resolve" | "retry">("");
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [emailOpen, setEmailOpen] = useState(false);
  const [sendConfirmed, setSendConfirmed] = useState(false);
  const [method, setMethod] = useState("existing_email");
  const [reportedAt, setReportedAt] = useState(() => { const now = new Date(); return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); });
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [recordConfirmed, setRecordConfirmed] = useState(false);
  const [resolution, setResolution] = useState<"accepted" | "no_effect">("no_effect");
  const [providerMessageId, setProviderMessageId] = useState("");
  const [evidence, setEvidence] = useState("");
  const [resolveConfirmed, setResolveConfirmed] = useState(false);
  const downloadWhenReady = useRef(false);
  const preparing = useRef(false);
  // The same key is reused until the server answers, so a repeated click or lost response cannot create a second send.
  const sendKey = useRef<string | null>(null);
  const recordKey = useRef<string | null>(null);

  const saveFile = useCallback(async (artifactId: string) => {
    setBusy("download"); setFeedback({ tone: "info", text: "Downloading the PDF…" });
    try {
      const response = await fetch(`${base}/pdf/${artifactId}`, { cache: "no-store" });
      if (!response.ok) { setFeedback({ tone: "error", text: response.status === 401 ? "Your session has ended. Sign in again to download the PDF." : DOWNLOAD_FAILED }); return; }
      const blob = await response.blob();
      if (!await isPdf(blob)) { setFeedback({ tone: "error", text: DOWNLOAD_FAILED }); return; }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = filenameFromDisposition(response.headers.get("content-disposition")) ?? props.filename;
      document.body.append(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setFeedback({ tone: "good", text: "PDF downloaded." });
    } catch { setFeedback({ tone: "error", text: DOWNLOAD_FAILED }); }
    finally { setBusy(""); }
  }, [base, props.filename]);

  const refresh = useCallback(async () => {
    try {
      const exportResponse = await fetch(`${base}/pdf?versionId=${encodeURIComponent(props.versionId)}`, { cache: "no-store" });
      const data = await exportResponse.json();
      if (!exportResponse.ok || typeof data?.status !== "string") throw new Error("status");
      // An artifact is reserved before it is stored. Only a ready one can be downloaded, previewed or sent.
      const artifactId = data.artifact?.status === "ready" ? String(data.artifact.id) : undefined;
      setPdf({ status: data.status, operationId: data.operationId, retryable: data.retryable === true, artifactId });
      if (["failed", "unknown", "stale"].includes(data.status) && downloadWhenReady.current) { downloadWhenReady.current = false; setFeedback({ tone: "error", text: PREPARE_FAILED }); }
      if (artifactId) {
        const response = await fetch(`${base}/delivery?versionId=${encodeURIComponent(props.versionId)}&artifactId=${encodeURIComponent(artifactId)}`, { cache: "no-store" });
        const next = await response.json();
        if (!response.ok || typeof next?.proposalStatus !== "string") throw new Error("status");
        setPreview(next as Preview);
      }
      setLoadFailed(false);
      if (artifactId && downloadWhenReady.current) { downloadWhenReady.current = false; await saveFile(artifactId); }
    } catch { setLoadFailed(true); }
  }, [base, props.versionId, saveFile]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => { clearTimeout(timer); window.removeEventListener("focus", onFocus); };
  }, [refresh]);

  const latest = preview?.latestDelivery;
  const pdfPending = pdf.status === "queued" || pdf.status === "running";
  const sending = latest?.channel === "email" && (latest.status === "queued" || latest.status === "sending");
  useEffect(() => {
    if (!pdfPending && !sending) return;
    const timer = window.setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [pdfPending, sending, refresh]);
  const released = preview?.proposalStatus === "released";
  useEffect(() => { if (released) router.refresh(); }, [released, router]);

  async function post(path: string, payload: Record<string, unknown>, verb: "POST" | "PUT" = "POST") {
    try {
      const response = await fetch(`${base}${path}`, { method: verb, headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const data = await response.json().catch(() => null);
      return { ok: response.ok, answered: true, error: typeof data?.error === "string" ? data.error as string : "" };
    } catch { return { ok: false, answered: false, error: "" }; }
  }

  async function preparePdf() {
    if (pdf.artifactId || pdfPending || preparing.current) return true;
    preparing.current = true;
    try {
      const retry = (pdf.status === "failed" || pdf.status === "unknown") && pdf.retryable && pdf.operationId;
      const result = retry ? await post("/pdf/retry", { operationId: pdf.operationId }) : await post("/pdf", { versionId: props.versionId, requestKey: crypto.randomUUID() });
      if (!result.ok) { downloadWhenReady.current = false; setFeedback({ tone: "error", text: PREPARE_FAILED }); return false; }
      await refresh();
      return true;
    } finally { preparing.current = false; }
  }

  async function download() {
    if (pdf.artifactId) { await saveFile(pdf.artifactId); return; }
    downloadWhenReady.current = true;
    setFeedback({ tone: "info", text: "Preparing the PDF. The download starts automatically." });
    await preparePdf();
  }

  async function send() {
    if (!preview?.artifact) return;
    setBusy("send"); setFeedback(null);
    sendKey.current ??= crypto.randomUUID();
    const result = await post("/delivery", { versionId: props.versionId, artifactId: preview.artifact.id, requestKey: sendKey.current, confirmed: true });
    if (result.answered) sendKey.current = null;
    if (result.ok) { setEmailOpen(false); setSendConfirmed(false); }
    else setFeedback({ tone: "error", text: result.answered ? result.error || "The email could not be sent." : "The connection was lost. Check the delivery status before trying again." });
    await refresh();
    setBusy("");
  }

  async function record() {
    if (!preview?.artifact) return;
    setBusy("record"); setFeedback(null);
    recordKey.current ??= crypto.randomUUID();
    const result = await post("/delivery", { versionId: props.versionId, artifactId: preview.artifact.id, requestKey: recordKey.current, method, reportedAt: new Date(reportedAt).toISOString(), reason, note, confirmed: true }, "PUT");
    if (result.answered) recordKey.current = null;
    if (!result.ok) setFeedback({ tone: "error", text: result.error || "The delivery could not be recorded. Try again." });
    await refresh();
    setBusy("");
  }

  async function settle(kind: "resolve" | "retry", payload: Record<string, unknown>) {
    setBusy(kind); setFeedback(null);
    const result = await post(`/delivery/${kind}`, payload);
    if (!result.ok) setFeedback({ tone: "error", text: result.error || "The change could not be saved. Try again." });
    else { setEvidence(""); setProviderMessageId(""); setResolveConfirmed(false); }
    await refresh();
    setBusy("");
  }

  const open = preview?.current === true && preview.proposalStatus === "approved" && !sending && latest?.status !== "unknown";
  const pdfUnavailable = pdf.status === "stale" || ((pdf.status === "failed" || pdf.status === "unknown") && !pdf.retryable);
  const preparingText = pdfUnavailable ? PREPARE_FAILED : "Preparing the approved PDF…";
  const canPrepare = !preview && pdf.status !== "loading" && !loadFailed;
  const failedEmail = latest?.channel === "email" && latest.status === "failed";

  return <div className="delivery-panel" aria-label="Delivery options">
    {released ? <div className="demo-alert good"><DemoIcon name="check" /><div>{latest?.channel === "external_recorded" ? "Delivery recorded." : latest?.synthetic ? "Test delivery completed. No real email was sent." : `Proposal emailed${preview?.recipientEmail ? ` to ${preview.recipientEmail}` : ""}.`}</div></div> : null}
    {sending ? <div className="demo-alert info" role="status"><DemoIcon name="mail" /><div>Sending the proposal to {preview?.recipientEmail}…</div></div> : null}
    {latest?.channel === "email" && latest.status === "unknown" ? <div className="demo-alert"><DemoIcon name="warn" /><div>We could not confirm whether the email was sent. Check the Sent folder of the sending mailbox. Sending stays locked to avoid a duplicate.</div></div> : null}
    {failedEmail && !released ? <div className="demo-alert error"><DemoIcon name="warn" /><div>{deliveryErrorText(latest.errorCode)}</div></div> : null}
    {loadFailed ? <div className="demo-alert error" role="alert"><DemoIcon name="warn" /><div>Delivery details could not be loaded. <button type="button" className="text-button" onClick={() => void refresh()}>Try again</button></div></div> : null}

    <div className="demo-actions stack">
      <button type="button" className="primary-button" disabled={busy !== "" || pdf.status === "loading" || pdfPending} onClick={() => void download()}><DemoIcon name="download" /> {busy === "download" ? "Downloading…" : pdfPending ? "Preparing PDF…" : "Download PDF"}</button>
      {failedEmail && latest.retryable && open
        ? <button type="button" className="quiet-button" disabled={busy !== ""} onClick={() => void settle("retry", { operationId: latest.operationId })}><DemoIcon name="mail" /> {busy === "retry" ? "Sending…" : "Try sending again"}</button>
        : <button type="button" className="quiet-button" aria-expanded={emailOpen} disabled={busy !== "" || !(open || canPrepare)} onClick={() => { setFeedback(null); setEmailOpen(!emailOpen); if (!emailOpen) void preparePdf(); }}><DemoIcon name="mail" /> Send proposal by email</button>}
    </div>
    {feedback ? <div className={`demo-alert ${feedback.tone}`} role={feedback.tone === "error" ? "alert" : "status"}><div>{feedback.text}</div></div> : null}

    {emailOpen && (open || !preview) ? <div className="delivery-message-preview">
      {!preview ? <p className="form-hint" role="status">{preparingText}</p>
        : preview.emailMode === "disabled" ? <p className="form-hint">Email sending is turned off. Download the PDF and record the delivery instead.</p>
        : !preview.emailAvailable ? <p className="form-hint">This version has no client email address. Download the PDF and record the delivery instead.</p>
        : <>
          <p><strong>To:</strong> {preview.recipientEmail}</p>
          <p><strong>Subject:</strong> {preview.subject}</p>
          <p><strong>Attachment:</strong> {preview.filename}</p>
          <div className="frozen-body delivery-email-body">{preview.body}</div>
          {preview.emailMode === "mock" ? <p className="form-hint">Test mode. No real email is sent.</p> : null}
          <label className="check-label"><input type="checkbox" checked={sendConfirmed} onChange={(event) => setSendConfirmed(event.target.checked)} /> {preview.recipientEmail} is the correct client email address.</label>
          <div className="demo-actions"><button type="button" className="quiet-button" disabled={busy !== ""} onClick={() => setEmailOpen(false)}>Cancel</button><button type="button" className="primary-button" disabled={busy !== "" || !sendConfirmed} onClick={() => void send()}>{busy === "send" ? "Sending…" : "Send email"}</button></div>
        </>}
    </div> : null}

    {open || canPrepare ? <details className="delivery-record-form" onToggle={(event) => { if (event.currentTarget.open) void preparePdf(); }}>
      <summary>Record external delivery</summary>
      {!preview ? <p className="form-hint" role="status">{preparingText}</p> : <>
        <p className="form-hint">Use this if you delivered the approved PDF outside the app.</p>
        <label>Method<select value={method} onChange={(event) => setMethod(event.target.value)}><option value="existing_email">Email from another mailbox</option><option value="secure_portal">Secure portal</option><option value="in_person">In person</option><option value="paper">Paper</option><option value="other">Other</option></select></label>
        <label>Date and time<input type="datetime-local" value={reportedAt} onChange={(event) => setReportedAt(event.target.value)} /></label>
        <label>Details (at least 8 characters)<textarea required minLength={8} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
        <label>Internal note (optional)<textarea maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} /></label>
        <label className="check-label"><input type="checkbox" checked={recordConfirmed} onChange={(event) => setRecordConfirmed(event.target.checked)} /> I confirm the approved PDF was delivered to the client.</label>
        <button type="button" className="quiet-button" disabled={busy !== "" || !recordConfirmed || reason.trim().length < 8 || Number.isNaN(Date.parse(reportedAt))} onClick={() => void record()}>{busy === "record" ? "Saving…" : "Save delivery record"}</button>
      </>}
    </details> : null}

    {latest?.channel === "email" && latest.status === "unknown" && props.canResolve ? <details className="delivery-record-form">
      <summary>Confirm what happened</summary>
      <label>Outcome<select value={resolution} onChange={(event) => setResolution(event.target.value as "accepted" | "no_effect")}><option value="no_effect">The email was not sent</option><option value="accepted">The email was sent</option></select></label>
      {resolution === "accepted" ? <label>Message reference<input required maxLength={140} placeholder="provider-…" value={providerMessageId} onChange={(event) => setProviderMessageId(event.target.value)} /></label> : null}
      <label>How you checked (at least 20 characters)<textarea required minLength={20} maxLength={500} value={evidence} onChange={(event) => setEvidence(event.target.value)} /></label>
      <label className="check-label"><input type="checkbox" checked={resolveConfirmed} onChange={(event) => setResolveConfirmed(event.target.checked)} /> I checked the sending mailbox and confirm this outcome.</label>
      <button type="button" className="quiet-button" disabled={busy !== "" || !resolveConfirmed || evidence.trim().length < 20 || (resolution === "accepted" && providerMessageId.trim().length < 9)} onClick={() => void settle("resolve", { operationId: latest.operationId, resolution, providerMessageId, reason: evidence, confirmed: true })}>{busy === "resolve" ? "Saving…" : "Save outcome"}</button>
    </details> : null}

    {preview?.history?.length ? <details className="delivery-record-form"><summary>Delivery history</summary>{preview.history.map((item) => <div className="file-row" key={item.operationId}><strong>{deliveryHistoryLabel(item)}</strong>{item.createdAt ? <small>{new Date(item.createdAt).toLocaleString()}</small> : null}{item.reason ? <small>{item.reason}</small> : null}</div>)}</details> : null}
  </div>;
}
