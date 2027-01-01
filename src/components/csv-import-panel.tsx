"use client";

import { useMemo, useState } from "react";
import { GOOGLE_FORM_HEADERS, INTAKE_FIELD_KEYS, INTAKE_FIELD_LABELS } from "@/lib/intake/fields";

type Client = { id: string; company_name: string; contact_name: string; contact_email: string };
export type CsvPreviewRow = {
  rowNumber: number;
  intake: Record<string, string>;
  commercial: Record<string, unknown>;
  commercialConfirmed: boolean;
  issues: { field: string; message: string }[];
  missing: string[];
  clientMatch: Client | null;
  clientMatchKind: string;
};

export function CsvImportPanel(props: {
  orgId: string;
  confirmLabel: string;
  onPreview?: (row: CsvPreviewRow | null, unknownHeaders: string[]) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [previewRows, setPreviewRows] = useState<CsvPreviewRow[]>([]);
  const [unknownHeaders, setUnknownHeaders] = useState<string[]>([]);
  const [selectedRow, setSelectedRow] = useState(0);
  const mapping = useMemo(() => INTAKE_FIELD_KEYS.map((key) => ({ field: key, label: INTAKE_FIELD_LABELS[key], header: GOOGLE_FORM_HEADERS[key] })), []);
  const selected = previewRows[selectedRow] ?? null;

  async function uploadCsv(file?: File) {
    if (!file) return;
    setBusy(true); setMessage("Reading CSV responses…");
    const body = new FormData(); body.set("file", file);
    const response = await fetch(`/api/organizations/${props.orgId}/intake/csv`, { method: "POST", body }).catch(() => null);
    const data = await response?.json().catch(() => ({}));
    setBusy(false);
    if (!response?.ok) { setMessage(data.error ?? "The CSV could not be parsed."); props.onPreview?.(null, []); return; }
    const rows = (data.preview?.rows ?? []) as CsvPreviewRow[];
    const unknown = (data.preview?.unknownHeaders ?? []) as string[];
    setPreviewRows(rows); setUnknownHeaders(unknown); setSelectedRow(0);
    props.onPreview?.(rows[0] ?? null, unknown);
    setMessage(rows.length ? `${rows.length} response${rows.length === 1 ? "" : "s"} parsed. Review the mapped fields before continuing.` : "No responses were found in this CSV.");
  }

  return (
    <div className="dialog-form">
      <p className="form-hint">Import only prefills intake fields. It does not generate, submit, approve or deliver a proposal, and it does not call an AI provider.</p>
      <p><a className="text-action is-primary" href={`/api/organizations/${props.orgId}/intake/csv`}>Download CSV template</a></p>
      <details className="mapping-help">
        <summary>Google Form question mapping</summary>
        <p>Export responses from Google Sheets as CSV. Use these exact question titles as column headers:</p>
        <ul>{mapping.map((item) => <li key={item.field}><strong>{item.header}</strong> → {item.label}</li>)}</ul>
        <p>Timestamp and Email Address columns are ignored. Optional commercial columns: pricing_kind, currency, line_item_description, quantity, unit_price, discount, tax_percent, range_min, range_max. Amounts in notes stay unverified until you confirm them in intake.</p>
      </details>
      <label>Upload CSV<input type="file" accept=".csv,text/csv" disabled={busy} onChange={(event) => { void uploadCsv(event.target.files?.[0]); event.currentTarget.value = ""; }} /></label>
      {previewRows.length > 1 && <label>Select response
        <select value={selectedRow} onChange={(event) => { const index = Number(event.target.value); setSelectedRow(index); props.onPreview?.(previewRows[index] ?? null, unknownHeaders); }}>
          {previewRows.map((row, index) => <option key={row.rowNumber} value={index}>Row {row.rowNumber}: {row.intake.company_name || row.intake.client_name || "Untitled response"}</option>)}
        </select>
      </label>}
      {selected && <div className="import-preview">
        <h3>Parsed response</h3>
        {unknownHeaders.length > 0 && <p className="status-banner is-error">Unknown columns: {unknownHeaders.join(", ")}</p>}
        <dl>{INTAKE_FIELD_KEYS.filter((key) => key !== "salesperson_name").map((key) => <div key={key}><dt>{INTAKE_FIELD_LABELS[key]}</dt><dd>{selected.intake[key] || <span className="missing-field">Missing</span>}</dd></div>)}</dl>
        {selected.missing.length > 0 && <p className="form-hint">Missing fields can stay blank and be completed in intake: {selected.missing.map((key) => INTAKE_FIELD_LABELS[key as keyof typeof INTAKE_FIELD_LABELS] ?? key).join(", ")}.</p>}
        {selected.issues.length > 0 && <ul className="issue-list">{selected.issues.map((issue) => <li key={`${issue.field}-${issue.message}`}>{issue.message}</li>)}</ul>}
        <p className="form-hint">{selected.clientMatch ? `Matched workspace client: ${selected.clientMatch.company_name}.` : "No matching client was found. Select an existing client or create one."}</p>
        {!selected.commercialConfirmed && <p className="form-hint">Verified commercial amounts were not imported. Pricing will stay TBD until you confirm amounts.</p>}
        <p className="form-hint">{props.confirmLabel}</p>
      </div>}
      {message && <p className="status-banner" role="status">{message}</p>}
    </div>
  );
}
