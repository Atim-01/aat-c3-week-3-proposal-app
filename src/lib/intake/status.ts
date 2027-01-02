import type { IntakeRecord } from "./fields";

export type ConfirmationStatus = "Not provided" | "To be confirmed" | "Confirmed";

const UNCONFIRMED = /^(tbd|to be confirmed|not confirmed|to be determined)$/i;

export function timelineStatus(value: string | undefined): ConfirmationStatus {
  const text = (value ?? "").trim();
  if (!text) return "Not provided";
  if (UNCONFIRMED.test(text)) return "To be confirmed";
  return "Confirmed";
}

export function commercialStatus(commercial: Record<string, unknown> | null | undefined): ConfirmationStatus {
  const kind = String(commercial?.kind ?? "").trim();
  if (!kind) return "Not provided";
  if (kind === "tbd") return "To be confirmed";
  if (kind === "fixed" || kind === "range") return "Confirmed";
  return "To be confirmed";
}

export function termsStatus(documentSections: { key: string; body: string }[] | undefined, commercial?: Record<string, unknown> | null): ConfirmationStatus {
  if (commercial && (commercial.kind === "fixed" || commercial.kind === "range")) {
    const schedule = Array.isArray(commercial.payment_schedule) ? commercial.payment_schedule : [];
    if (schedule.length && typeof commercial.validity_days === "number") return "Confirmed";
    return "To be confirmed";
  }
  const body = documentSections?.find((section) => section.key === "terms")?.body?.trim() ?? "";
  if (!body) return "Not provided";
  if (/subject to human review|to be confirmed|not configured|no managed/i.test(body)) return "To be confirmed";
  return "Confirmed";
}

export function requiredIntakeKeys(): Array<keyof IntakeRecord> {
  return ["company_name", "client_needs_summary", "project_scope", "goals_and_objectives", "recommended_services", "proposed_timeline"];
}

export function optionalIntakeKeys(): Array<keyof IntakeRecord> {
  return ["client_name", "client_email", "date_of_call", "estimated_pricing"];
}
