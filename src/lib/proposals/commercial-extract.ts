import { containsInstructions } from "@/lib/ai/untrusted-text";
import { SUPPORTED_CURRENCIES } from "@/lib/intake/fields";

export type ExtractedLineItem = { description: string; quantity: number; unit_price_minor: string };
export type ExtractedMilestone = { percent: number; label: string };
export type ExtractionConflict = { field: string; message: string };
export type TaxStatement = "included" | "excluded" | null;
export type CommercialExtraction = {
  currency: string | null;
  items: ExtractedLineItem[];
  discount_minor: string;
  tax_bps: number;
  total_minor: string | null;
  budget_minor: string | null;
  payment_schedule: ExtractedMilestone[];
  validity_days: number | null;
  conditions: string[];
  timeline: string | null;
  conflicts: ExtractionConflict[];
  sources: string[];
  needsConfirmation: boolean;
  autoApply: boolean;
};

export type MentionedAmount = { currency: string | null; minor: bigint; index: number; end: number };
type Section = "pricing" | "payment" | "conditions" | "budget" | "other";
type Segment = { text: string; section: Section };
type Milestone = ExtractedMilestone & { stated: bigint | null };
type Source = {
  name: string;
  isIntake: boolean;
  items: ExtractedLineItem[];
  totals: bigint[];
  budgets: bigint[];
  currencies: string[];
  discount: bigint;
  taxBps: number | null;
  taxAmount: bigint | null;
  schedule: Milestone[];
  instalments: { label: string; amount: bigint }[];
  validity: number[];
  conditions: string[];
};

const ZERO = BigInt(0);
const HUNDRED = BigInt(100);
const CURRENCY_CODES = new Set<string>(SUPPORTED_CURRENCIES);
const SYMBOLS: Record<string, string> = { "₦": "NGN", N: "NGN", "£": "GBP", "€": "EUR", $: "USD", US$: "USD" };
const MULTIPLIERS: Record<string, bigint> = {
  k: BigInt(1_000), thousand: BigInt(1_000), m: BigInt(1_000_000), mn: BigInt(1_000_000), million: BigInt(1_000_000), bn: BigInt(1_000_000_000), billion: BigInt(1_000_000_000),
};
const WORD_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fourteen: 14, thirty: 30, sixty: 60, ninety: 90,
};
const NUMBER = `\\d{1,3}|${Object.keys(WORD_NUMBERS).join("|")}`;

const TAX = /\b(?:tax|taxes|vat|gst)\b/i;
const TOTAL = /\b(?:total|investment|amount due|(?:overall|project|fixed) (?:fee|cost|price))\b/i;
const INSTALMENT = /\b(?:deposit|instal?lments?|balance due|(?:first|second|third|fourth|final|initial|upfront|advance|interim) payment)\b/i;
const PAYMENT_WORD = /\b(?:pay|paid|payable|payments?|deposit|instal?lments?|milestones?|invoiced?|upfront|acceptance|signing|kick-?off|handover)\b/i;
const BUDGET_BEFORE = /\b(?:budget|ceiling|cap(?:ped)?|limit(?:ed)?|maximum|max|not (?:to )?exceed(?:ing)?|no more than|up to|within|under|below)\b/i;
const BUDGET_AFTER = /^\W*(?:budget|ceiling|cap|limit|maximum|max)\b/i;
const CONDITION = /\b(?:no (?:recurring|subscription|hidden|additional|setup)\b|(?:additional|extra|out[- ]of[- ]scope)\b.*\b(?:separate|written|approv\w*|quot\w*|agree\w*)|refund\w*|cancell\w*|late payment)/i;

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function toMinor(whole: string, fraction: string, multiplier: bigint): bigint | null {
  const decimals = fraction.replace(/0+$/, "");
  const scaled = BigInt(whole.replaceAll(",", "") + decimals) * multiplier * HUNDRED;
  const divisor = BigInt(10) ** BigInt(decimals.length);
  return scaled % divisor === ZERO ? scaled / divisor : null;
}

