export type OperationsTone = "good" | "warn" | "bad" | "info" | "idle";

export type StatusIndicator = {
  key: string;
  label: string;
  status: string;
  detail: string;
  tone: OperationsTone;
};

export type AttentionItem = {
  id: string;
  title: string;
  detail: string;
  actionLabel: string;
  href: string;
  tone: OperationsTone;
};

export type ActivityItem = {
  id: string;
  title: string;
  subtitle: string;
  status: string;
  statusLabel: string;
  tone: OperationsTone;
  when: string;
  href: string;
};

type Entry = Record<string, unknown>;

export function record(value: unknown): Entry {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Entry : {};
}

export function entries(value: unknown): Entry[] {
  return Array.isArray(value) ? value.map(record) : [];
}

const ZERO = BigInt(0);
const FIVE_THOUSAND = BigInt(5000);
const TEN_THOUSAND = BigInt(10000);
const HUNDRED = BigInt(100);

export function microsBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value < ZERO ? ZERO : value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.max(0, Math.trunc(value)));
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
    const parsed = BigInt(value.trim());
    return parsed < ZERO ? ZERO : parsed;
  }
  return ZERO;
}

export function formatUsdFromMicros(value: unknown): string {
  const cents = (microsBigInt(value) + FIVE_THOUSAND) / TEN_THOUSAND;
  const dollars = cents / HUNDRED;
  const fraction = cents % HUNDRED;
  return `$${dollars.toString()}.${fraction.toString().padStart(2, "0")}`;
}

export function remainingMicros(cap: unknown, committed: unknown, reserved: unknown): bigint {
  const left = microsBigInt(cap) - microsBigInt(committed) - microsBigInt(reserved);
  return left > ZERO ? left : ZERO;
}

export function usagePercent(cap: unknown, committed: unknown, reserved: unknown): number {
  const limit = microsBigInt(cap);
  if (limit === ZERO) return 0;
  const used = microsBigInt(committed) + microsBigInt(reserved);
  const hundredths = Number((used * TEN_THOUSAND) / limit) / 100;
  return Math.min(100, Math.max(0, hundredths));
}

export function countValue(states: Entry, key: string): number {
  const value = states[key];
  return typeof value === "number" && Number.isFinite(value) ? value : Number(value) || 0;
}

export function sumCounts(states: Entry, keys: string[]): number {
  return keys.reduce((total, key) => total + countValue(states, key), 0);
}

export function formatWhen(value: unknown): string {
  if (typeof value !== "string" || !value) return "Time unavailable";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Time unavailable" : date.toLocaleString();
}

export function statusLabel(status: string): string {
  switch (status) {
    case "queued": return "Waiting";
    case "running": return "In progress";
    case "sending": return "Sending";
    case "succeeded": return "Completed";
    case "accepted": return "Accepted";
    case "ready": return "Ready";
    case "failed": return "Failed";
    case "unknown": return "Unconfirmed";
    case "stale": return "Out of date";
    case "discarded": return "Discarded";
    case "delivered": return "Delivered";
    case "external_recorded": return "Recorded";
    case "reserved": return "Processing";
    case "removing": return "Removing";
    default: return status.replaceAll("_", " ");
  }
}

export function statusTone(status: string): OperationsTone {
  if (["failed"].includes(status)) return "bad";
  if (["unknown", "stale", "queued", "running", "sending", "reserved"].includes(status)) return "warn";
  if (["succeeded", "accepted", "ready", "delivered", "external_recorded"].includes(status)) return "good";
  return "idle";
}

export function generationKindLabel(kind: string, sectionKey?: string | null): string {
  if (kind === "generate_full") return "Full proposal";
  if (kind === "regenerate_section") return sectionKey ? `Section rewrite · ${sectionKey.replaceAll("_", " ")}` : "Section rewrite";
  if (kind === "export_pdf") return "PDF export";
  return "Generation";
}

export function deliveryChannelLabel(channel: string): string {
  if (channel === "email") return "Email";
  if (channel === "external_recorded") return "Recorded delivery";
  return channel.replaceAll("_", " ");
}

export function providerLabel(mode: unknown): string {
  if (mode === "anthropic") return "Claude";
  if (mode === "mock") return "Practice mode";
  if (mode === "system") return "Internal";
  return "Unavailable";
}

