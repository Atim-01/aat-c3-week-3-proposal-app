type RecordValue = Record<string, unknown>;
type PricingGap = { field: string; kind: "missing" | "conflict"; severity: "needs_confirmation"; message: string; sourceRefs: string[] };

const currencyBySymbol: Record<string, string> = { "$": "USD", "£": "GBP", "€": "EUR", "₦": "NGN" };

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

function parsedMinorAmount(raw: string): bigint | null {
  const [wholeRaw, fractionRaw = ""] = raw.split(".");
  if (!/^\d+$/.test(wholeRaw.replaceAll(",", ""))) return null;
  if (wholeRaw.includes(",") && !/^\d{1,3}(,\d{3})+$/.test(wholeRaw)) return null;
  if (fractionRaw.length > 2) return null;
  try { return BigInt(wholeRaw.replaceAll(",", "")) * BigInt(100) + BigInt((fractionRaw || "0").padEnd(2, "0")); }
  catch { return null; }
}

type MentionedAmount = { currency: string; minor: bigint };
function mentionedAmounts(notes: string): MentionedAmount[] {
  const amounts: MentionedAmount[] = [];
  const pattern = /\b(USD|NGN|GBP|EUR)\s*([\d,]+(?:\.\d{1,2})?)|([$£€₦])\s*([\d,]+(?:\.\d{1,2})?)|([\d,]+(?:\.\d{1,2})?)\s*(USD|NGN|GBP|EUR)\b/gi;
  for (const match of notes.matchAll(pattern)) {
    const currency = (match[1] ?? (match[3] ? currencyBySymbol[match[3]] : match[6]) ?? "").toUpperCase();
    const raw = match[2] ?? match[4] ?? match[5] ?? "";
    const minor = parsedMinorAmount(raw);
    if (currency && minor !== null) amounts.push({ currency, minor });
  }
  return amounts;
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

export function formatCanonicalCommercial(value: unknown, estimatedPricing = ""): string {
  const commercial = record(value);
  const currency = typeof commercial?.currency === "string" && /^[A-Z]{3}$/.test(commercial.currency) ? commercial.currency : null;
  if (!commercial || !currency) return "Confirmed pricing and commercial details need review before they can be displayed.";
  if (commercial.kind === "tbd") {
    const notes = estimatedPricing.trim();
    return notes ? `Currency: ${currency}\nEstimated pricing: ${notes}` : `Pricing type: To be determined.\nCurrency: ${currency}\nNo amount has been verified.`;
  }
  if (commercial.kind === "range") {
    const minimum = minorUnits(commercial.minimum_minor);
    const maximum = minorUnits(commercial.maximum_minor);
    if (minimum === null || maximum === null || minimum > maximum) return "Confirmed commercial range needs review before it can be displayed.";
    return `Pricing type: Verified range\nCurrency: ${currency}\nVerified proposal range: ${amount(currency, minimum)} to ${amount(currency, maximum)}\nTax treatment: not configured; confirm if applicable.`;
  }
  if (commercial.kind !== "fixed") return "Confirmed pricing and commercial details need review before they can be displayed.";
  const totals = fixedTotals(commercial);
  if (!totals) return "Confirmed fixed pricing needs review before it can be displayed.";
  const itemLabels = commercial.items as RecordValue[];
  const lines = itemLabels.map((item) => {
    const line = minorUnits(item.unit_price_minor)! * BigInt(item.quantity as number);
    const label = typeof item.description === "string" && item.description.trim() ? item.description.trim() : "Verified line item";
    return `${label} (quantity ${item.quantity}): ${amount(currency, line)}`;
  });
  const result = [`Pricing type: Fixed fee`, `Currency: ${currency}`, ...(lines.length === 1 ? [`Verified proposal fee: ${amount(currency, totals.taxable)}`] : lines), `Subtotal: ${amount(currency, totals.subtotal)}`];
  if (totals.discount > BigInt(0)) result.push(`Configured discount: ${amount(currency, totals.discount)}`);
  if (totals.taxBps > 0) {
    result.push(`Configured tax (${Math.floor(totals.taxBps / 100)}.${String(totals.taxBps % 100).padStart(2, "0")}%): ${amount(currency, totals.tax)}`);
    result.push(`Total including configured tax: ${amount(currency, totals.total)}`);
  } else {
    result.push("Tax treatment: not configured; confirm if applicable.");
    result.push(`Total before any unconfigured tax: ${amount(currency, totals.taxable)}`);
  }
  const schedule = Array.isArray(commercial.payment_schedule) ? commercial.payment_schedule as RecordValue[] : [];
  if (schedule.length) {
    result.push("Payment schedule:");
    let allocated = BigInt(0);
    schedule.forEach((item, index) => {
      const percent = typeof item.percent === "number" ? item.percent : 0;
      const label = typeof item.label === "string" && item.label.trim() ? item.label.trim() : "Payment";
      const recorded = minorUnits(item.amount_minor);
      const value = recorded ?? (index === schedule.length - 1 ? totals.total - allocated : (totals.total * BigInt(percent)) / BigInt(100));
      allocated += value;
      result.push(`- ${percent}% ${label}: ${amount(currency, value)}`);
    });
  }
  if (typeof commercial.validity_days === "number" && commercial.validity_days > 0) result.push(`Proposal validity: ${commercial.validity_days} days.`);
  return result.join("\n");
}

export function analyzePricingNotes(notes: string, commercialValue: unknown): PricingGap[] {
  const text = notes.trim();
  if (!text) return [];
  const commercial = record(commercialValue);
  if (!commercial || typeof commercial.currency !== "string") return [];
  const amounts = mentionedAmounts(text);
  const gaps: PricingGap[] = [];
  const taxMention = /\b(?:tax|taxes|vat|gst)\b/i.test(text);
  const taxExcluded = /\b(?:exclud(?:e|es|ed|ing)|excl\.?|plus)\b.{0,40}\b(?:tax|taxes|vat|gst)\b/i.test(text);
  const taxIncluded = /\b(?:includ(?:e|es|ed|ing)|incl\.?)\b.{0,40}\b(?:tax|taxes|vat|gst)\b/i.test(text);
  const mismatches: string[] = [];
  if (commercial.kind === "fixed") {
    const totals = fixedTotals(commercial);
    if (!totals) {
      if (amounts.length) mismatches.push("the canonical fixed-price snapshot is invalid");
    } else {
      const lineAmounts = new Set((commercial.items as RecordValue[]).map((item) => {
        const unit = minorUnits(item.unit_price_minor);
        const quantity = typeof item.quantity === "number" ? item.quantity : 0;
        return unit === null ? "" : (unit * BigInt(quantity)).toString();
      }));
      for (const noted of amounts) {
        const expected = taxIncluded ? totals.total : totals.taxable;
        if (noted.currency !== commercial.currency) mismatches.push(`${amount(noted.currency, noted.minor)} differs from ${amount(commercial.currency, expected)} in the canonical fixed-price snapshot`);
        else if (noted.minor !== expected && !lineAmounts.has(noted.minor.toString())) mismatches.push(`${amount(noted.currency, noted.minor)} differs from ${amount(commercial.currency, expected)} in the canonical fixed-price snapshot`);
      }
      if (taxExcluded && totals.taxBps > 0) mismatches.push("pricing notes exclude tax, while the canonical total includes configured tax");
    }
  } else if (commercial.kind === "range") {
    const minimum = minorUnits(commercial.minimum_minor);
    const maximum = minorUnits(commercial.maximum_minor);
    for (const noted of amounts) if (minimum === null || maximum === null || noted.currency !== commercial.currency || noted.minor < minimum || noted.minor > maximum) mismatches.push(`${amount(noted.currency, noted.minor)} falls outside the canonical range`);
  }
  if (mismatches.length) gaps.push({ field: "estimated_pricing", kind: "conflict", severity: "needs_confirmation", message: `Pricing notes conflict with canonical commercial data: ${[...new Set(mismatches)].join("; ")}. Resolve the difference in the pricing controls before client use.`, sourceRefs: ["intake:estimated_pricing", "commercial:kind"] });
  if (taxMention && commercial.kind === "fixed" && commercial.tax_bps === 0) gaps.push({ field: "tax_treatment", kind: "missing", severity: "needs_confirmation", message: "Pricing notes mention tax, but tax treatment is not configured in the canonical commercial record. Confirm whether tax is excluded, included, or not applicable.", sourceRefs: ["intake:estimated_pricing", "commercial:tax_bps"] });
  if (taxMention && commercial.kind === "range") gaps.push({ field: "tax_treatment", kind: "missing", severity: "needs_confirmation", message: "Pricing notes mention tax, but tax treatment is not configured for the canonical range. Confirm the treatment before client use.", sourceRefs: ["intake:estimated_pricing", "commercial:kind"] });
  return gaps;
}
