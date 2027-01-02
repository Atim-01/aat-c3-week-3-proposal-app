import { STEP_FIELD_KEYS, STEP_REQUIRED_FIELDS } from "@/lib/intake/steps";
import { commercialTermsResolved } from "@/lib/proposals/canonical-sections";
import { parseAmounts } from "@/lib/proposals/commercial-extract";
import { analyzePricingNotes, fixedTotalMinor } from "@/lib/proposals/commercial-presentation";
import { unsupportedFinancialClaims } from "@/lib/proposals/financial-claims";

export type AttentionAction = "intake" | "pricing" | "terms" | "timeline" | "sources" | "contact";

/** Where the edit or view action leads: an intake field, or a section in the editor. */
export type AttentionTarget = { step: number; field: string } | { section: string };

export type AttentionItem = {
  id: string;
  title: string;
  detail: string;
  action: AttentionAction;
  actionLabel: string;
  target: AttentionTarget;
  /** Missing required details and financial discrepancies must be corrected and cannot be acknowledged. */
  required: boolean;
  keepLabel: "Keep as is" | "Looks good";
  /** Changes whenever the wording of the warning or the content it refers to changes. */
  fingerprint: string;
};

type NewItem = Omit<AttentionItem, "required" | "keepLabel" | "fingerprint"> & { required?: boolean; keepLabel?: AttentionItem["keepLabel"]; content: string };
type SectionBody = { key: string; body: string };

type GapLike = { field?: string; kind?: string; message?: string; severity?: string };

const INTERNAL = /\b(canonical|snapshot|commercial:|intake:|revision|candidate|fingerprint|minor units?|rpc)\b/i;
const COMMERCIAL_FIELD = /^(?:commercial|estimated_pricing|pricing|budget|investment|payment|validity|tax|terms|approved_terms|section:(?:investment|terms|timeline))/;
const COMMERCIAL_TEXT = /\b(?:budget|ceiling|pric(?:e|es|ing)|payment|instal?ments?|validity|valid for|legal terms|commercial terms)\b/i;
const FIELD_TITLES: Record<string, string> = {
  client_name: "Check the client contact", contact_name: "Check the client contact", client_email: "Check the client email", salesperson_name: "Check the salesperson name",
  client_needs_summary: "Complete the client needs", project_scope: "Complete the project scope", goals_and_objectives: "Complete the objectives", recommended_services: "Complete the services",
};

function clean(message: string): string {
  return message.replace(/\s+/g, " ").trim();
}

/** An unsupported number that is part of a money amount is a financial claim, not ordinary wording. */
function claimsMoney(message: string, body: string): boolean {
  const claims = message.match(/numeric claim\(s\): (.+)\.$/)?.[1]?.split(", ") ?? [];
  return parseAmounts(body).some((item) => claims.some((claim) => body.slice(item.index, item.end).includes(claim)));
}

function sectionGapResolved(message: string, body: string | undefined): boolean {
  const claims = message.match(/numeric claim\(s\): (.+)\.$/)?.[1]?.split(", ");
  return Boolean(claims && body !== undefined && !claims.some((claim) => body.includes(claim)));
}

/** cyrb53: a short, stable content fingerprint. It is not used for security. */
function fingerprintOf(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(16).padStart(14, "0");
}

const COMMON_WORDS = new Set(["about", "before", "client", "confirm", "confirmed", "details", "proposal", "provided", "section", "should", "supplied", "their", "these", "this", "where", "which", "with"]);
const OPEN_WORDING = /\b(?:to be (?:confirmed|agreed|determined)|(?:will|should|must|needs? to) be (?:confirmed|agreed)|subject to (?:confirmation|agreement)|not (?:yet )?(?:been )?confirmed|unconfirmed)\b/i;
const ASKS_TO_CONFIRM = /\b(?:confirm|unconfirmed|missing|not (?:been |yet )*(?:supplied|provided|specified|confirmed|stated))\b/i;

function keywords(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[a-z]{5,}/g) ?? []).filter((word) => !COMMON_WORDS.has(word)).map((word) => word.replace(/s$/, "")));
}

function overlap(message: Set<string>, text: string): number {
  const words = keywords(text);
  return [...message].filter((word) => words.has(word)).length;
}

/** True when the generated text already carries the caution the warning asks for. */
function wordingSatisfies(message: string, sections: SectionBody[]): boolean {
  const sentences = sections.flatMap((section) => section.body.split(/(?<=[.!?])\s+|\n+/));
  const words = keywords(message);
  if (/\btargets?\b/i.test(message) && /\bnot (?:a )?(?:guarantee|commitment|promise)/i.test(message)) {
    const promised = sentences.some((sentence) => /\bguarantee/i.test(sentence) && !/\b(?:not|no|never|without|cannot)\b/i.test(sentence));
    return !promised && sentences.some((sentence) => /\btargets?\b/i.test(sentence) && overlap(words, sentence) >= 2);
  }
  return ASKS_TO_CONFIRM.test(message) && sentences.some((sentence) => OPEN_WORDING.test(sentence) && overlap(words, sentence) >= 2);
}

