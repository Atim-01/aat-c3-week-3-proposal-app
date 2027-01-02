import { extractCommercialFacts, parseAmounts, taxStatement } from "@/lib/proposals/commercial-extract";

type RecordValue = Record<string, unknown>;
type PricingGap = { field: string; kind: "missing" | "conflict"; severity: "needs_confirmation"; message: string; sourceRefs: string[] };

function record(value: unknown): RecordValue | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : null;
}

function minorUnits(value: unknown): bigint | null {
  if (typeof value !== "string" || !/^\d{1,14}$/.test(value)) return null;
  try { return BigInt(value); } catch { return null; }
}

function amount(currency: string, minor: bigint): string {
  const whole = (minor / BigInt(100)).toLocaleString("en-US");
  const cents = (minor % BigInt(100)).toString().padStart(2, "0");
  return `${currency} ${whole}.${cents}`;
}

function fixedTotals(commercial: RecordValue) {
  if (!Array.isArray(commercial.items) || commercial.items.length < 1 || commercial.items.length > 50) return null;
  let subtotal = BigInt(0);
  for (const rawItem of commercial.items) {
    const item = record(rawItem);
    const unit = minorUnits(item?.unit_price_minor);
    const quantity = item?.quantity;
    if (unit === null || typeof quantity !== "number" || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100_000) return null;
    subtotal += unit * BigInt(quantity);
  }
  const discount = minorUnits(commercial.discount_minor ?? "0");
  const taxBps = commercial.tax_bps ?? 0;
  if (discount === null || discount > subtotal || typeof taxBps !== "number" || !Number.isInteger(taxBps) || taxBps < 0 || taxBps > 10_000) return null;
  const taxable = subtotal - discount;
  const tax = (taxable * BigInt(taxBps) + BigInt(5_000)) / BigInt(10_000);
  const recordedSubtotal = commercial.subtotal_minor === undefined ? subtotal : minorUnits(commercial.subtotal_minor);
  const recordedTax = commercial.tax_minor === undefined ? tax : minorUnits(commercial.tax_minor);
  const recordedTotal = commercial.total_minor === undefined ? taxable + tax : minorUnits(commercial.total_minor);
  if (recordedSubtotal !== subtotal || recordedTax !== tax || recordedTotal !== taxable + tax) return null;
  return { subtotal, discount, taxable, tax, total: taxable + tax, taxBps };
}

export function fixedTotalMinor(value: unknown): string | null {
  const commercial = record(value);
  return commercial?.kind === "fixed" ? fixedTotals(commercial)?.total.toString() ?? null : null;
}

export type InvestmentView = {
  rows: { label: string; quantity: number; unit: string; amount: string }[];
  adjustments: { label: string; amount: string }[];
  total: { label: string; amount: string } | null;
  notes: string[];
};

/** One client-facing description of the saved price, shared by the editor, preview, stored text and PDF. */
export function investmentView(value: unknown, suppliedText = ""): InvestmentView {
  const message = (text: string): InvestmentView => ({ rows: [], adjustments: [], total: null, notes: [text] });
  const commercial = record(value);
  const currency = typeof commercial?.currency === "string" && /^[A-Z]{3}$/.test(commercial.currency) ? commercial.currency : null;
  if (!commercial || !currency) return message("Pricing needs review before it can be displayed.");
  if (commercial.kind === "tbd") return message("Investment: To be determined. No amount has been confirmed.");
  const statement = taxStatement(suppliedText);
  const taxNote = statement === "included" ? "Prices include applicable taxes." : statement === "excluded" ? "Applicable taxes are not included in these prices." : "Tax treatment: to be confirmed.";
  if (commercial.kind === "range") {
    const minimum = minorUnits(commercial.minimum_minor);
    const maximum = minorUnits(commercial.maximum_minor);
    if (minimum === null || maximum === null || minimum > maximum) return message("Pricing needs review before it can be displayed.");
    return { rows: [], adjustments: [], total: { label: "Estimated investment range", amount: `${amount(currency, minimum)} to ${amount(currency, maximum)}` }, notes: [taxNote] };
  }
  const totals = commercial.kind === "fixed" ? fixedTotals(commercial) : null;
  if (!totals) return message("Pricing needs review before it can be displayed.");
  const rows = (commercial.items as RecordValue[]).map((item) => {
    const unit = minorUnits(item.unit_price_minor)!;
    const quantity = item.quantity as number;
    return { label: typeof item.description === "string" && item.description.trim() ? item.description.trim() : "Project fee", quantity, unit: amount(currency, unit), amount: amount(currency, unit * BigInt(quantity)) };
  });
  const adjustments: InvestmentView["adjustments"] = [];
  if (totals.discount > BigInt(0) || totals.taxBps > 0) adjustments.push({ label: "Subtotal", amount: amount(currency, totals.subtotal) });
  if (totals.discount > BigInt(0)) adjustments.push({ label: "Discount", amount: `-${amount(currency, totals.discount)}` });
  if (totals.taxBps > 0) adjustments.push({ label: `Tax (${Math.floor(totals.taxBps / 100)}.${String(totals.taxBps % 100).padStart(2, "0")}%)`, amount: amount(currency, totals.tax) });
  return { rows, adjustments, total: { label: "Total investment", amount: amount(currency, totals.total) }, notes: totals.taxBps > 0 ? [] : [taxNote] };
}

