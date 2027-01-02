"use client";

import { useEffect, useState } from "react";
import { formatMinorAmount } from "@/lib/intake/money";
import type { CommercialExtraction } from "@/lib/proposals/commercial-extract";
import { CommercialFields } from "./commercial-fields";

export function CommercialConfirm(props: {
  orgId: string;
  proposalId: string;
  commercial: Record<string, unknown>;
  disabled: boolean;
  filesKey?: string;
  onCommercial: (value: Record<string, unknown>) => void;
}) {
  const [extraction, setExtraction] = useState<CommercialExtraction | null>(null);
  const [error, setError] = useState("");
  const kind = String(props.commercial.kind ?? "tbd");
  const currency = String(props.commercial.currency ?? extraction?.currency ?? "USD");
  const items = Array.isArray(props.commercial.items) ? props.commercial.items as { description: string; quantity: number; unit_price_minor: string }[] : [];
  const schedule = Array.isArray(props.commercial.payment_schedule) ? props.commercial.payment_schedule as { percent: number; label: string }[] : [];
  const savedTotal = items.reduce((sum, item) => sum + BigInt(item.unit_price_minor || "0") * BigInt(item.quantity || 0), BigInt(0)).toString();
  const notesConflict = kind === "fixed" && Boolean(extraction?.total_minor) && extraction?.total_minor !== savedTotal;
  useEffect(() => {
    let cancelled = false;
    void fetch(`/api/organizations/${props.orgId}/proposals/${props.proposalId}/commercial-extraction`, { cache: "no-store" })
      .then(async (response) => {
        const data = await response.json().catch(() => null);
        if (cancelled) return;
        if (!response.ok || !data?.extraction) { setError("Pricing details from intake could not be loaded."); return; }
        setExtraction(data.extraction as CommercialExtraction);
        setError("");
      })
      .catch(() => { if (!cancelled) setError("Pricing details from intake could not be loaded."); });
    return () => { cancelled = true; };
  }, [props.orgId, props.proposalId, props.commercial.kind, props.filesKey]);

  return <div className="commercial-confirm">
    {error ? <p className="field-error" role="alert">{error}</p> : null}
    {extraction?.conflicts.length || notesConflict ? <div className="demo-alert"><div><strong>Needs your attention</strong>{extraction?.conflicts.map((item) => <p key={item.field}>{item.message}</p>)}{notesConflict ? <p>The intake pricing notes do not match the saved investment total. Correct the amounts or the notes before continuing.</p> : null}</div></div> : null}
    {kind !== "tbd" && items.length ? <div className="demo-panel" style={{ marginTop: 12 }}>
      <h3>Pricing and commercial terms</h3>
      <ul>{items.map((item) => <li key={`${item.description}-${item.unit_price_minor}`}>{item.description}: {formatMinorAmount(currency, (BigInt(item.unit_price_minor) * BigInt(item.quantity)).toString())}</li>)}</ul>
      {typeof props.commercial.total_minor === "string" ? <p><strong>Total: {formatMinorAmount(currency, props.commercial.total_minor)}</strong></p> : null}
      {schedule.length ? <p>Payment schedule: {schedule.map((item) => `${item.percent}% ${item.label}`).join(" · ")}</p> : null}
      {typeof props.commercial.validity_days === "number" ? <p>Proposal validity: {props.commercial.validity_days} days</p> : null}
    </div> : null}
    {kind === "tbd" && extraction?.autoApply ? <p className="form-hint">Pricing and commercial terms from the intake and included documents will be saved automatically.</p> : null}
    {kind === "tbd" && extraction && !extraction.autoApply && !extraction.conflicts.length && !extraction.items.length ? <p className="form-hint">No investment amount was found. Add the missing pricing details.</p> : null}
    <CommercialFields commercial={props.commercial} disabled={props.disabled} onChange={props.onCommercial} />
  </div>;
}