export function availabilityLabel(projectEnabled: boolean, orgEnabled: boolean, providerMode: unknown): { value: string; detail: string; tone: OperationsTone } {
  if (!projectEnabled || !orgEnabled) {
    return { value: "Paused", detail: "AI generation is turned off for this workspace.", tone: "warn" };
  }
  if (providerMode === "unavailable" || !providerMode) {
    return { value: "Unavailable", detail: "The AI service is not ready for this workspace.", tone: "bad" };
  }
  if (providerMode === "mock") {
    return { value: "Available", detail: "Practice mode is on. Sample proposals are used for generation.", tone: "info" };
  }
  return { value: "Available", detail: `${providerLabel(providerMode)} is ready for proposal generation.`, tone: "good" };
}

function indicatorFromCounts(label: string, key: string, failed: number, pending: number, completed: number, idleDetail: string): StatusIndicator {
  if (failed > 0) return { key, label, status: "Needs attention", detail: `${failed} failed or unconfirmed`, tone: "bad" };
  if (pending > 0) return { key, label, status: "In progress", detail: `${pending} waiting or running`, tone: "warn" };
  if (completed > 0) return { key, label, status: "Healthy", detail: `${completed} completed successfully`, tone: "good" };
  return { key, label, status: "Idle", detail: idleDetail, tone: "idle" };
}

export function buildStatusIndicators(input: {
  aiEnabled: boolean;
  generationStates: Entry;
  fileStates: Record<string, number>;
  pdfStates: Record<string, number>;
  deliveryStates: Entry;
  emailEnabled: boolean;
}): StatusIndicator[] {
  const generationFailed = sumCounts(input.generationStates, ["failed", "unknown"]);
  const generationPending = sumCounts(input.generationStates, ["queued", "running"]);
  const generationCompleted = sumCounts(input.generationStates, ["succeeded", "accepted"]);
  const fileFailed = input.fileStates.failed ?? 0;
  const filePending = (input.fileStates.reserved ?? 0) + (input.fileStates.removing ?? 0);
  const fileReady = input.fileStates.ready ?? 0;
  const pdfFailed = (input.pdfStates.failed ?? 0) + (input.pdfStates.unknown ?? 0);
  const pdfPending = (input.pdfStates.queued ?? 0) + (input.pdfStates.running ?? 0);
  const pdfReady = (input.pdfStates.succeeded ?? 0) + (input.pdfStates.accepted ?? 0) + (input.pdfStates.ready ?? 0);
  const deliveryFailed = sumCounts(input.deliveryStates, ["failed", "unknown"]);
  const deliveryPending = sumCounts(input.deliveryStates, ["queued", "sending"]);
  const deliveryCompleted = sumCounts(input.deliveryStates, ["accepted", "delivered", "external_recorded"]);

  const ai = !input.aiEnabled
    ? { key: "ai", label: "AI generation", status: "Paused", detail: "Generation is turned off for this workspace.", tone: "warn" as const }
    : indicatorFromCounts("AI generation", "ai", generationFailed, generationPending, generationCompleted, "No proposal generation has run yet.");
  const documents = indicatorFromCounts("Document processing", "documents", fileFailed, filePending, fileReady, "No supporting documents have been uploaded.");
  const pdf = indicatorFromCounts("PDF generation", "pdf", pdfFailed, pdfPending, pdfReady, "No approved PDF exports have been requested.");
  const email = !input.emailEnabled && deliveryFailed === 0 && deliveryPending === 0 && deliveryCompleted === 0
    ? { key: "email", label: "Email delivery", status: "Turned off", detail: "Email sending is not enabled. Approved PDFs can still be exported.", tone: "idle" as const }
    : indicatorFromCounts("Email delivery", "email", deliveryFailed, deliveryPending, deliveryCompleted, input.emailEnabled ? "No delivery activity recorded yet." : "Email sending is not enabled. Recorded deliveries still appear in history.");

  return [ai, documents, pdf, email];
}

