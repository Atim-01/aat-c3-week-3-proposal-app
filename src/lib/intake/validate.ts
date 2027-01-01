import { z } from "zod";
import { type IntakeRecord, normalizeIntake } from "./fields";

export type FieldIssue = { field: string; message: string };

const itemSchema = z.object({
  description: z.string().trim().min(1).max(160),
  quantity: z.number().int().positive().max(100000),
  unit_price_minor: z.string().regex(/^\d{1,14}$/),
}).strict();

export const sharedIntakeSchema = z.object({
  client_name: z.string().trim().max(120).default(""),
  client_email: z.string().trim().max(320).default(""),
  company_name: z.string().trim().min(2).max(160),
  date_of_call: z.string().max(10).default(""),
  salesperson_name: z.string().trim().max(120).default(""),
  client_needs_summary: z.string().trim().max(16000).default(""),
  project_scope: z.string().trim().max(16000).default(""),
  goals_and_objectives: z.string().trim().max(12000).default(""),
  recommended_services: z.string().trim().max(12000).default(""),
  proposed_timeline: z.string().trim().max(4000).default(""),
  estimated_pricing: z.string().trim().max(3000).default(""),
}).strict();

export const sharedCommercialSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tbd"), currency: z.string().regex(/^[A-Z]{3}$/), items: z.array(itemSchema).max(50) }).strict(),
  z.object({ kind: z.literal("fixed"), currency: z.string().regex(/^[A-Z]{3}$/), items: z.array(itemSchema).min(1).max(50), discount_minor: z.string().regex(/^\d{1,14}$/).default("0"), tax_bps: z.number().int().min(0).max(10000).default(0) }).strict(),
  z.object({ kind: z.literal("range"), currency: z.string().regex(/^[A-Z]{3}$/), minimum_minor: z.string().regex(/^\d{1,14}$/), maximum_minor: z.string().regex(/^\d{1,14}$/) }).strict(),
]);

const emailSchema = z.string().email();
const SUPPORTED = new Set(["USD", "NGN", "GBP", "EUR"]);

export function todayUtcDate(): string {
  return new Date().toISOString().slice(0, 10);
}

export function collectIntakeIssues(intakeInput: Record<string, unknown>): FieldIssue[] {
  const intake = normalizeIntake(intakeInput);
  const issues: FieldIssue[] = [];
  if (intake.company_name.trim().length < 2) issues.push({ field: "company_name", message: "Enter a company name of at least two characters." });
  if (intake.client_name.length > 120) issues.push({ field: "client_name", message: "Client contact name is too long." });
  if (intake.client_email && !emailSchema.safeParse(intake.client_email).success) issues.push({ field: "client_email", message: "Enter a valid client email or leave it blank." });
  if (intake.date_of_call) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(intake.date_of_call) || Number.isNaN(Date.parse(`${intake.date_of_call}T00:00:00Z`))) {
      issues.push({ field: "date_of_call", message: "Enter a valid call date." });
    } else if (intake.date_of_call > todayUtcDate()) {
      issues.push({ field: "date_of_call", message: "Call date cannot be in the future." });
    }
  }
  const parsed = sharedIntakeSchema.safeParse(intake);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = String(issue.path[0] ?? "intake");
      if (!issues.some((item) => item.field === field)) issues.push({ field, message: `Check ${field.replaceAll("_", " ")}.` });
    }
  }
  return issues;
}

export function collectCommercialIssues(commercialInput: unknown): FieldIssue[] {
  const parsed = sharedCommercialSchema.safeParse(commercialInput);
  if (!parsed.success) return [{ field: "commercial", message: "Enter verified pricing using a supported currency and exact amounts." }];
  const issues: FieldIssue[] = [];
  if (!SUPPORTED.has(parsed.data.currency)) issues.push({ field: "currency", message: "Choose USD, NGN, GBP or EUR." });
  if (parsed.data.kind === "range" && BigInt(parsed.data.minimum_minor) > BigInt(parsed.data.maximum_minor)) {
    issues.push({ field: "range", message: "Price range maximum must be at least the minimum." });
  }
  if (parsed.data.kind === "fixed") {
    const subtotal = parsed.data.items.reduce((sum, item) => sum + BigInt(item.unit_price_minor) * BigInt(item.quantity), BigInt(0));
    if (BigInt(parsed.data.discount_minor) > subtotal) issues.push({ field: "discount", message: "Discount cannot exceed the line item subtotal." });
  }
  return issues;
}

export function validateDraftPayload(intakeInput: Record<string, unknown>, commercialInput: unknown): { ok: true; intake: IntakeRecord; commercial: z.infer<typeof sharedCommercialSchema> } | { ok: false; issues: FieldIssue[]; error: string } {
  const issues = [...collectIntakeIssues(intakeInput), ...collectCommercialIssues(commercialInput)];
  if (issues.length) return { ok: false, issues, error: issues[0]?.message ?? "Review the proposal title and intake fields." };
  return { ok: true, intake: normalizeIntake(sharedIntakeSchema.parse(normalizeIntake(intakeInput))), commercial: sharedCommercialSchema.parse(commercialInput) };
}

export function missingIntakeFields(intakeInput: Record<string, unknown>): string[] {
  const intake = normalizeIntake(intakeInput);
  return (["company_name", "client_needs_summary", "project_scope", "goals_and_objectives", "recommended_services", "proposed_timeline"] as const).filter((key) => !intake[key].trim());
}

export function optionalMissingIntakeFields(intakeInput: Record<string, unknown>): string[] {
  const intake = normalizeIntake(intakeInput);
  return (["client_name", "client_email", "date_of_call", "estimated_pricing"] as const).filter((key) => !intake[key].trim());
}

export function defaultCommercial(currency = "USD") {
  return { kind: "tbd" as const, currency, items: [] as { description: string; quantity: number; unit_price_minor: string }[] };
}
