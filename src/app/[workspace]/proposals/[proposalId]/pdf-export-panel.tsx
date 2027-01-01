"use client";
import { useCallback, useEffect, useState } from "react";
import { DemoIcon } from "./demo-icons";

type ExportState = { status: string; operationId?: string; retryable?: boolean; errorCode?: string | null; current?: boolean; artifact?: { id: string; status: string; byteSize: number } | null };
export function PdfExportPanel(props: { orgId: string; proposalId: string; versionId: string }) {
  const [result, setResult] = useState<ExportState>({ status: "loading" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const endpoint = `/api/organizations/${props.orgId}/proposals/${props.proposalId}/pdf`;
  const refresh = useCallback(async () => {
    const response = await fetch(`${endpoint}?versionId=${encodeURIComponent(props.versionId)}`, { cache: "no-store" }).catch(() => null);
    const data = await response?.json().catch(() => null);
    if (response?.ok && data && typeof data.status === "string") { setResult(data as ExportState); window.dispatchEvent(new Event("proposal-pdf-status")); }
    else setMessage("Approved PDF status could not be verified.");
  }, [endpoint, props.versionId]);
  useEffect(() => { const timer = window.setTimeout(() => void refresh(), 0); return () => window.clearTimeout(timer); }, [refresh]);
  useEffect(() => { if (result.status !== "queued" && result.status !== "running") return; const timer = window.setInterval(() => void refresh(), 1800); return () => window.clearInterval(timer); }, [refresh, result.status]);
  async function start() {
    setBusy(true); setMessage("Queueing an approved-only PDF export…");
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ versionId: props.versionId, requestKey: crypto.randomUUID() }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setMessage(data.error ?? "Export request was denied."); return; }
      setResult(data as ExportState); window.dispatchEvent(new Event("proposal-pdf-status")); setMessage("Export operation recorded. The approved snapshot remains unchanged.");
    } finally { setBusy(false); }
  }
  async function retry() {
    if (!result.operationId) return;
    setBusy(true); setMessage("Requeueing the same deterministic PDF artifact…");
    try {
      const response = await fetch(`${endpoint}/retry`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operationId: result.operationId }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) { setMessage(data.error ?? "Safe retry was denied."); return; }
      setResult(data as ExportState); window.dispatchEvent(new Event("proposal-pdf-status")); setMessage("Retry was recorded.");
    } finally { setBusy(false); }
  }
  return <div aria-labelledby="pdf-export-heading">
    <p className="tiny muted" id="pdf-export-heading">PDF status: {result.status === "loading" ? "Checking…" : result.status}{result.errorCode ? ` · ${result.errorCode}` : ""}</p>
    {result.operationId && <p className="form-hint">Export reference: <code>{result.operationId}</code></p>}
    <div className="demo-actions stack">
      {result.artifact?.status === "ready" && result.artifact.id ? <a className="primary-button link-button" href={`${endpoint}/${result.artifact.id}`}><DemoIcon name="download" /> Download PDF</a> : null}
      {result.status === "not_requested" ? <button type="button" className="primary-button" disabled={busy || result.current === false} onClick={() => void start()}><DemoIcon name="download" /> {busy ? "Queueing…" : "Download PDF"}</button> : null}
      {(result.status === "failed" || result.status === "unknown") && result.retryable ? <button type="button" className="quiet-button" disabled={busy} onClick={() => void retry()}>{busy ? "Retrying…" : "Retry safe PDF operation"}</button> : null}
    </div>
    {result.artifact?.status === "ready" ? <div className="demo-alert good">PDF export recorded in proposal history.</div> : null}
    <p className="form-hint" role="status">{message}</p>
  </div>;
}
