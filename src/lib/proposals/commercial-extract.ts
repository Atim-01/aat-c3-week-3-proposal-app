import { SUPPORTED_CURRENCIES } from "@/lib/intake/fields";
import { majorToMinor } from "@/lib/intake/money";

export type ExtractedLineItem = { description: string; quantity: number; unit_price_minor: string };
export type ExtractedMilestone = { percent: number; label: string };
export type ExtractionConflict = { field: string; message: string };
export type CommercialExtraction = {
  currency: string | null;
  items: ExtractedLineItem[];
  total_minor: string | null;
  payment_schedule: ExtractedMilestone[];
  validity_days: number | null;
  timeline: string | null;
  conflicts: ExtractionConflict[];
  sources: string[];
  needsConfirmation: boolean;
  autoApply: boolean;
};

const CURRENCY_CODES = new Set<string>(SUPPORTED_CURRENCIES);
const WORD_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function parseMajor(raw: string): string | null {
  return majorToMinor(raw.replaceAll(",", "").replaceAll(" ", ""));
}

function detectCurrencies(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(/\b(USD|NGN|GBP|EUR)\b/gi)) found.add(match[1]!.toUpperCase());
  if (/₦/.test(text)) found.add("NGN");
  if (/(?<![A-Z])\$(?!\d*[A-Z])/i.test(text) && !/\bUSD\b/i.test(text) && !/₦/.test(text)) found.add("USD");
  if (/£/.test(text)) found.add("GBP");
  if (/€/.test(text)) found.add("EUR");
  return [...found];
}

function amountPattern(): RegExp {
  return /(?:\b(USD|NGN|GBP|EUR)\s*)?(?:[₦$£€]\s*)?(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(?:\s*(USD|NGN|GBP|EUR)\b)?/gi;
}

function lineAmount(line: string): { currency: string | null; minor: string } | null {
  const matches = [...line.matchAll(amountPattern())].filter((match) => {
    const raw = match[2] ?? "";
    return raw.includes(",") || raw.includes(".") || Number(raw) >= 1000 || Boolean(match[1] || match[3] || /[₦$£€]/.test(match[0]));
  });
  const last = matches.at(-1);
  if (!last?.[2]) return null;
  const minor = parseMajor(last[2]);
  if (!minor) return null;
  const currency = (last[1] ?? last[3] ?? (last[0].includes("₦") ? "NGN" : last[0].includes("£") ? "GBP" : last[0].includes("€") ? "EUR" : last[0].includes("$") ? "USD" : "")).toUpperCase() || null;
  return { currency: currency && CURRENCY_CODES.has(currency) ? currency : null, minor };
}

function cleanDescription(line: string): string {
  return line
    .replace(amountPattern(), " ")
    .replace(/\b(qty|quantity|x)\b[:\s]*\d+/gi, " ")
    .replace(/^[\s\-–—*•\d.)]+/, "")
    .replace(/[:\-–—|]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

function looksLikeTotal(line: string): boolean {
  return /\b(total|investment|grand total|project fee|overall fee|amount due)\b/i.test(line);
}

function looksLikeSchedule(line: string): boolean {
  return /\b(\d{1,3}\s*%|payment schedule|payment|milestone|deposit|instal+ment)\b/i.test(line);
}

function sourceLines(text: string): string[] {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length > 1) return lines;
  return text.split(/(?<=\.)\s+|;\s+/).map((line) => line.trim()).filter(Boolean);
}

function extractItems(text: string): ExtractedLineItem[] {
  const items: ExtractedLineItem[] = [];
  for (const rawLine of sourceLines(text)) {
    const line = rawLine.trim();
    if (!line || looksLikeTotal(line) || looksLikeSchedule(line) || /valid(?:ity)?|timeline|duration/i.test(line)) continue;
    const amount = lineAmount(line);
    const description = cleanDescription(line);
    if (!amount || description.length < 3) continue;
    const quantityMatch = line.match(/\b(?:qty|quantity)\s*[:x]?\s*(\d{1,6})\b/i) ?? line.match(/\b(\d{1,4})\s*[x×]\s*/i);
    const quantity = quantityMatch ? Number(quantityMatch[1]) : 1;
    if (!Number.isInteger(quantity) || quantity < 1) continue;
    items.push({ description, quantity, unit_price_minor: amount.minor });
  }
  return items.slice(0, 50);
}

function extractTotals(text: string): string[] {
  const totals: string[] = [];
  for (const rawLine of sourceLines(text)) {
    if (!looksLikeTotal(rawLine)) continue;
    const amount = lineAmount(rawLine);
    if (amount) totals.push(amount.minor);
  }
  const inline = text.match(/\b(?:total(?:\s+investment)?|investment)\b[^\n]{0,40}?((?:USD|NGN|GBP|EUR)\s*)?(?:[₦$£€]\s*)?(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{2})?)/i);
  if (inline?.[2]) {
    const minor = parseMajor(inline[2]);
    if (minor) totals.push(minor);
  }
  return unique(totals);
}

