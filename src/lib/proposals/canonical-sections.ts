import { bodyBlocks, type BodyBlock } from "@/lib/proposals/body-blocks";
import { extractCommercialFacts, validityDays } from "@/lib/proposals/commercial-extract";
import { fixedTotalMinor, formatCanonicalCommercial, investmentView, type InvestmentView } from "@/lib/proposals/commercial-presentation";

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

export type TermsView = {
  milestones: { percent: number; label: string; amount: string }[];
  conditions: string[];
  missing: string[];
};

const CONDITIONS_HEADING = "Commercial conditions";
const INTERNAL_TERMS = /\b(?:no (?:approved|managed) organi[sz]ation|organi[sz]ation legal terms|proposal commercial terms|do not add contractual clauses|human review process)/i;

function storedConditions(body: string): string[] {
  const lines = body.split(/\r?\n/).map((line) => line.trim());
  const start = lines.indexOf(CONDITIONS_HEADING);
  return start < 0 ? [] : lines.slice(start + 1).flatMap((line) => line.startsWith("- ") ? [line.slice(2)] : []);
}

/** Commercial terms only: schedule and validity come from the saved record, conditions from supplied text. */
export function termsView(commercialValue: unknown, supplied: string[] = []): TermsView {
  const commercial = record(commercialValue);
  const currency = typeof commercial.currency === "string" ? commercial.currency : "";
  const schedule = (Array.isArray(commercial.payment_schedule) ? commercial.payment_schedule as RecordValue[] : []).map((item) => ({ percent: Number(item.percent), label: String(item.label ?? "Payment") }));
  const total = fixedTotalMinor(commercial);
  const amounts = total ? paymentAmounts(total, schedule) : [];
  const milestones = schedule.map((item, index) => ({ ...item, amount: amounts[index] ? money(currency, BigInt(amounts[index]!.amount_minor)) : "" }));
  const validity = typeof commercial.validity_days === "number" && commercial.validity_days > 0 ? commercial.validity_days : null;
  const conditions = supplied.filter((item) => { const days = validityDays(item); return !days.length || (validity !== null && days.includes(validity)); });
  if (validity !== null && !conditions.some((item) => validityDays(item).includes(validity))) conditions.push(`This proposal is valid for ${validity} days.`);
  return {
    milestones,
    conditions,
    missing: [...(milestones.length ? [] : ["Payment schedule: to be confirmed."]), ...(validity === null ? ["Proposal validity: to be confirmed."] : [])],
  };
}

export function formatCanonicalTerms(commercialValue: unknown, conditions: string[] = []): string {
  const view = termsView(commercialValue, conditions);
  const groups = [
    view.milestones.length ? ["Payment schedule", ...view.milestones.map((item) => `- ${item.percent}% ${item.label}${item.amount ? `: ${item.amount}` : ""}`)] : [],
    view.conditions.length ? [CONDITIONS_HEADING, ...view.conditions.map((item) => `- ${item}`)] : [],
    view.missing,
  ];
  return groups.filter((group) => group.length).map((group) => group.join("\n")).join("\n\n");
}

export function formatCanonicalInvestment(commercialValue: unknown, suppliedText = ""): string {
  return formatCanonicalCommercial(commercialValue, suppliedText);
}

export function canonicalSectionBodies(input: { intake: RecordValue; commercial: unknown; evidence?: { name: string; text: string }[] }) {
  const pricing = String(input.intake.estimated_pricing ?? "");
  const { conditions } = extractCommercialFacts({ estimatedPricing: pricing, evidence: input.evidence });
  return {
    timeline: formatCanonicalTimeline(String(input.intake.proposed_timeline ?? "")),
    investment: formatCanonicalInvestment(input.commercial, [pricing, ...conditions].join("\n")),
    terms: formatCanonicalTerms(input.commercial, conditions),
  };
}

export function commercialTermsResolved(commercialValue: unknown): boolean {
  const commercial = record(commercialValue);
  const schedule = Array.isArray(commercial.payment_schedule) ? commercial.payment_schedule : [];
  return (commercial.kind === "fixed" || commercial.kind === "range") && schedule.length > 0 && typeof commercial.validity_days === "number";
}

/** True when a priced draft still stores text written before its commercial details were saved. */
export function commercialSectionsStale(commercialValue: unknown, sections: { key: string; body: string }[] | undefined): boolean {
  const kind = record(commercialValue).kind;
  if (kind !== "fixed" && kind !== "range") return false;
  const body = (key: string) => sections?.find((section) => section.key === key)?.body ?? "";
  return /^(?:Pricing type|Currency|Estimated pricing|Verified proposal)|Investment: To be determined|Tax treatment: not configured/im.test(body("investment"))
    || INTERNAL_TERMS.test(body("terms"))
    || (commercialTermsResolved(commercialValue) && /: to be confirmed\./i.test(body("terms")));
}

export type SectionView =
  | { type: "investment"; view: InvestmentView }
  | { type: "terms"; view: TermsView }
  | { type: "text"; blocks: BodyBlock[] };

/** Chooses how a section is shown. Every client-facing surface must render through this. */
export function sectionView(key: string, body: string, commercialValue?: unknown): SectionView {
  const kind = record(commercialValue).kind;
  const priced = kind === "fixed" || kind === "range";
  if (key === "investment") {
    if (priced || !/^(?:Currency|Pricing type):/.test(body.trim())) return { type: "investment", view: investmentView(commercialValue, body) };
    return { type: "text", blocks: bodyBlocks(body.replace(/^(?:Currency: [A-Z]{3}|Pricing type: .*)$/gm, "").replace(/^Estimated pricing:\s*/m, "")) };
  }
  if (key === "terms") {
    const cleaned = body.split(/\r?\n/).filter((line) => !INTERNAL_TERMS.test(line)).join("\n").trim();
    const canonical = !cleaned || /^Payment schedule\b/im.test(cleaned) || cleaned.includes(CONDITIONS_HEADING);
    if (canonical || commercialTermsResolved(commercialValue)) return { type: "terms", view: termsView(commercialValue, storedConditions(body)) };
    return { type: "text", blocks: bodyBlocks(cleaned) };
  }
  return { type: "text", blocks: bodyBlocks(body) };
}
