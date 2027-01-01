export const INTAKE_FIELD_KEYS = [
  "client_name",
  "client_email",
  "company_name",
  "date_of_call",
  "salesperson_name",
  "client_needs_summary",
  "project_scope",
  "goals_and_objectives",
  "recommended_services",
  "proposed_timeline",
  "estimated_pricing",
] as const;

export type IntakeFieldKey = (typeof INTAKE_FIELD_KEYS)[number];
export type IntakeRecord = Record<IntakeFieldKey, string>;

export const INTAKE_FIELD_LABELS: Record<IntakeFieldKey, string> = {
  client_name: "Client contact name",
  client_email: "Client email",
  company_name: "Company name",
  date_of_call: "Date of call",
  salesperson_name: "Salesperson name",
  client_needs_summary: "Summary of client needs",
  project_scope: "Project scope",
  goals_and_objectives: "Goals and objectives",
  recommended_services: "Recommended services or deliverables",
  proposed_timeline: "Proposed Timeline",
  estimated_pricing: "Estimated Pricing",
};

export const INTAKE_FIELD_LIMITS: Record<IntakeFieldKey, number> = {
  client_name: 120,
  client_email: 320,
  company_name: 160,
  date_of_call: 10,
  salesperson_name: 120,
  client_needs_summary: 16000,
  project_scope: 16000,
  goals_and_objectives: 12000,
  recommended_services: 12000,
  proposed_timeline: 4000,
  estimated_pricing: 3000,
};

export const GOOGLE_FORM_HEADERS: Record<IntakeFieldKey, string> = {
  client_name: "Client Name",
  client_email: "Client Email",
  company_name: "Company Name",
  date_of_call: "Date of Call",
  salesperson_name: "Salesperson Name",
  client_needs_summary: "Summary of Client's Needs",
  project_scope: "Project Scope",
  goals_and_objectives: "Goals and Objectives",
  recommended_services: "Recommended Services or Deliverables",
  proposed_timeline: "Proposed Timeline",
  estimated_pricing: "Estimated Pricing",
};

export const GOOGLE_FORM_METADATA_HEADERS = ["Timestamp", "Email Address"] as const;

export const COMMERCIAL_CSV_HEADERS = [
  "pricing_kind",
  "currency",
  "line_item_description",
  "quantity",
  "unit_price",
  "discount",
  "tax_percent",
  "range_min",
  "range_max",
] as const;

export const SUPPORTED_CURRENCIES = ["USD", "NGN", "GBP", "EUR"] as const;

export function emptyIntake(): IntakeRecord {
  return {
    client_name: "",
    client_email: "",
    company_name: "",
    date_of_call: "",
    salesperson_name: "",
    client_needs_summary: "",
    project_scope: "",
    goals_and_objectives: "",
    recommended_services: "",
    proposed_timeline: "",
    estimated_pricing: "",
  };
}

export function normalizeIntake(value: Record<string, unknown> | null | undefined): IntakeRecord {
  const next = emptyIntake();
  for (const key of INTAKE_FIELD_KEYS) next[key] = String(value?.[key] ?? "");
  return next;
}

export function proposalReference(id: string): string {
  return id.replaceAll("-", "").slice(0, 8).toUpperCase();
}

export function statusLabel(status: string): string {
  switch (status) {
    case "draft": return "Draft";
    case "in_review": return "In review";
    case "changes_requested": return "Changes requested";
    case "rejected": return "Rejected";
    case "approved": return "Approved";
    case "released": return "Released";
    case "archived": return "Archived";
    default: return status.replaceAll("_", " ");
  }
}
