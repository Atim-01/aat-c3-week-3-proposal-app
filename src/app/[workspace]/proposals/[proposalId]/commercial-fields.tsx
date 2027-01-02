"use client";

import { majorToMinor, minorToMajor, formatMinorAmount } from "@/lib/intake/money";
import { paymentAmounts } from "@/lib/proposals/canonical-sections";

type Item = { description: string; quantity: number; unit_price_minor: string };
type Milestone = { percent: number; label: string };
type Commercial = Record<string, unknown>;

export function CommercialFields(props: { commercial: Commercial; disabled: boolean; onChange: (next: Commercial) => void }) {
  const kind = String(props.commercial.kind ?? "tbd");
  const currency = String(props.commercial.currency ?? "USD");
  const items = Array.isArray(props.commercial.items) ? props.commercial.items as Item[] : [];
  const schedule = Array.isArray(props.commercial.payment_schedule) ? props.commercial.payment_schedule as Milestone[] : [];
  const validity = typeof props.commercial.validity_days === "number" ? String(props.commercial.validity_days) : "";
  const missingAmounts = kind === "tbd" || (kind === "fixed" && items.length === 0);

  function extras() {
    return {
      ...(schedule.length ? { payment_schedule: schedule } : {}),
      ...(typeof props.commercial.validity_days === "number" ? { validity_days: props.commercial.validity_days } : {}),
    };
  }

  function startFixed(nextItems: Item[]) {
    props.onChange({ kind: "fixed", currency, items: nextItems, discount_minor: String(props.commercial.discount_minor ?? "0"), tax_bps: Number(props.commercial.tax_bps ?? 0), ...extras() });
  }

  function updateItem(index: number, patch: Partial<Item>) {
    const next = items.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item);
    props.onChange({ ...props.commercial, kind: "fixed", items: next, discount_minor: String(props.commercial.discount_minor ?? "0"), tax_bps: Number(props.commercial.tax_bps ?? 0) });
  }

  const subtotal = items.reduce((sum, item) => sum + BigInt(item.unit_price_minor || "0") * BigInt(item.quantity || 0), BigInt(0));
  const discount = BigInt(String(props.commercial.discount_minor ?? "0"));
  const taxBps = Number(props.commercial.tax_bps ?? 0);
  const taxable = subtotal > discount ? subtotal - discount : BigInt(0);
  const tax = (taxable * BigInt(Number.isInteger(taxBps) ? taxBps : 0) + BigInt(5000)) / BigInt(10000);
  const total = taxable + tax;
  const amounts = paymentAmounts(total.toString(), schedule);

  function setSchedule(next: Milestone[]) {
    props.onChange({ ...props.commercial, payment_schedule: next.length ? next : undefined });
  }

  return (
    <div className="commercial-panel" data-field="investment">
      {missingAmounts ? <div className="dialog-form">
        <p className="form-hint">Add the missing investment amount. Totals are calculated automatically.</p>
        <label>Investment amount
          <input disabled={props.disabled} inputMode="decimal" placeholder="0.00" onBlur={(event) => {
            const minor = majorToMinor(event.target.value);
            if (minor) startFixed([{ description: "Proposal investment", quantity: 1, unit_price_minor: minor }]);
          }} />
        </label>
      </div> : null}
      {kind === "fixed" && items.length > 0 && <>
        <div className="table-scroll">
          <table className="directory-table commercial-table">
            <thead><tr><th>Item description</th><th>Qty</th><th>Unit price</th><th>Line total</th><th></th></tr></thead>
            <tbody>
              {items.map((item, index) => (
                <tr key={index}>
                  <td><input disabled={props.disabled} maxLength={160} value={item.description} onChange={(event) => updateItem(index, { description: event.target.value })} /></td>
                  <td><input disabled={props.disabled} type="number" min={1} max={100000} value={item.quantity} onChange={(event) => { const quantity = Number(event.target.value); if (Number.isInteger(quantity) && quantity >= 1) updateItem(index, { quantity }); }} /></td>
                  <td><input disabled={props.disabled} inputMode="decimal" value={minorToMajor(item.unit_price_minor)} onChange={(event) => { const minor = majorToMinor(event.target.value); if (minor) updateItem(index, { unit_price_minor: minor }); else if (!event.target.value.trim()) updateItem(index, { unit_price_minor: "0" }); }} /></td>
                  <td>{formatMinorAmount(currency, (BigInt(item.unit_price_minor || "0") * BigInt(item.quantity || 0)).toString())}</td>
                  <td>{!props.disabled && items.length > 1 && <button type="button" className="text-action is-danger" onClick={() => props.onChange({ ...props.commercial, items: items.filter((_, itemIndex) => itemIndex !== index) })}>Remove</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!props.disabled && <button type="button" className="text-action is-primary" onClick={() => props.onChange({ ...props.commercial, items: [...items, { description: "Additional item", quantity: 1, unit_price_minor: "0" }] })}>+ Add line item</button>}
        <div className="commercial-summary-grid">
          <div className="dialog-form">
            <label>Discount amount<input disabled={props.disabled} inputMode="decimal" value={minorToMajor(String(props.commercial.discount_minor ?? "0"))} onChange={(event) => { const minor = majorToMinor(event.target.value); if (minor) props.onChange({ ...props.commercial, discount_minor: minor }); }} /></label>
            <label>Tax rate (%)<input disabled={props.disabled} inputMode="decimal" value={(taxBps / 100).toString()} onChange={(event) => { const value = event.target.value; if (/^\d+(\.\d{1,2})?$/.test(value)) props.onChange({ ...props.commercial, tax_bps: Math.round(Number(value) * 100) }); }} /></label>
          </div>
          <div className="commercial-totals">
            <div><span>Subtotal</span><strong>{formatMinorAmount(currency, subtotal.toString())}</strong></div>
            <div><span>Discount</span><strong>−{formatMinorAmount(currency, discount.toString())}</strong></div>
            <div><span>Tax</span><strong>{taxBps ? formatMinorAmount(currency, tax.toString()) : "Not configured"}</strong></div>
            <div className="is-total"><span>Total</span><strong>{formatMinorAmount(currency, total.toString())}</strong></div>
          </div>
        </div>
      </>}
      {kind === "range" && <div className="form-grid">
        <label>Minimum estimate<input disabled={props.disabled} inputMode="decimal" value={minorToMajor(String(props.commercial.minimum_minor ?? "0"))} onChange={(event) => { const minor = majorToMinor(event.target.value); if (minor) props.onChange({ ...props.commercial, minimum_minor: minor }); }} /></label>
        <label>Maximum estimate<input disabled={props.disabled} inputMode="decimal" value={minorToMajor(String(props.commercial.maximum_minor ?? "0"))} onChange={(event) => { const minor = majorToMinor(event.target.value); if (minor) props.onChange({ ...props.commercial, maximum_minor: minor }); }} /></label>
      </div>}
      {kind !== "tbd" && <div className="dialog-form" style={{ marginTop: 16 }}>
        <h3>Payment schedule and validity</h3>
        <div className="dialog-form" data-field="payment_schedule">
        {!schedule.length ? <p className="form-hint">Add the missing payment schedule. Amounts are calculated from the saved total.</p> : <p className="form-hint">Payment amounts are calculated from the saved total.</p>}
        {schedule.map((item, index) => <div className="form-grid" key={index}>
          <label>Percent<input disabled={props.disabled} type="number" min={1} max={100} value={item.percent} onChange={(event) => { const percent = Number(event.target.value); if (Number.isInteger(percent)) setSchedule(schedule.map((entry, entryIndex) => entryIndex === index ? { ...entry, percent } : entry)); }} /></label>
          <label>Milestone<input disabled={props.disabled} maxLength={160} value={item.label} onChange={(event) => setSchedule(schedule.map((entry, entryIndex) => entryIndex === index ? { ...entry, label: event.target.value } : entry))} /></label>
          <p className="form-hint">{amounts[index] ? formatMinorAmount(currency, amounts[index]!.amount_minor) : ""}</p>
          {!props.disabled ? <button type="button" className="text-action is-danger" onClick={() => setSchedule(schedule.filter((_, entryIndex) => entryIndex !== index))}>Remove</button> : null}
        </div>)}
        {!props.disabled ? <button type="button" className="text-action is-primary" onClick={() => { const used = schedule.reduce((sum, item) => sum + item.percent, 0); setSchedule([...schedule, { percent: Math.max(1, 100 - used), label: schedule.length ? "Additional payment" : "Full payment" }]); }}>+ Add payment milestone</button> : null}
        </div>
        {!validity ? <p className="form-hint">Add how many days this proposal remains valid.</p> : null}
        <label data-field="validity_days">Proposal validity (days)<input disabled={props.disabled} type="number" min={1} max={3650} value={validity} onChange={(event) => {
          const next = event.target.value.trim();
          if (!next) { const rest = { ...props.commercial }; delete rest.validity_days; props.onChange(rest); return; }
          const days = Number(next);
          if (Number.isInteger(days) && days >= 1 && days <= 3650) props.onChange({ ...props.commercial, validity_days: days });
        }} /></label>
      </div>}
    </div>
  );
}
