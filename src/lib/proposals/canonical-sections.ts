import { formatCanonicalCommercial } from "@/lib/proposals/commercial-presentation";

type RecordValue = Record<string, unknown>;

function record(value: unknown): RecordValue {
  return value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
}

function money(currency: string, minor: bigint): string {
  const whole = (minor / BigInt(100)).toLocaleString("en-US");
  const cents = (minor % BigInt(100)).toString().padStart(2, "0");
  return `${currency} ${whole}.${cents}`;
}

export function paymentAmounts(totalMinor: string, schedule: { percent: number; label: string }[]): { percent: number; label: string; amount_minor: string }[] {
  if (!/^\d{1,18}$/.test(totalMinor) || !schedule.length) return [];
  const total = BigInt(totalMinor);
  let allocated = BigInt(0);
  return schedule.map((item, index) => {
    const amount = index === schedule.length - 1 ? total - allocated : (total * BigInt(item.percent)) / BigInt(100);
    allocated += amount;
    return { percent: item.percent, label: item.label, amount_minor: amount.toString() };
  });
}

export function formatCanonicalTimeline(proposedTimeline: string | undefined): string {
  const text = String(proposedTimeline ?? "").trim();
  if (!text) return "Timeline not confirmed.";
  if (/^(tbd|to be confirmed|not confirmed|to be determined)$/i.test(text)) return `Proposed timeline (not confirmed): ${text}`;
  return text;
}

export function formatCanonicalTerms(commercialValue: unknown): string {
  const commercial = record(commercialValue);
  const currency = typeof commercial.currency === "string" ? commercial.currency : "";
  const lines = ["Proposal commercial terms"];
  const schedule = Array.isArray(commercial.payment_schedule) ? commercial.payment_schedule as { percent?: unknown; label?: unknown; amount_minor?: unknown }[] : [];
  const total = typeof commercial.total_minor === "string" ? commercial.total_minor
    : commercial.kind === "fixed" && Array.isArray(commercial.items)
      ? (commercial.items as { unit_price_minor?: string; quantity?: number }[]).reduce((sum, item) => sum + BigInt(String(item.unit_price_minor ?? "0")) * BigInt(Number(item.quantity ?? 0)), BigInt(0)).toString()
      : null;
  if (schedule.length && currency && total) {
    lines.push("Payment schedule:");
    for (const item of paymentAmounts(total, schedule.map((entry) => ({ percent: Number(entry.percent), label: String(entry.label ?? "Payment") })))) {
      lines.push(`- ${item.percent}% ${item.label}: ${money(currency, BigInt(item.amount_minor))}`);
    }
  } else {
    lines.push("Payment schedule: to be confirmed.");
  }
  if (typeof commercial.validity_days === "number" && commercial.validity_days > 0) {
    lines.push(`Proposal validity: ${commercial.validity_days} days.`);
  } else {
    lines.push("Proposal validity: to be confirmed.");
  }
  lines.push("");
  lines.push("Organisation legal terms");
  lines.push("No approved organisation legal terms are configured for this workspace. These commercial terms do not add contractual clauses.");
  return lines.join("\n");
}

export function formatCanonicalInvestment(commercialValue: unknown, estimatedPricing = ""): string {
  return formatCanonicalCommercial(commercialValue, estimatedPricing);
}

export function previewTermsBody(commercialValue: unknown, frozenBody = ""): string {
  if (commercialTermsResolved(commercialValue)) return formatCanonicalTerms(commercialValue);
  return frozenBody;
}

export function commercialTermsResolved(commercialValue: unknown): boolean {
  const commercial = record(commercialValue);
  const schedule = Array.isArray(commercial.payment_schedule) ? commercial.payment_schedule : [];
  return commercial.kind === "fixed" || commercial.kind === "range"
    ? schedule.length > 0 && typeof commercial.validity_days === "number"
    : false;
}