/** Reads money amounts. Numbers without a currency count only where the surrounding text is about pricing. */
export function parseAmounts(text: string, allowBare = false): MentionedAmount[] {
  const pattern = /(?<![\w.,])(?:(USD|NGN|GBP|EUR)\s*|(US\$|[₦$£€]|N(?=\d))\s*)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?:\s*(k|thousand|mn|m|million|bn|billion)\b)?(?:\s*(USD|NGN|GBP|EUR)\b)?(?!\d|[.,]\d|\s*%)/gi;
  const amounts: MentionedAmount[] = [];
  for (const match of text.matchAll(pattern)) {
    const currency = (match[1] ?? (match[2] ? SYMBOLS[match[2].toUpperCase()] : undefined) ?? match[6] ?? "").toUpperCase() || null;
    const whole = match[3]!;
    if (!currency) {
      const looksLikeYear = /^(?:19|20)\d{2}$/.test(whole) && !match[4];
      if (!allowBare || match[5] || looksLikeYear || !(whole.includes(",") || Number(whole) >= 1000)) continue;
    }
    const minor = toMinor(whole, match[4] ?? "", match[5] ? MULTIPLIERS[match[5].toLowerCase()]! : BigInt(1));
    if (minor !== null) amounts.push({ currency, minor, index: match.index, end: match.index + match[0].length });
  }
  return amounts;
}

/** Says whether supplied text states that prices include or exclude tax. Silence stays unconfirmed. */
export function taxStatement(text: string): TaxStatement {
  if (/\b(?:exclud\w*|exclusive|excl|plus|not includ\w*|not inclusive)\b(?:(?!includ|inclus)[^.\n]){0,40}\b(?:tax|taxes|vat|gst)\b/i.test(text)
    || /\b(?:tax|taxes|vat|gst)\b[^.\n]{0,25}\b(?:not included|excluded|extra)\b/i.test(text)) return "excluded";
  if (/\b(?:includ\w*|inclusive|incl)\b(?:(?!exclu)[^.\n]){0,40}\b(?:tax|taxes|vat|gst)\b/i.test(text)
    || /\b(?:tax|taxes|vat|gst)\b[^.\n]{0,15}\bincluded\b/i.test(text)) return "included";
  return null;
}

export function validityDays(text: string): number[] {
  const days: number[] = [];
  const count = (raw: string, unit: string) => {
    const value = (WORD_NUMBERS[raw.toLowerCase()] ?? Number(raw)) * (/^week/i.test(unit) ? 7 : 1);
    if (Number.isInteger(value) && value >= 1 && value <= 3650) days.push(value);
  };
  for (const match of text.matchAll(new RegExp(`\\bvalid(?:ity)?\\b[^.\\n\\d]{0,40}?\\b(${NUMBER})\\b(?:\\s*\\(\\d{1,3}\\))?\\s*(?:calendar\\s+)?(days?|weeks?)\\b`, "gi"))) count(match[1]!, match[2]!);
  for (const match of text.matchAll(new RegExp(`\\b(${NUMBER})[\\s-]*(days?|weeks?)\\s+(?:(?:proposal|quote|offer|price)\\s+)?validity\\b`, "gi"))) count(match[1]!, match[2]!);
  return unique(days);
}

function stripBullet(line: string): string {
  return line.replace(/^\s*(?:[-–—*•]\s*|\d{1,2}[.)]\s+)/, "").trim();
}

function headingSection(line: string, isIntake: boolean): Section | null {
  const text = line.trim();
  if (!text || text.length > 90 || /^[-–—*•]|^\d{1,2}[.)]\s/.test(text) || /[.;,]$/.test(text) || /%/.test(text) || parseAmounts(text, true).length) return null;
  const capitals = /[A-Z]/.test(text) && text === text.toUpperCase();
  const shortLabel = text.split(/\s+/).length <= 6 && !/\b(?:includ\w*|inclusive|exclud\w*|are|is|no|not|will|requires?|valid|\d+\s*days?)\b/i.test(text);
  if (!capitals && !text.endsWith(":") && !shortLabel) return null;
  if (/\bbudget\b/i.test(text)) return isIntake ? "pricing" : "budget";
  if (/\b(?:pric(?:e|es|ing)|costs?|fees?|investment|quotation|quote|USD|NGN|GBP|EUR)\b/i.test(text)) return "pricing";
  if (/\b(?:payments?|instal?lments?|milestones?)\b/i.test(text)) return "payment";
  if (/\b(?:terms|conditions)\b/i.test(text)) return "conditions";
  return "other";
}

