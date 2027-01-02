import { INTAKE_FIELD_LABELS, type IntakeFieldKey, type IntakeRecord, normalizeIntake } from "./fields";
import { collectCommercialIssues, collectIntakeIssues, type FieldIssue } from "./validate";

export const INTAKE_STEP_COUNT = 5;

export const INTAKE_STEP_LABELS = [
  "1. Client & discovery",
  "2. Scope & objectives",
  "3. Timeline & pricing",
  "4. Supporting material",
  "5. Generate proposal",
] as const;

export const STEP_FIELD_KEYS: Record<number, IntakeFieldKey[]> = {
  1: ["company_name", "client_name", "client_email", "date_of_call", "salesperson_name", "client_needs_summary"],
  2: ["project_scope", "goals_and_objectives", "recommended_services"],
  3: ["proposed_timeline", "estimated_pricing"],
  4: [],
  5: ["company_name", "client_needs_summary", "project_scope", "goals_and_objectives", "recommended_services", "proposed_timeline", "estimated_pricing"],
};

export const STEP_REQUIRED_FIELDS: Record<number, IntakeFieldKey[]> = {
  1: ["company_name", "client_needs_summary"],
  2: ["project_scope", "goals_and_objectives", "recommended_services"],
  3: ["proposed_timeline", "estimated_pricing"],
  4: [],
  5: ["company_name", "client_needs_summary", "project_scope", "goals_and_objectives", "recommended_services", "proposed_timeline", "estimated_pricing"],
};

export type IntakeStepIssue = FieldIssue;

const REQUIRED_MESSAGES: Partial<Record<IntakeFieldKey, string>> = {
  company_name: "Enter a company name of at least two characters.",
  client_needs_summary: "Enter a summary of the client needs.",
  project_scope: "Enter the project scope.",
  goals_and_objectives: "Enter the goals and objectives.",
  recommended_services: "Enter the recommended services or deliverables.",
  proposed_timeline: "Enter the proposed timeline.",
  estimated_pricing: "Enter the estimated pricing.",
};

function uniqueIssues(issues: IntakeStepIssue[]): IntakeStepIssue[] {
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = `${issue.field}:${issue.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function requiredFieldIssues(step: number, intake: IntakeRecord): IntakeStepIssue[] {
  const issues: IntakeStepIssue[] = [];
  for (const field of STEP_REQUIRED_FIELDS[step] ?? []) {
    const value = intake[field].trim();
    if (field === "company_name") {
      if (value.length < 2) issues.push({ field, message: REQUIRED_MESSAGES.company_name ?? "Enter a company name." });
      continue;
    }
    if (!value) issues.push({ field, message: REQUIRED_MESSAGES[field] ?? `Enter ${INTAKE_FIELD_LABELS[field].toLowerCase()}.` });
  }
  return issues;
}

// Supporting documents are optional: their state never affects step validation.
export function validateIntakeStep(
  step: number,
  intakeInput: Record<string, unknown>,
  commercialInput: unknown,
): IntakeStepIssue[] {
  const intake = normalizeIntake(intakeInput);
  const stepFields = new Set(STEP_FIELD_KEYS[step] ?? []);
  const issues: IntakeStepIssue[] = [];
  if (step === 5) {
    for (const prior of [1, 2, 3, 4]) issues.push(...validateIntakeStep(prior, intake, commercialInput));
    return uniqueIssues(issues);
  }
  issues.push(...requiredFieldIssues(step, intake));
  issues.push(...collectIntakeIssues(intake).filter((issue) => stepFields.has(issue.field as IntakeFieldKey) || (step === 1 && issue.field === "intake")));
  if (step === 3) issues.push(...collectCommercialIssues(commercialInput));
  return uniqueIssues(issues);
}

export function intakeStepIsValid(
  step: number,
  intakeInput: Record<string, unknown>,
  commercialInput: unknown,
): boolean {
  return validateIntakeStep(step, intakeInput, commercialInput).length === 0;
}

function fieldValuesMatch(keys: IntakeFieldKey[], left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  const a = normalizeIntake(left);
  const b = normalizeIntake(right);
  return keys.every((key) => a[key] === b[key]);
}

function commercialCurrency(value: unknown): string {
  return value && typeof value === "object" && "currency" in value ? String((value as { currency?: unknown }).currency ?? "") : "";
}

export function intakeStepIsSavedAndValid(input: {
  step: number;
  intake: Record<string, unknown>;
  commercial: unknown;
  savedIntake: Record<string, unknown>;
  savedCommercial: unknown;
  supportingStepAcknowledged: boolean;
}): boolean {
  const { step, intake, commercial, savedIntake, savedCommercial, supportingStepAcknowledged } = input;
  if (step < 1 || step > 4) return false;
  if (step > 1 && ![1, 2, 3].slice(0, step - 1).every((prior) => intakeStepIsSavedAndValid({ ...input, step: prior }))) return false;
  if (!intakeStepIsValid(step, savedIntake, savedCommercial)) return false;
  if (!intakeStepIsValid(step, intake, commercial)) return false;
  if (step < 4 && !fieldValuesMatch(STEP_FIELD_KEYS[step] ?? [], intake, savedIntake)) return false;
  if (step === 3 && commercialCurrency(commercial) !== commercialCurrency(savedCommercial)) return false;
  if (step === 4) return supportingStepAcknowledged;
  return true;
}

export function completedIntakeSteps(input: {
  intake: Record<string, unknown>;
  commercial: unknown;
  savedIntake: Record<string, unknown>;
  savedCommercial: unknown;
  supportingStepAcknowledged: boolean;
}): boolean[] {
  return [1, 2, 3, 4].map((step) => intakeStepIsSavedAndValid({ ...input, step }));
}

export function canOpenIntakeStep(target: number, current: number, completed: boolean[]): boolean {
  if (!Number.isInteger(target) || target < 1 || target > INTAKE_STEP_COUNT) return false;
  if (target === current || target < current) return true;
  for (let step = 1; step < target; step += 1) {
    if (!completed[step - 1]) return false;
  }
  return true;
}

export function firstInvalidIntakeStep(
  intakeInput: Record<string, unknown>,
  commercialInput: unknown,
): number | null {
  for (const step of [1, 2, 3, 4]) {
    if (!intakeStepIsValid(step, intakeInput, commercialInput)) return step;
  }
  return null;
}
