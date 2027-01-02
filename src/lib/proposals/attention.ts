import { commercialTermsResolved } from "@/lib/proposals/canonical-sections";

export type AttentionAction = "intake" | "pricing" | "terms" | "timeline" | "sources" | "contact";

export type AttentionItem = {
  id: string;
  title: string;
  detail: string;
  action: AttentionAction;
  actionLabel: string;
};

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

function sectionGapResolved(message: string, body: string | undefined): boolean {
  const claims = message.match(/numeric claim\(s\): (.+)\.$/)?.[1]?.split(", ");
  return Boolean(claims && body !== undefined && !claims.some((claim) => body.includes(claim)));
}

export function attentionItems(input: {
  gaps?: GapLike[];
  warnings?: string[];
  commercial?: Record<string, unknown> | null;
  intake?: Record<string, unknown> | null;
  sections?: { key: string; body: string }[];
  extractionConflicts?: { field: string; message: string }[];
  extractionReady?: boolean;
}): AttentionItem[] {
  const items: AttentionItem[] = [];
  const seen = new Set<string>();
  const add = (item: AttentionItem) => {
    const keys = [item.id, item.detail.toLowerCase()];
    if (keys.some((key) => seen.has(key))) return;
    keys.forEach((key) => seen.add(key));
    items.push(item);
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
  const contested = new Set(conflicts.map((conflict) => conflict.field));

  for (const conflict of conflicts) {
    const title = conflict.field === "proposed_timeline" ? "Timelines do not match" : conflict.field === "payment_schedule" ? "Payment schedules do not match" : conflict.field === "validity_days" ? "Validity periods do not match" : conflict.field === "currency" ? "Currencies do not match" : "Prices do not match";
    add({ id: `conflict-${conflict.field}`, title, detail: clean(conflict.message), action: conflict.field === "proposed_timeline" ? "timeline" : "pricing", actionLabel: "Review details" });
  }
  if (!priced && !contested.has("estimated_pricing") && !contested.has("currency")) {
    add({ id: "pricing", title: "Add the missing investment amount", detail: "No saved investment amount is available yet. Add only the missing pricing details.", action: "pricing", actionLabel: "Open pricing" });
  }
  if (priced && !hasSchedule && !contested.has("payment_schedule")) {
    add({ id: "payment", title: "Add the missing payment schedule", detail: "Add the payment milestones. Amounts are calculated from the saved total.", action: "terms", actionLabel: "Add payment schedule" });
  }
  if (priced && !hasValidity && !contested.has("validity_days")) {
    add({ id: "validity", title: "Add the missing proposal validity", detail: "Set how many days this proposal remains valid.", action: "terms", actionLabel: "Add validity" });
  }

  const timeline = String(input.intake?.proposed_timeline ?? "").trim();
  if (!timeline || /^(tbd|to be confirmed|not confirmed|to be determined)$/i.test(timeline)) {
    add({ id: "timeline", title: "Confirm the delivery timeline", detail: "Enter the expected duration or mark it as still to be confirmed.", action: "timeline", actionLabel: "Open timeline" });
  }

  const current = (field: string) => String(input.intake?.[field] ?? "").trim();
  for (const gap of input.gaps ?? []) {
    const field = String(gap.field ?? "").replace(/^contact_name$/, "client_name");
    const message = clean(String(gap.message ?? ""));
    if (!message || INTERNAL.test(message) || COMMERCIAL_FIELD.test(field) || field === "proposed_timeline" || field === "date_of_call") continue;
    if (gap.kind === "missing" && current(field)) continue;
    if (field === "client_name" && current(field) && current(field).toLowerCase() !== current("company_name").toLowerCase()) continue;
    if (field === "salesperson_name" && current(field) && !message.includes(current(field))) continue;
    if (field.startsWith("section:") && sectionGapResolved(message, input.sections?.find((section) => section.key === field.slice(8))?.body)) continue;
    const action: AttentionAction = field.includes("file") || field.includes("source") ? "sources" : "intake";
    add({
      id: `gap-${field || message}`,
      title: FIELD_TITLES[field] ?? (field.startsWith("section:") ? `Review the ${field.slice(8).replaceAll("_", " ")} section` : "Check a proposal detail"),
      detail: message,
      action,
      actionLabel: action === "sources" ? "View documents" : "Open intake",
    });
  }

  for (const warning of input.warnings ?? []) {
    const message = clean(warning);
    if (!message || INTERNAL.test(message) || /human fact checking/i.test(message)) continue;
    if (COMMERCIAL_TEXT.test(message) && commercialTermsResolved(commercial) && !conflicts.length) continue;
    add({ id: `warning-${message}`, title: "Review generated wording", detail: message, action: "intake", actionLabel: "Open intake" });
  }

  return items;
}