export function recoveryAction(kind: "generation" | "document" | "pdf" | "delivery" | "settings", status: string): string {
  if (kind === "settings") return "Review workspace settings";
  if (status === "unknown") return "Open proposal to confirm the result";
  if (status === "queued" || status === "running" || status === "sending" || status === "reserved") return "Open proposal to check progress";
  if (kind === "generation") return "Open proposal to review generation";
  if (kind === "document") return "Open proposal to retry document processing";
  if (kind === "pdf") return "Open proposal to retry PDF export";
  return "Open proposal recovery";
}

export function numericCount(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.trunc(value));
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return Math.max(0, Number(value.trim()));
  return 0;
}

export function countNoun(value: unknown, singular: string, plural = `${singular}s`): string {
  const count = numericCount(value);
  return `${count} ${count === 1 ? singular : plural}`;
}

export function jobLimitLabel(value: unknown): string {
  if (value === null || value === undefined || value === "") return "Not set";
  if (typeof value === "number" || (typeof value === "string" && /^-?\d+$/.test(value.trim()))) {
    return countNoun(value, "job");
  }
  return String(value);
}

export function usageStateLabel(state: string): string {
  switch (state) {
    case "reserved": return "Reserved";
    case "in_flight": return "In progress";
    case "settled": return "Charged";
    case "released": return "Returned";
    case "unknown": return "Unconfirmed";
    case "synthetic": return "Sample only";
    default: return state.replaceAll("_", " ");
  }
}

export function usageStateTone(state: string): OperationsTone {
  if (state === "unknown") return "warn";
  if (state === "reserved" || state === "in_flight") return "warn";
  if (state === "settled" || state === "synthetic") return "good";
  if (state === "released") return "idle";
  return "idle";
}

export function deliveryEventLabel(kind: string): string {
  switch (kind) {
    case "intent_created": return "Delivery started";
    case "external_recorded": return "Delivery recorded";
    case "provider_started": return "Email sending started";
    case "provider_accepted": return "Email accepted for sending";
    case "provider_delivered": return "Email delivered";
    case "provider_bounced": return "Email bounced";
    case "provider_failed": return "Email failed";
    case "outcome_unknown": return "Outcome unconfirmed";
    case "resolved_no_effect": return "Confirmed not sent";
    case "resolved_accepted": return "Confirmed sent";
    case "retry_requested": return "Retry requested";
    case "cancelled": return "Cancelled";
    case "stale": return "Out of date";
    default: return kind.replaceAll("_", " ");
  }
}

const AUDIT_ACTION_LABELS: Record<string, string> = {
  "proposal.submitted": "Proposal submitted",
  "proposal.review_decided": "Review decision recorded",
  "proposal.review_reassigned": "Reviewer reassigned",
  "proposal.revision_started": "Revision started",
  "proposal.section_saved": "Proposal section saved",
  "proposal.pdf_export_requested": "PDF export requested",
  "proposal.pdf_export_ready": "PDF export ready",
  "proposal.pdf_export_failed": "PDF export failed",
  "proposal.pdf_export_unknown": "PDF export unconfirmed",
  "proposal.pdf_export_stale": "PDF export out of date",
  "proposal.pdf_export_retry_requested": "PDF export retry requested",
  "proposal.pdf_download_served": "Approved PDF downloaded",
  "proposal.delivery_preferences_updated": "Delivery preferences updated",
  "proposal.email_delivery_queued": "Email delivery queued",
  "proposal.email_provider_started": "Email sending started",
  "proposal.email_provider_accepted": "Email accepted for sending",
  "proposal.email_delivery_failed": "Email delivery failed",
  "proposal.email_delivery_outcome_unknown": "Email outcome unconfirmed",
  "proposal.email_delivery_stale": "Email delivery out of date",
  "proposal.email_unknown_resolved_accepted": "Unconfirmed email confirmed as sent",
  "proposal.email_unknown_resolved_no_effect": "Unconfirmed email confirmed as not sent",
  "proposal.email_safe_retry_requested": "Safe email retry requested",
  "proposal.external_delivery_recorded": "External delivery recorded",
};

export function auditActionLabel(action: string): string {
  if (AUDIT_ACTION_LABELS[action]) return AUDIT_ACTION_LABELS[action];
  const cleaned = action.replace(/^proposal\./, "").replaceAll(".", " ").replaceAll("_", " ").trim();
  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : "Workspace activity";
}