function closestSection(message: string, sections: SectionBody[]): SectionBody {
  const words = keywords(message);
  let best = sections.find((section) => section.key === "executive_summary") ?? { key: "executive_summary", body: "" };
  let score = 0;
  for (const section of sections) {
    const next = overlap(words, section.body);
    if (next > score) { best = section; score = next; }
  }
  return best;
}

/** Hides advisory warnings the owner kept, until the content behind them changes. */
export function openAttentionItems(items: AttentionItem[], acknowledged: Record<string, string>): AttentionItem[] {
  return items.filter((item) => item.required || acknowledged[item.id] !== item.fingerprint);
}

export function attentionItems(input: {
  gaps?: GapLike[];
  warnings?: string[];
  commercial?: Record<string, unknown> | null;
  intake?: Record<string, unknown> | null;
  sections?: SectionBody[];
  extractionConflicts?: { field: string; message: string }[];
  extractionReady?: boolean;
  /** Supplied text, when available, so amounts found in no source are also reported. */
  background?: string[];
}): AttentionItem[] {
  const items: AttentionItem[] = [];
  const seen = new Set<string>();
  const add = ({ content, ...item }: NewItem) => {
    const keys = [item.id, item.detail.toLowerCase()];
    if (keys.some((key) => seen.has(key))) return;
    keys.forEach((key) => seen.add(key));
    items.push({ required: false, keepLabel: "Keep as is", ...item, fingerprint: fingerprintOf(`${item.id}\n${item.detail}\n${clean(content)}`) });
  };

  const commercial = input.commercial ?? {};
  const kind = String(commercial.kind ?? "");
  const priced = kind === "fixed" || kind === "range";
  const hasSchedule = Array.isArray(commercial.payment_schedule) && commercial.payment_schedule.length > 0;
  const hasValidity = typeof commercial.validity_days === "number";
  // Conflicting values are never saved automatically, so a saved value means a person has settled it.
  const conflicts = (input.extractionConflicts ?? []).filter((conflict) => {
    if (conflict.field === "estimated_pricing" || conflict.field === "currency") return !priced;
    if (conflict.field === "payment_schedule") return !hasSchedule;
    if (conflict.field === "validity_days") return !hasValidity;
    return true;
  });
  const sections = input.sections ?? [];
  const current = (field: string) => String(input.intake?.[field] ?? "").trim();
  const price = [kind, commercial.currency, fixedTotalMinor(commercial), commercial.minimum_minor, commercial.maximum_minor].map((value) => String(value ?? "")).join("|");
  const contested = new Set(conflicts.map((conflict) => conflict.field));

  for (const conflict of conflicts) {
    if (conflict.field === "source_instructions") {
      add({ id: `instructions-${fingerprintOf(conflict.message)}`, title: "Check the supplied content", detail: clean(conflict.message), action: "sources", actionLabel: "View documents", target: { step: 4, field: "documents" }, keepLabel: "Looks good", content: "" });
      continue;
    }
    const title = conflict.field === "proposed_timeline" ? "Timelines do not match" : conflict.field === "payment_schedule" ? "Payment schedules do not match" : conflict.field === "validity_days" ? "Validity periods do not match" : conflict.field === "currency" ? "Currencies do not match" : "Prices do not match";
    const timelineConflict = conflict.field === "proposed_timeline";
    add({
      id: `conflict-${conflict.field}`, title, detail: clean(conflict.message), action: timelineConflict ? "timeline" : "pricing",
      actionLabel: timelineConflict ? "Edit timeline" : conflict.field === "payment_schedule" ? "Edit payment schedule" : conflict.field === "validity_days" ? "Edit validity" : conflict.field === "currency" ? "Edit currency" : "Edit pricing",
      target: { step: 3, field: conflict.field === "estimated_pricing" ? "investment" : conflict.field },
      required: conflict.field === "estimated_pricing" || conflict.field === "currency" || conflict.field === "payment_schedule",
      content: timelineConflict ? current("proposed_timeline") : price,
    });
  }
  for (const gap of analyzePricingNotes(current("estimated_pricing"), commercial)) {
    if (gap.kind === "conflict") add({ id: "pricing-mismatch", title: "Pricing notes do not match the saved price", detail: gap.message, action: "pricing", actionLabel: "Edit pricing notes", target: { step: 3, field: "estimated_pricing" }, required: true, content: price });
  }
  const claims = unsupportedFinancialClaims({ sections, intake: input.intake ?? {}, commercial, background: input.background });
  for (const key of new Set(claims.map((claim) => claim.key))) {
    const text = claims.filter((claim) => claim.key === key).map((claim) => `“${claim.text.slice(0, 200)}”`).slice(0, 3).join(" ");
    add({ id: `claim-${key}`, title: "Remove an unsupported price or discount", detail: `${text} is not supported by the saved pricing. Revise the section, or correct the pricing in the intake.`, action: "pricing", actionLabel: "View section", target: { section: key }, required: true, content: text });
  }
  if (!priced && !contested.has("estimated_pricing") && !contested.has("currency")) {
    add({ id: "pricing", title: "Add the missing investment amount", detail: "No saved investment amount is available yet. Add only the missing pricing details.", action: "pricing", actionLabel: "Edit pricing", target: { step: 3, field: "investment" }, content: `${price}|${current("estimated_pricing")}` });
  }
  if (priced && !hasSchedule && !contested.has("payment_schedule")) {
    add({ id: "payment", title: "Add the missing payment schedule", detail: "Add the payment milestones. Amounts are calculated from the saved total.", action: "terms", actionLabel: "Edit payment schedule", target: { step: 3, field: "payment_schedule" }, content: price });
  }
  if (priced && !hasValidity && !contested.has("validity_days")) {
    add({ id: "validity", title: "Add the missing proposal validity", detail: "Set how many days this proposal remains valid.", action: "terms", actionLabel: "Edit validity", target: { step: 3, field: "validity_days" }, content: price });
  }

  // A timeline marked as unconfirmed is already worded that way in the proposal.
  if (!current("proposed_timeline")) {
    add({ id: "timeline", title: "Confirm the delivery timeline", detail: "Enter the expected duration or mark it as still to be confirmed.", action: "timeline", actionLabel: "Edit timeline", target: { step: 3, field: "proposed_timeline" }, required: true, content: "" });
  }

  for (const gap of input.gaps ?? []) {
    const field = String(gap.field ?? "").replace(/^contact_name$/, "client_name");
    const message = clean(String(gap.message ?? ""));
    if (!message || INTERNAL.test(message) || COMMERCIAL_FIELD.test(field) || field === "proposed_timeline" || field === "date_of_call") continue;
    if (gap.kind === "missing" && current(field)) continue;
    if (field === "client_name" && current(field) && current(field).toLowerCase() !== current("company_name").toLowerCase()) continue;
    if (field === "salesperson_name" && current(field) && !message.includes(current(field))) continue;
    if (field.startsWith("section:") && sectionGapResolved(message, input.sections?.find((section) => section.key === field.slice(8))?.body)) continue;
    const step = [1, 2, 3].find((number) => (STEP_FIELD_KEYS[number] as string[]).includes(field));
    const documents = field.includes("file") || field.includes("source");
    if (!step && !documents && gap.kind !== "conflict" && wordingSatisfies(message, sections)) continue;
    const id = `gap-${/^[a-z0-9_:-]{1,100}$/i.test(field) ? field : fingerprintOf(field || message)}`;
    if (step || documents) {
      add({
        id, title: FIELD_TITLES[field] ?? "Check a proposal detail", detail: message, action: documents ? "sources" : "intake",
        actionLabel: documents ? "View documents" : `Edit ${FIELD_TITLES[field]?.replace(/^(?:Check|Complete) the /, "") ?? "intake"}`,
        target: documents ? { step: 4, field: "documents" } : { step: step!, field }, content: documents ? "" : current(field),
        required: Boolean(step && !current(field) && (STEP_REQUIRED_FIELDS[step] as string[]).includes(field)),
      });
      continue;
    }
    const named = field.startsWith("section:") ? sections.find((section) => section.key === field.slice(8)) ?? { key: field.slice(8), body: "" } : closestSection(message, sections);
    add({ id, title: field.startsWith("section:") ? `Review the ${named.key.replaceAll("_", " ")} section` : "Check a proposal detail", detail: message, action: "intake", actionLabel: "View section", target: { section: named.key }, required: gap.kind === "unsupported" && claimsMoney(message, named.body), keepLabel: "Looks good", content: named.body });
  }

  for (const warning of input.warnings ?? []) {
    const message = clean(warning);
    if (!message || INTERNAL.test(message) || /human fact checking/i.test(message)) continue;
    if (COMMERCIAL_TEXT.test(message) && commercialTermsResolved(commercial) && !conflicts.length) continue;
    if (wordingSatisfies(message, sections)) continue;
    const section = closestSection(message, sections);
    add({ id: `warning-${fingerprintOf(message)}`, title: "Review generated wording", detail: message, action: "intake", actionLabel: "View section", target: { section: section.key }, keepLabel: "Looks good", content: section.body });
  }

  return items;
}
