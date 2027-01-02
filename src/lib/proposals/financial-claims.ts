import { containsInstructions } from "@/lib/ai/untrusted-text";
import { canonicalSectionBodies } from "@/lib/proposals/canonical-sections";
import { extractCommercialFacts, parseAmounts } from "@/lib/proposals/commercial-extract";

export type FinancialClaim = { key: string; text: string };

const APP_RENDERED = new Set(["timeline", "investment", "terms"]);
const PRICE = /\b(?:pric(?:e|es|ed|ing)|fees?|investment|quot(?:e|ed|ation)|charge[sd]?|(?:total|project|overall) (?:cost|amount)|total (?:is|of))\b/i;
const COST = /\bcosts?\b/i;
const OFFER = /\b(?:we|our|us|proposal|project|engagement|investment|fees?|pric(?:e|es|ing)|total|services?|cost)\b/i;
const BUDGET = /\b(?:budget|ceiling|cap|within|not exceed|no more than|up to)\b/i;
const CONCESSION = /\b(?:discount(?:s|ed)?|rebates?|half[- ]price|free of charge|(?:at )?no (?:extra |additional )?(?:cost|charge)|full refund|money[- ]back|price reduction|(?:fees?|charges?|costs?|payments?) (?:is |are |will be |has been |have been )?waived|waiv(?:e|es|ing) (?:the |all |any |our )?(?:fees?|charges?|costs?|payments?))\b/i;
const NO_CONCESSION = /\b(?:no|not|without|never)\b(?: \w+){0,4} (?:discounts?|rebates?|refund|waived)\b/i;
const PAYMENT_SHARE = /\b(?:deposit|upfront|payable|instal?ments?|on (?:signing|acceptance)|tax|vat|gst)\b/i;

const amountKey = (item: { currency: string | null; minor: bigint }) => `${item.currency} ${item.minor}`;
const percents = (text: string) => [...text.matchAll(/(\d+(?:\.\d+)?)\s*(?:%|per ?cent\b)/gi)].map((match) => Number(match[1]));

/**
 * Finds prices, discounts and payment shares in generated narrative that the saved
 * commercial record and pricing notes do not support. Documents and other intake
 * fields are background only: they can never authorise a price or a discount.
 * Pass `background` to also report amounts that appear in no supplied text at all.
 */
export function unsupportedFinancialClaims(input: {
  sections: { key: string; body: string }[];
  intake: Record<string, unknown>;
  commercial: Record<string, unknown>;
  background?: string[];
}): FinancialClaim[] {
  const notes = String(input.intake.estimated_pricing ?? "");
  const pricingNotes = containsInstructions(notes) ? "" : notes;
  const canonical = canonicalSectionBodies({ intake: { ...input.intake, estimated_pricing: pricingNotes }, commercial: input.commercial });
  const authorised = [pricingNotes, canonical.investment, canonical.terms].join("\n");
  const budget = extractCommercialFacts({ estimatedPricing: pricingNotes, evidence: (input.background ?? []).map((text) => ({ name: "", text })) }).budget_minor;
  const canonicalAmounts = new Set(parseAmounts(`${canonical.investment}\n${canonical.terms}`).map(amountKey));
  const allowed = new Set([...canonicalAmounts, ...parseAmounts(pricingNotes).filter((item) => item.minor.toString() !== budget).map(amountKey)]);
  const allowedPercents = new Set(percents(authorised));
  const discount = BigInt(/^\d{1,18}$/.test(String(input.commercial.discount_minor ?? "")) ? String(input.commercial.discount_minor) : "0");
  const subtotal = BigInt(/^\d{1,18}$/.test(String(input.commercial.subtotal_minor ?? "")) ? String(input.commercial.subtotal_minor) : "0");
  if (discount > BigInt(0) && subtotal > BigInt(0)) allowedPercents.add(Number((discount * BigInt(10_000)) / subtotal) / 100);
  const concessionAllowed = discount > BigInt(0) || (CONCESSION.test(pricingNotes) && !NO_CONCESSION.test(pricingNotes));
  const background = input.background ? new Set([...Object.values(input.intake).map(String), ...input.background].flatMap((text) => parseAmounts(text)).map(amountKey)) : null;

  const unsupported = (sentence: string): boolean => {
    const concession = CONCESSION.test(sentence) && !NO_CONCESSION.test(sentence) && OFFER.test(sentence);
    if (concession && !concessionAllowed) return true;
    if ((concession || PAYMENT_SHARE.test(sentence)) && percents(sentence).some((value) => !allowedPercents.has(value))) return true;
    return parseAmounts(sentence).some((item) => {
      if (allowed.has(amountKey(item))) return false;
      const isBudget = item.minor.toString() === budget;
      if (isBudget && BUDGET.test(sentence)) return false;
      if (PRICE.test(sentence) || (COST.test(sentence) && (isBudget || OFFER.test(sentence.replace(/\bcosts?\b/gi, ""))))) return true;
      return background !== null && !background.has(amountKey(item));
    });
  };
  return input.sections.filter((section) => !APP_RENDERED.has(section.key)).flatMap((section) =>
    section.body.split(/(?<=[.!?])\s+|\n+/).map((text) => text.trim()).filter((text) => text && unsupported(text)).map((text) => ({ key: section.key, text })));
}