function segments(text: string, isIntake: boolean): Segment[] {
  const result: Segment[] = [];
  let section: Section = isIntake ? "pricing" : "other";
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const heading = headingSection(line, isIntake);
    if (heading) { section = heading; continue; }
    for (const part of stripBullet(line).split(/(?<=[.!?;])(?<!\b(?:approx|max|min|incl|excl|est|no)\.)\s+(?=[A-Z("“])/)) {
      if (part.trim()) result.push({ text: part.trim(), section });
    }
  }
  return result;
}

function isBudgetAmount(text: string, amounts: MentionedAmount[], index: number): boolean {
  const amount = amounts[index]!;
  const before = text.slice(Math.max(index ? amounts[index - 1]!.end : 0, amount.index - 60), amount.index);
  return BUDGET_BEFORE.test(before) || BUDGET_AFTER.test(text.slice(amount.end, amounts[index + 1]?.index ?? text.length));
}

function withoutAmounts(text: string, amounts: MentionedAmount[]): string {
  let result = text;
  for (const amount of [...amounts].reverse()) result = `${result.slice(0, amount.index)} ${result.slice(amount.end)}`;
  return result.replace(/\(\s*\)/g, " ");
}

function tidyLabel(text: string): string {
  const label = text
    .replace(/^[\s:;,.)\-–—|]+/, "")
    .replace(/^of (?:the )?(?:total |project |contract )?(?:fee|cost|investment|price|amount|value|total)\b\s*/i, "")
    .replace(/(?:[\s:;,.(\-–—|=]|\band\b)+$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return (label.charAt(0).toUpperCase() + label.slice(1)).slice(0, 160);
}

function readItem(text: string, amounts: MentionedAmount[]): ExtractedLineItem | null {
  const quantityMatch = text.match(/\b(?:qty|quantity)\s*[:x]?\s*(\d{1,6})\b/i) ?? text.match(/\b(\d{1,4})\s*[x×](?=\s)/i) ?? text.match(/\s[x×]\s*(\d{1,4})\b/i);
  const quantity = quantityMatch ? Number(quantityMatch[1]) : 1;
  const description = tidyLabel(withoutAmounts(text, amounts).replace(/\b(?:qty|quantity)\b[:\s]*\d+|\b\d{1,4}\s*[x×](?=\s)|\s[x×]\s*\d{1,4}\b/gi, " "));
  const last = amounts.at(-1);
  if (!last || description.length < 3 || !Number.isInteger(quantity) || quantity < 1) return null;
  const first = amounts[0]!;
  const unit = amounts.length > 1 && first.minor * BigInt(quantity) === last.minor ? first.minor : last.minor;
  return { description, quantity, unit_price_minor: unit.toString() };
}

function readSchedule(text: string): Milestone[] {
  const slash = text.match(/\b\d{1,3}(?:\s*%?\s*[/-]\s*\d{1,3}){1,5}\b/g) ?? [];
  for (const group of slash) {
    const percents = group.split(/[/-]/).map((value) => Number(value.replace("%", "").trim()));
    const start = text.indexOf(group);
    const line = text.slice(text.lastIndexOf("\n", start) + 1).split("\n")[0]!;
    if (percents.reduce((sum, value) => sum + value, 0) !== 100 || percents.some((value) => value < 1) || !PAYMENT_WORD.test(line)) continue;
    const labels = line.slice(line.indexOf(group) + group.length).replace(/^\s*%/, "").split(/[.;]/)[0]!.split(/,\s*(?:and\s+)?|\s+and\s+/).map(tidyLabel).filter(Boolean);
    return percents.map((percent, index) => ({ percent, label: labels.length === percents.length ? labels[index]! : index === percents.length - 1 ? "Final payment" : `Payment ${index + 1}`, stated: null }));
  }

  const found: (Milestone & { line: string; before: string })[] = [];
  let previousLine = "";
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    for (const sentence of stripBullet(rawLine).split(/(?<=[.;])\s+/)) {
      if (TAX.test(sentence) && !PAYMENT_WORD.test(sentence) || /\bdiscount\b/i.test(sentence)) continue;
      const matches = [...sentence.matchAll(/\b(\d{1,3})\s*%/g)];
      matches.forEach((match, index) => {
        const after = sentence.slice(match.index + match[0].length, matches[index + 1]?.index ?? sentence.length);
        const afterAmounts = parseAmounts(after);
        let label = tidyLabel(withoutAmounts(after, afterAmounts));
        if (label.length < 3) {
          const before = sentence.slice(index ? matches[index - 1]!.index + matches[index - 1]![0].length : 0, match.index);
          label = tidyLabel(withoutAmounts(before, parseAmounts(before)));
        }
        found.push({ percent: Number(match[1]), label: label || "Payment", stated: afterAmounts[0]?.minor ?? null, line: sentence, before: previousLine });
      });
    }
    previousLine = rawLine;
  }
  for (let start = 0; start < found.length; start += 1) {
    let sum = 0;
    for (let end = start; end < Math.min(found.length, start + 12); end += 1) {
      sum += found[end]!.percent;
      if (sum > 100) break;
      const group = found.slice(start, end + 1);
      if (sum === 100 && group.every((item) => item.percent > 0) && PAYMENT_WORD.test([group[0]!.before, ...group.map((item) => item.line)].join(" "))) {
        if (group.length === 1 && !/\b(?:pay\w*|paid|upfront|invoice\w*)\b/i.test(group[0]!.line)) continue;
        return group.map(({ percent, label, stated }) => ({ percent, label, stated }));
      }
    }
  }
  return [];
}

function sentence(text: string): string {
  const value = text.replace(/\s+/g, " ").trim().slice(0, 300);
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}${/[.!?]$/.test(value) ? "" : "."}`.replace(/;\.$/, ".");
}

function readSource(name: string, text: string, isIntake: boolean): Source {
  const source: Source = { name, isIntake, items: [], totals: [], budgets: [], currencies: [], discount: ZERO, taxBps: null, taxAmount: null, schedule: readSchedule(text), instalments: [], validity: [], conditions: [] };
  for (const { text: line, section } of segments(text, isIntake)) {
    if (isIntake || /\b(?:proposal|quot\w*|offer|price|pricing|bid|validity)\b/i.test(line)) source.validity.push(...validityDays(line));
    const all = parseAmounts(line, isIntake || section === "pricing");
    const budgetFlags = all.map((_, index) => section === "budget" || isBudgetAmount(line, all, index));
    source.budgets.push(...all.filter((_, index) => budgetFlags[index]).map((amount) => amount.minor));
    const amounts = all.filter((_, index) => !budgetFlags[index]);
    const isTax = TAX.test(line);
    const hasPercent = /\d\s*%/.test(line) && !isTax && !/\bdiscount\b/i.test(line);

    if (!amounts.length) {
      if (all.length || hasPercent || /\b\d{1,3}\s*\/\s*\d{1,3}\b/.test(line)) continue;
      const inTerms = isIntake && (section === "conditions" || section === "payment");
      if (inTerms || CONDITION.test(line) || taxStatement(line)) source.conditions.push(sentence(line));
      continue;
    }
    if (hasPercent || INSTALMENT.test(line)) {
      if (!hasPercent) source.instalments.push({ label: tidyLabel(withoutAmounts(line, all)) || "Payment", amount: amounts[0]!.minor });
      continue;
    }
    if (/\bsub-?total\b/i.test(line)) continue;
    const currencies = amounts.flatMap((amount) => amount.currency ? [amount.currency] : []);
    if (TOTAL.test(line)) {
      if (amounts.length > 1 && !currencies.length) continue;
      source.totals.push(amounts[0]!.minor);
      source.currencies.push(...currencies);
      continue;
    }
    if (section === "payment") { source.instalments.push({ label: tidyLabel(withoutAmounts(line, all)) || "Payment", amount: amounts[0]!.minor }); continue; }
    if (section === "conditions") { if (isIntake) source.conditions.push(sentence(line)); continue; }
    if (/\bvalid(?:ity)?\b|\boptional\b/i.test(line)) continue;
    if (/\bdiscount\b/i.test(line)) { source.discount += amounts.at(-1)!.minor; continue; }
    if (isTax && !taxStatement(line)) {
      const rate = line.match(/(\d{1,2})(?:\.(\d{1,2}))?\s*%/);
      source.taxBps = rate ? Number(rate[1]) * 100 + Number((rate[2] ?? "").padEnd(2, "0")) : null;
      source.taxAmount = amounts.at(-1)!.minor;
      continue;
    }
    if (!isIntake && (line.length > 140 || /\w/.test(line.slice(amounts.at(-1)!.end)))) continue;
    const parts = isIntake && amounts.length > 1 ? line.split(/;\s*|,\s+(?:and\s+)?|\s+and\s+/) : [];
    const splitAmounts = parts.map((part) => parseAmounts(part, true));
    const rows = parts.length > 1 && splitAmounts.every((entry) => entry.length <= 1) && splitAmounts.filter((entry) => entry.length).length === amounts.length
      ? parts.flatMap((part, index) => splitAmounts[index]!.length ? [readItem(part, splitAmounts[index]!)] : [])
      : [readItem(line, amounts)];
    const items = rows.flatMap((item) => item ? [item] : []);
    if (items.length) { source.items.push(...items); source.currencies.push(...currencies); }
  }
  source.items = source.items.slice(0, 50);
  source.totals = unique(source.totals);
  source.validity = unique(source.validity);
  source.currencies = unique(source.currencies);
  return source;
}

function computed(source: Source) {
  const subtotal = source.items.reduce((sum, item) => sum + BigInt(item.unit_price_minor) * BigInt(item.quantity), ZERO);
  const taxable = subtotal - source.discount;
  let taxBps = source.taxBps ?? 0;
  if (source.taxAmount !== null && source.taxBps === null && taxable > ZERO && (source.taxAmount * BigInt(10_000)) % taxable === ZERO) taxBps = Number((source.taxAmount * BigInt(10_000)) / taxable);
  const tax = (taxable * BigInt(taxBps) + BigInt(5_000)) / BigInt(10_000);
  const taxAgrees = source.taxAmount === null || source.taxAmount === tax;
  return { subtotal, taxable, taxBps, total: taxable + tax, valid: taxable >= ZERO && taxAgrees };
}

function durationDays(raw: string, unit: string): number {
  return (WORD_NUMBERS[raw.toLowerCase()] ?? Number(raw)) * (/^week/i.test(unit) ? 7 : /^month/i.test(unit) ? 30 : 1);
}

/** Only explicit statements of the whole engagement's length count, not individual weeks, baselines or validity. */
function projectDurations(text: string): number[] {
  const unit = "(days?|weeks?|months?)";
  const patterns = [
    new RegExp(`\\b(${NUMBER})[\\s-]+${unit}\\s+(?:\\w+\\s+){0,2}?(?:project|pilot|programme|program|engagement|delivery|implementation|rollout|timeline)\\b`, "gi"),
    new RegExp(`\\b(?:duration|timeline|(?:delivered|completed|delivery) (?:in|within|over|takes))\\b[^.\\n\\d]{0,25}?\\b(${NUMBER})[\\s-]+${unit}\\b`, "gi"),
  ];
  return unique(patterns.flatMap((pattern) => [...text.matchAll(pattern)].filter((match) => !/valid/i.test(match[0])).map((match) => durationDays(match[1]!, match[2]!))));
}

function firstDuration(text: string): number[] {
  const match = text.match(new RegExp(`\\b(${NUMBER})[\\s-]+(days?|weeks?|months?)\\b`, "i"));
  return match ? [durationDays(match[1]!, match[2]!)] : [];
}

function money(currency: string | null, minor: bigint): string {
  return `${currency ? `${currency} ` : ""}${(minor / HUNDRED).toLocaleString("en-US")}.${(minor % HUNDRED).toString().padStart(2, "0")}`;
}

export function extractCommercialFacts(input: {
  estimatedPricing?: string;
  proposedTimeline?: string;
  selectedCurrency?: string;
  evidence?: { name: string; text: string }[];
}): CommercialExtraction {
  const pricing = String(input.estimatedPricing ?? "").trim();
  const timelineText = String(input.proposedTimeline ?? "").trim();
  const evidence = input.evidence ?? [];
  const intake = readSource("Intake pricing notes", pricing, true);
  // A source that tries to direct the AI is still readable content, but it cannot supply prices or terms.
  const read = [{ source: intake, text: pricing }, ...evidence.map((file) => ({ source: readSource(file.name, file.text, false), text: file.text }))];
  const rejected = read.filter((item) => containsInstructions(item.text)).map((item) => item.source);
  const sources = read.map((item) => item.source).filter((source) => !rejected.includes(source));
  const conflicts: ExtractionConflict[] = [];

  // Price: the intake leads; a document leads only when the intake states no price.
  const priced = sources.filter((source) => source.items.length || source.totals.length);
  const lead = priced.find((source) => source.isIntake) ?? priced.find((source) => source.totals.length) ?? priced[0];
  let items: ExtractedLineItem[] = [];
  let total: bigint | null = null;
  let discount = ZERO;
  let taxBps = 0;
  for (const source of rejected) {
    const neededForPrice = !lead && (source.items.length > 0 || source.totals.length > 0);
    conflicts.push({ field: neededForPrice ? "estimated_pricing" : "source_instructions", message: `${source.name} contains instructions aimed at the AI or the approval process. They were not followed, and its prices and terms were not used.${neededForPrice ? " Enter the confirmed investment amount." : ""}` });
  }
  if (lead) {
    const math = computed(lead);
    const expected = [math.total, math.taxable, math.subtotal];
    total = lead.items.length && lead.totals.includes(math.total) ? math.total : lead.totals[0] ?? math.total;
    if (lead.totals.length > 1 && (!lead.items.length || lead.totals.some((value) => !expected.includes(value)))) {
      conflicts.push({ field: "estimated_pricing", message: `${lead.name} states more than one total: ${lead.totals.map((value) => money(lead.currencies[0] ?? null, value)).join(" and ")}. Keep the correct investment amount.` });
    } else if (lead.items.length && (!math.valid || total !== math.total)) {
      conflicts.push({ field: "estimated_pricing", message: `The line items add up to ${money(lead.currencies[0] ?? null, math.total)}, but the stated total is ${money(lead.currencies[0] ?? null, total)}. Correct the amounts.` });
    }
    if (!lead.isIntake && lead.discount > ZERO) conflicts.push({ field: "estimated_pricing", message: `${lead.name} includes a discount of ${money(lead.currencies[0] ?? null, lead.discount)} that is not in the intake. Enter the confirmed investment amount.` });
    const breakdown = lead.items.length ? lead : priced.find((source) => source.items.length && (source.isIntake || source.discount === ZERO) && computed(source).valid && computed(source).total === total);
    if (breakdown) {
      items = breakdown.items;
      discount = breakdown.discount;
      taxBps = computed(breakdown).taxBps;
    } else {
      items = [{ description: "Project investment", quantity: 1, unit_price_minor: total.toString() }];
    }
    for (const source of priced) {
      if (source === lead || !source.totals.length || source.totals.includes(total)) continue;
      conflicts.push({ field: "estimated_pricing", message: `${lead.name} gives a total of ${money(lead.currencies[0] ?? null, total)}, while ${source.name} gives ${money(source.currencies[0] ?? null, source.totals[0]!)}. Keep the correct investment amount.` });
    }
  }

  const offers = priced.filter((source) => source === lead || source.totals.length);
  const currencies = unique(offers.flatMap((source) => source.currencies));
  const selected = String(input.selectedCurrency ?? "").toUpperCase();
  const currency = CURRENCY_CODES.has(selected) ? selected : currencies[0] ?? null;
  if (currencies.length > 1) conflicts.push({ field: "currency", message: `The supplied prices use more than one currency: ${currencies.join(", ")}. Choose the proposal currency.` });
  else if (currency && currencies[0] && currencies[0] !== currency) conflicts.push({ field: "currency", message: `The supplied prices use ${currencies[0]}, while this proposal is set to ${currency}. Correct the currency.` });

  // Payment: wording may differ between sources; only different percentages or amounts conflict.
  const scheduled = sources.filter((source) => source.schedule.length);
  let schedule = scheduled[0]?.schedule ?? [];
  const percents = (list: Milestone[]) => list.map((item) => item.percent).join("/");
  const otherSchedule = scheduled.find((source) => percents(source.schedule) !== percents(schedule));
  if (otherSchedule) conflicts.push({ field: "payment_schedule", message: `${scheduled[0]!.name} gives a ${percents(schedule)} payment schedule, while ${otherSchedule.name} gives ${percents(otherSchedule.schedule)}. Keep the correct schedule.` });
  const stated = schedule.find((item) => total !== null && item.stated !== null && item.stated * HUNDRED !== total * BigInt(item.percent));
  if (stated) conflicts.push({ field: "payment_schedule", message: `The ${stated.percent}% payment is listed as ${money(currency, stated.stated!)}, which is not ${stated.percent}% of the total. Correct the payment schedule.` });
  if (!schedule.length && total) {
    const amount = total;
    const instalments = sources.map((source) => source.instalments).find((list) => list.length > 1 && list.reduce((sum, item) => sum + item.amount, ZERO) === amount && list.every((item) => item.amount > ZERO && (item.amount * HUNDRED) % amount === ZERO));
    if (instalments) schedule = instalments.map((item) => ({ percent: Number((item.amount * HUNDRED) / amount), label: item.label, stated: item.amount }));
  }

  const validities = unique([...sources.flatMap((source) => source.validity), ...validityDays(timelineText)]);
  if (validities.length > 1) conflicts.push({ field: "validity_days", message: `More than one proposal validity period is stated: ${validities.join(" and ")} days. Keep the correct period.` });

  const intakeDurations = projectDurations(timelineText).length ? projectDurations(timelineText) : firstDuration(timelineText);
  const agrees = (left: number, right: number) => Math.abs(left - right) * 10 <= Math.max(left, right);
  const otherTimeline = intakeDurations.length ? evidence.find((file) => {
    const found = projectDurations(file.text);
    return found.length > 0 && !found.some((value) => intakeDurations.some((own) => agrees(own, value)));
  }) : undefined;
  if (otherTimeline) conflicts.push({ field: "proposed_timeline", message: `The intake timeline and ${otherTimeline.name} state different project durations. Correct the timeline.` });

  const documentConditions = priced.filter((source) => !source.isIntake && total !== null && source.totals.includes(total)).flatMap((source) => source.conditions);
  const conditions = [...new Map((intake.conditions.length ? intake.conditions : documentConditions).map((item) => [item.toLowerCase(), item])).values()].slice(0, 12);

  const priceConflict = conflicts.some((item) => item.field === "estimated_pricing" || item.field === "currency");
  return {
    currency,
    items,
    discount_minor: discount.toString(),
    tax_bps: taxBps,
    total_minor: total?.toString() ?? null,
    budget_minor: sources.flatMap((source) => source.budgets)[0]?.toString() ?? null,
    payment_schedule: schedule.slice(0, 12).map(({ percent, label }) => ({ percent, label })),
    validity_days: validities[0] ?? null,
    conditions,
    timeline: timelineText || null,
    conflicts,
    sources: [...(pricing ? [intake.name] : []), ...(timelineText ? ["Intake timeline"] : []), ...evidence.map((file) => file.name)],
    needsConfirmation: conflicts.length > 0,
    autoApply: !priceConflict && items.length > 0 && Boolean(currency),
  };
}

/** Payment schedule and validity that the sources state without contradiction. */
export function uncontestedTerms(extraction: CommercialExtraction) {
  const contested = new Set(extraction.conflicts.map((item) => item.field));
  return {
    ...(extraction.payment_schedule.length && !contested.has("payment_schedule") ? { payment_schedule: extraction.payment_schedule } : {}),
    ...(extraction.validity_days && !contested.has("validity_days") ? { validity_days: extraction.validity_days } : {}),
  };
}

export function commercialFromExtraction(extraction: CommercialExtraction, fallbackCurrency: string) {
  const currency = extraction.currency || fallbackCurrency;
  if (!extraction.items.length || !currency) return null;
  if (extraction.conflicts.some((item) => item.field === "estimated_pricing" || item.field === "currency")) return null;
  return { kind: "fixed" as const, currency, items: extraction.items, discount_minor: extraction.discount_minor, tax_bps: extraction.tax_bps, ...uncontestedTerms(extraction) };
}

export function canAutoApplyExtraction(extraction: CommercialExtraction): boolean {
  return extraction.autoApply && commercialFromExtraction(extraction, extraction.currency ?? "") !== null;
}