export function formatCanonicalCommercial(value: unknown, suppliedText = ""): string {
  const view = investmentView(value, suppliedText);
  return [
    ...view.rows.map((row) => `${row.label}${row.quantity > 1 ? ` (${row.quantity} x ${row.unit})` : ""}: ${row.amount}`),
    ...view.adjustments.map((row) => `${row.label}: ${row.amount}`),
    ...(view.total ? [`${view.total.label}: ${view.total.amount}`] : []),
    ...view.notes,
  ].join("\n");
}

export function analyzePricingNotes(notes: string, commercialValue: unknown): PricingGap[] {
  const text = notes.trim();
  if (!text) return [];
  const commercial = record(commercialValue);
  if (!commercial || typeof commercial.currency !== "string") return [];
  const noted = extractCommercialFacts({ estimatedPricing: text });
  const gaps: PricingGap[] = [];
  const taxMention = /\b(?:tax|taxes|vat|gst)\b/i.test(text);
  const taxExcluded = taxStatement(text) === "excluded";
  const taxIncluded = taxStatement(text) === "included";
  const mismatches: string[] = [];
  if (commercial.kind === "fixed") {
    const totals = fixedTotals(commercial);
    if (!totals) {
      if (noted.total_minor) mismatches.push("the saved fixed price is invalid");
    } else {
      const currency = noted.currency ?? String(commercial.currency);
      const notedTotal = noted.total_minor === null ? null : BigInt(noted.total_minor);
      if (notedTotal !== null && (currency !== commercial.currency || (notedTotal !== totals.total && notedTotal !== totals.taxable))) mismatches.push(`${amount(currency, notedTotal)} differs from the saved total of ${amount(commercial.currency, totals.total)}`);
      if (taxExcluded && totals.taxBps > 0) mismatches.push("pricing notes exclude tax, while the saved total includes tax");
    }
  } else if (commercial.kind === "range") {
    const minimum = minorUnits(commercial.minimum_minor);
    const maximum = minorUnits(commercial.maximum_minor);
    for (const item of parseAmounts(text)) if (item.currency && (minimum === null || maximum === null || item.currency !== commercial.currency || item.minor < minimum || item.minor > maximum)) mismatches.push(`${amount(item.currency, item.minor)} falls outside the saved range`);
  }
  if (mismatches.length) gaps.push({ field: "estimated_pricing", kind: "conflict", severity: "needs_confirmation", message: `Pricing notes conflict with the saved price: ${[...new Set(mismatches)].join("; ")}. Resolve the difference in the pricing controls before client use.`, sourceRefs: ["intake:estimated_pricing", "commercial:kind"] });
  if (taxMention && !taxIncluded && commercial.kind === "fixed" && commercial.tax_bps === 0) gaps.push({ field: "tax_treatment", kind: "missing", severity: "needs_confirmation", message: "Pricing notes mention tax, but tax treatment is not configured in the canonical commercial record. Confirm whether tax is excluded, included, or not applicable.", sourceRefs: ["intake:estimated_pricing", "commercial:tax_bps"] });
  if (taxMention && !taxIncluded && commercial.kind === "range") gaps.push({ field: "tax_treatment", kind: "missing", severity: "needs_confirmation", message: "Pricing notes mention tax, but tax treatment is not configured for the canonical range. Confirm the treatment before client use.", sourceRefs: ["intake:estimated_pricing", "commercial:kind"] });
  return gaps;
}
