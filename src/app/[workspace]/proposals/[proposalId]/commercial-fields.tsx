"use client";

import { majorToMinor, minorToMajor, formatMinorAmount } from "@/lib/intake/money";

type Item = { description: string; quantity: number; unit_price_minor: string };
type Commercial = Record<string, unknown>;

export function CommercialFields(props: { commercial: Commercial; disabled: boolean; onChange: (next: Commercial) => void }) {
  const kind = String(props.commercial.kind ?? "tbd");
  const currency = String(props.commercial.currency ?? "USD");
  const items = Array.isArray(props.commercial.items) ? props.commercial.items as Item[] : [];

  function setKind(next: string) {
    if (next === "fixed") props.onChange({ kind: "fixed", currency, items: items.length ? items : [{ description: "Verified proposal fee", quantity: 1, unit_price_minor: "0" }], discount_minor: String(props.commercial.discount_minor ?? "0"), tax_bps: Number(props.commercial.tax_bps ?? 0) });
    else if (next === "range") props.onChange({ kind: "range", currency, minimum_minor: String(props.commercial.minimum_minor ?? "0"), maximum_minor: String(props.commercial.maximum_minor ?? "0") });
    else props.onChange({ kind: "tbd", currency, items: [] });
  }

  function updateItem(index: number, patch: Partial<Item>) {
    const next = items.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item);
    props.onChange({ ...props.commercial, kind: "fixed", items: next });
  }

  const subtotal = items.reduce((sum, item) => sum + BigInt(item.unit_price_minor || "0") * BigInt(item.quantity || 0), BigInt(0));
  const discount = BigInt(String(props.commercial.discount_minor ?? "0"));
  const taxBps = Number(props.commercial.tax_bps ?? 0);
  const taxable = subtotal > discount ? subtotal - discount : BigInt(0);
  const tax = (taxable * BigInt(Number.isInteger(taxBps) ? taxBps : 0) + BigInt(5000)) / BigInt(10000);

  return (
    <div className="commercial-panel">
      <div className="pricing-mode-row">
        <div className="view-tabs" role="group" aria-label="Pricing type">
          {[["fixed", "Fixed price"], ["range", "Price range"], ["tbd", "To be confirmed (TBD)"]].map(([id, label]) => (
            <button key={id} type="button" className={kind === id ? "is-active" : ""} disabled={props.disabled} onClick={() => setKind(id)}>{label}</button>
          ))}
        </div>
        <label>Currency
          <select disabled={props.disabled} value={currency} onChange={(event) => props.onChange({ ...props.commercial, currency: event.target.value })}>
            <option>USD</option><option>NGN</option><option>GBP</option><option>EUR</option>
          </select>
        </label>
      </div>
      {kind === "fixed" && <>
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
            <div className="is-total"><span>Total</span><strong>{formatMinorAmount(currency, (taxable + tax).toString())}</strong></div>
          </div>
        </div>
      </>}
      {kind === "range" && <div className="form-grid">
        <label>Minimum estimate<input disabled={props.disabled} inputMode="decimal" value={minorToMajor(String(props.commercial.minimum_minor ?? "0"))} onChange={(event) => { const minor = majorToMinor(event.target.value); if (minor) props.onChange({ ...props.commercial, minimum_minor: minor }); }} /></label>
        <label>Maximum estimate<input disabled={props.disabled} inputMode="decimal" value={minorToMajor(String(props.commercial.maximum_minor ?? "0"))} onChange={(event) => { const minor = majorToMinor(event.target.value); if (minor) props.onChange({ ...props.commercial, maximum_minor: minor }); }} /></label>
      </div>}
      {kind === "tbd" && <p className="empty-state">Pricing to be confirmed.</p>}
    </div>
  );
}
