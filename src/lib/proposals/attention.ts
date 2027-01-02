export type AttentionAction = "intake" | "pricing" | "terms" | "timeline" | "sources" | "contact";

export type AttentionItem = {
  id: string;
  title: string;
  detail: string;
  action: AttentionAction;
  actionLabel: string;
};

type GapLike = { field?: string; message?: string; severity?: string };

const INTERNAL = /\b(canonical|snapshot|commercial:|intake:|revision|candidate|fingerprint|minor units?|rpc)\b/i;

function clean(message: string): string {
  return message.replace(/\s+/g, " ").trim();
}

export function attentionItems(input: {
  gaps?: GapLike[];
  warnings?: string[];
  commercial?: Record<string, unknown> | null;
  intake?: Record<string, unknown> | null;
  extractionConflicts?: { field: string; message: string }[];
  extractionReady?: boolean;
}): AttentionItem[] {
  const items: AttentionItem[] = [];
  const seen = new Set<string>();
  const add = (item: AttentionItem) => {
    const key = `${item.action}:${item.title}`;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };

  const commercial = input.commercial ?? {};
  const kind = String(commercial.kind ?? "");
  const conflicts = input.extractionConflicts ?? [];
  if ((kind === "tbd" || !kind) && !conflicts.length) {
    add({
      id: "pricing",
      title: "Add the missing investment amount",
      detail: "No saved investment amount is available yet. Add only the missing pricing details.",
      action: "pricing",
      actionLabel: "Open pricing",
    });
  }
  if ((kind === "fixed" || kind === "range") && (!Array.isArray(commercial.payment_schedule) || commercial.payment_schedule.length === 0)) {
    add({ id: "payment", title: "Add the missing payment schedule", detail: "Add the payment milestones. Amounts are calculated from the saved total.", action: "terms", actionLabel: "Add payment schedule" });
  }
  if ((kind === "fixed" || kind === "range") && typeof commercial.validity_days !== "number") {
    add({ id: "validity", title: "Add the missing proposal validity", detail: "Set how many days this proposal remains valid.", action: "terms", actionLabel: "Add validity" });
  }

  const timeline = String(input.intake?.proposed_timeline ?? "").trim();
  if (!timeline || /^(tbd|to be confirmed|not confirmed|to be determined)$/i.test(timeline)) {
    add({ id: "timeline", title: "Confirm the delivery timeline", detail: "Enter the expected duration or mark it as still to be confirmed.", action: "timeline", actionLabel: "Open timeline" });
  }

  for (const conflict of input.extractionConflicts ?? []) {
    add({ id: `conflict-${conflict.field}`, title: "Resolve a pricing or terms conflict", detail: clean(conflict.message), action: conflict.field === "proposed_timeline" ? "timeline" : "pricing", actionLabel: "Review details" });
  }

  for (const gap of input.gaps ?? []) {
    const field = String(gap.field ?? "");
    const message = clean(String(gap.message ?? ""));
    if (!message || INTERNAL.test(message)) continue;
    if (["commercial", "estimated_pricing", "payment_schedule", "validity_days", "tax_treatment", "approved_terms"].includes(field) || field.startsWith("commercial")) continue;
    if (field === "proposed_timeline") continue;
    if (field === "date_of_call") continue;
    const action: AttentionAction = field.startsWith("section:") ? "intake" : field.includes("file") || field.includes("source") ? "sources" : "intake";
    add({
      id: `gap-${field || message}`,
      title: field.startsWith("section:") ? "Review a proposal section" : "Complete missing proposal details",
      detail: message,
      action,
      actionLabel: action === "sources" ? "View documents" : "Open intake",
    });
  }

  for (const warning of input.warnings ?? []) {
    const message = clean(warning);
    if (!message || INTERNAL.test(message) || /human fact checking/i.test(message)) continue;
    add({ id: `warning-${message}`, title: "Review generated wording", detail: message, action: "intake", actionLabel: "Open intake" });
  }

  return items;
}