function extractSchedule(text: string): ExtractedMilestone[] {
  const slash = text.match(/\b(\d{1,3})\s*[\/\-]\s*(\d{1,3})\s*[\/\-]\s*(\d{1,3})\b/);
  if (slash) {
    const percents = [Number(slash[1]), Number(slash[2]), Number(slash[3])];
    if (percents.every((value) => value > 0 && value <= 100) && percents.reduce((sum, value) => sum + value, 0) === 100) {
      const labels = ["First payment", "Second payment", "Final payment"];
      const nearby = text.slice(Math.max(0, (slash.index ?? 0) - 80), (slash.index ?? 0) + 180);
      if (/kickoff|deposit|signing/i.test(nearby)) labels[0] = "On kickoff";
      if (/mid|progress|delivery/i.test(nearby)) labels[1] = "During delivery";
      if (/handover|completion|final/i.test(nearby)) labels[2] = "On completion";
      return percents.map((percent, index) => ({ percent, label: labels[index]! }));
    }
  }
  const milestones: ExtractedMilestone[] = [];
  const pattern = /(\d{1,3})\s*%\s*(?:[-–:]\s*)?([A-Za-z][A-Za-z0-9 ,/'()-]{2,80})/g;
  for (const match of text.matchAll(pattern)) {
    const percent = Number(match[1]);
    const label = match[2]!.replace(/\s+/g, " ").trim().slice(0, 160);
    if (percent >= 1 && percent <= 100 && label) milestones.push({ percent, label });
  }
  if (milestones.length >= 2 && milestones.reduce((sum, item) => sum + item.percent, 0) === 100) return milestones.slice(0, 12);
  return [];
}

function extractValidity(text: string): number[] {
  const days: number[] = [];
  for (const match of text.matchAll(/\b(?:valid(?:ity)?(?:\s+for)?|proposal\s+valid(?:ity)?)\s*(?:for\s*)?(\d{1,4})\s*days?\b/gi)) days.push(Number(match[1]));
  for (const match of text.matchAll(/\b(\d{1,4})\s*[- ]day(?:s)?\s+(?:proposal\s+)?valid(?:ity)?\b/gi)) days.push(Number(match[1]));
  return [...new Set(days.filter((value) => Number.isInteger(value) && value >= 1 && value <= 3650))];
}

function extractTimeline(text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/\b(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*[- ]?(week|weeks|month|months|day|days)\b/gi)) {
    const around = text.slice(Math.max(0, (match.index ?? 0) - 24), (match.index ?? 0) + match[0].length + 24);
    if (/valid/i.test(around)) continue;
    const raw = match[1]!.toLowerCase();
    const count = WORD_NUMBERS[raw] ?? Number(raw);
    if (!Number.isInteger(count) || count < 1) continue;
    const unit = match[2]!.toLowerCase().replace(/s$/, "");
    found.push(`${count} ${unit}${count === 1 ? "" : "s"}`);
  }
  return unique(found);
}

function itemTotal(items: ExtractedLineItem[]): bigint {
  return items.reduce((sum, item) => sum + BigInt(item.unit_price_minor) * BigInt(item.quantity), BigInt(0));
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
  const corpus = [pricing, timelineText, ...evidence.map((file) => file.text)].filter(Boolean).join("\n");
  const sources = unique([
    pricing ? "Intake pricing notes" : "",
    timelineText ? "Intake timeline" : "",
    ...evidence.map((file) => file.name),
  ]);
  const currencies = detectCurrencies(corpus);
  const selected = String(input.selectedCurrency ?? "").toUpperCase();
  const conflicts: ExtractionConflict[] = [];
  let currency = CURRENCY_CODES.has(selected) ? selected : currencies[0] ?? null;
  if (currencies.length > 1) conflicts.push({ field: "currency", message: `More than one currency appears in the supplied material: ${currencies.join(", ")}. Confirm the proposal currency.` });
  if (currency && currencies.length === 1 && currencies[0] !== currency) {
    conflicts.push({ field: "currency", message: `The supplied material uses ${currencies[0]}, while this proposal is set to ${currency}. Confirm the currency before using these amounts.` });
  }
  if (!currency && currencies.length === 1) currency = currencies[0]!;

  const items = extractItems([pricing, ...evidence.map((file) => file.text)].join("\n"));
  const totals = extractTotals(corpus);
  const summed = items.length ? itemTotal(items).toString() : null;
  let total = totals[0] ?? summed;
  if (totals.length > 1) conflicts.push({ field: "estimated_pricing", message: "The supplied material contains more than one total amount. Confirm the correct investment before using it." });
  if (summed && totals[0] && summed !== totals[0]) {
    conflicts.push({ field: "estimated_pricing", message: "The listed line items do not add up to the stated total. Confirm the pricing before it is saved." });
    total = totals[0];
  }
  if (!items.length && total) {
    items.push({ description: "Confirmed proposal investment", quantity: 1, unit_price_minor: total });
  }

  const schedules = [extractSchedule(pricing), ...evidence.map((file) => extractSchedule(file.text))].filter((item) => item.length);
  const payment = schedules[0] ?? [];
  if (schedules.length > 1 && JSON.stringify(schedules[0]) !== JSON.stringify(schedules[1])) {
    conflicts.push({ field: "payment_schedule", message: "Payment schedules in the intake and supporting documents do not match. Confirm the schedule before using it." });
  }

  const validities = unique([
    ...extractValidity(pricing).map(String),
    ...extractValidity(timelineText).map(String),
    ...evidence.flatMap((file) => extractValidity(file.text).map(String)),
  ]).map(Number);
  if (validities.length > 1) conflicts.push({ field: "validity_days", message: "More than one proposal validity period was found. Confirm the correct validity." });

  const timelines = unique([
    timelineText && !/^(tbd|to be confirmed|not confirmed|to be determined)$/i.test(timelineText) ? timelineText : "",
    ...extractTimeline(corpus),
  ]);
  if (timelines.length > 1 && timelineText && extractTimeline(timelineText)[0] && extractTimeline(corpus).some((item) => item !== extractTimeline(timelineText)[0])) {
    conflicts.push({ field: "proposed_timeline", message: "The intake timeline and supporting documents describe different delivery periods. Confirm the timeline." });
  }

  const autoApply = conflicts.length === 0 && items.length > 0 && Boolean(currency);
  return {
    currency,
    items,
    total_minor: total,
    payment_schedule: payment,
    validity_days: validities[0] ?? null,
    timeline: timelines[0] ?? (timelineText || null),
    conflicts,
    sources,
    needsConfirmation: conflicts.length > 0,
    autoApply,
  };
}

export function commercialFromExtraction(extraction: CommercialExtraction, fallbackCurrency: string) {
  if (!extraction.items.length || !extraction.currency && !fallbackCurrency) return null;
  if (extraction.conflicts.length) return null;
  return {
    kind: "fixed" as const,
    currency: extraction.currency || fallbackCurrency,
    items: extraction.items,
    discount_minor: "0",
    tax_bps: 0,
    ...(extraction.payment_schedule.length ? { payment_schedule: extraction.payment_schedule } : {}),
    ...(extraction.validity_days ? { validity_days: extraction.validity_days } : {}),
  };
}

export function canAutoApplyExtraction(extraction: CommercialExtraction): boolean {
  return extraction.autoApply && commercialFromExtraction(extraction, extraction.currency ?? "") !== null;
}
