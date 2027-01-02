import { createHash } from "node:crypto";
import { GenerationContextSchema, GapSchema, NARRATIVE_KEYS, ProposalDocumentSchema, ProviderOutputSchema, SECTION_KEYS, type GenerationContext, type GenerationGap, type NarrativeSectionKey, type ProposalDocument, type SectionKey } from "./schema";
import { analyzePricingNotes } from "@/lib/proposals/commercial-presentation";
import { canonicalSectionBodies } from "@/lib/proposals/canonical-sections";
import { extractCommercialFacts, parseAmounts } from "@/lib/proposals/commercial-extract";
import { unsupportedFinancialClaims } from "@/lib/proposals/financial-claims";
import { containsInstructions, visibleText } from "./untrusted-text";

export type OperationKind = "generate_full" | "regenerate_section";

export class CandidateValidationError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = "CandidateValidationError";
  }
}

export function decodeProviderJson(raw: unknown): unknown {
  if (typeof raw !== "string") return raw;
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const text = (fenced?.[1] ?? trimmed).trim();
  try { return JSON.parse(text) as unknown; }
  catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try { return JSON.parse(text.slice(start, end + 1)) as unknown; }
      catch { /* The provider text did not contain a usable JSON object. */ }
    }
    throw new CandidateValidationError("The provider returned malformed proposal JSON. The saved draft was not changed.", "provider_malformed_json");
  }
}

export function fingerprintRequest(input: { kind: OperationKind; sectionKey?: NarrativeSectionKey; editorialInstruction: string; versionId: string; ownerEpoch: number; expectedRevision: number }) {
  const stable = JSON.stringify({ kind: input.kind, sectionKey: input.sectionKey ?? null, editorialInstruction: input.editorialInstruction.trim(), versionId: input.versionId, ownerEpoch: input.ownerEpoch, expectedRevision: input.expectedRevision });
  return createHash("sha256").update(stable).digest("hex");
}

export function validateContext(input: unknown): GenerationContext {
  const parsed = GenerationContextSchema.safeParse(input);
  if (!parsed.success) throw new Error("Authorized generation context is invalid.");
  const flat = JSON.stringify(parsed.data.intake) + JSON.stringify(parsed.data.commercial) + parsed.data.evidence.map((item) => item.text).join(" ");
  if (!flat.replace(/[\s{}\[\]",:]/g, "").length) throw new Error("Add meaningful intake or supporting evidence before generation.");
  if (JSON.stringify(parsed.data).length > 50_000) throw new Error("Generation context exceeds the configured limit.");
  return {
    ...parsed.data,
    intake: Object.fromEntries(Object.entries(parsed.data.intake).map(([key, value]) => [key, typeof value === "string" ? visibleText(value) : value])),
    evidence: parsed.data.evidence.map((item) => ({ ...item, name: visibleText(item.name), text: visibleText(item.text) })),
  };
}

/** Supplied text that may support a fact. Content that tries to direct the AI cannot support an amount. */
function backgroundText(context: GenerationContext): string[] {
  return [...Object.values(context.intake).map(String), ...context.evidence.map((item) => item.text)].filter((text) => !containsInstructions(text));
}

export function allowedSourceRefs(context: GenerationContext) {
  return new Set([
    ...Object.keys(context.intake).map((key) => `intake:${key}`),
    ...Object.keys(context.commercial).map((key) => `commercial:${key}`),
    "client:company_name", "client:contact_name", "client:industry", "organization:name",
    "organization:currency_default", "template:proposal-v1",
    ...context.evidence.map((entry) => entry.source_id),
  ]);
}

export function buildMissingInformationGaps(context: GenerationContext): GenerationGap[] {
  const intake = context.intake as Record<string, unknown>;
  const gaps: GenerationGap[] = [];
  const required: [string, string][] = [
    ["client_needs_summary", "Client needs summary"], ["project_scope", "Project scope"],
    ["goals_and_objectives", "Goals and objectives"], ["recommended_services", "Recommended services or deliverables"],
  ];
  for (const [field, label] of required) {
    if (!String(intake[field] ?? "").trim()) gaps.push({ field, kind: "missing", severity: "needs_confirmation", message: `Confirm ${label.toLowerCase()} before relying on the proposal language.`, sourceRefs: [`intake:${field}`] });
  }
  if (!String(intake.proposed_timeline ?? "").trim()) gaps.push({ field: "proposed_timeline", kind: "missing", severity: "needs_confirmation", message: "Add the expected delivery timeline.", sourceRefs: ["intake:proposed_timeline"] });
  const commercial = context.commercial as Record<string, unknown>;
  if (!commercial || commercial.kind === "tbd" || !commercial.kind) gaps.push({ field: "commercial", kind: "missing", severity: "needs_confirmation", message: "Add the missing investment amount.", sourceRefs: ["commercial:kind"] });
  if ((commercial?.kind === "fixed" || commercial?.kind === "range") && (!Array.isArray(commercial?.payment_schedule) || !(commercial.payment_schedule as unknown[]).length)) gaps.push({ field: "payment_schedule", kind: "missing", severity: "needs_confirmation", message: "Add the missing payment schedule.", sourceRefs: ["commercial:kind"] });
  if ((commercial?.kind === "fixed" || commercial?.kind === "range") && typeof commercial?.validity_days !== "number") gaps.push({ field: "validity_days", kind: "missing", severity: "needs_confirmation", message: "Add how long this proposal remains valid.", sourceRefs: ["commercial:kind"] });

  return [...gaps, ...analyzePricingNotes(String(intake.estimated_pricing ?? ""), context.commercial)];
}

function canonicalSection(key: "timeline" | "investment" | "terms", context: GenerationContext) {
  const body = canonicalSectionBodies({ intake: context.intake, commercial: context.commercial, evidence: context.evidence })[key];
  if (key === "timeline") return { key, body, sourceRefs: ["intake:proposed_timeline"] };
  if (key === "investment") return { key, body, sourceRefs: [...Object.keys(context.commercial).map((field) => `commercial:${field}`), "intake:estimated_pricing"] };
  return { key, body, sourceRefs: ["commercial:kind"] };
}

function unsupportedNumericClaims(sections: { key: string; body: string }[], context: GenerationContext): GenerationGap[] {
  const trusted = JSON.stringify({ client: context.client, intake: context.intake, commercial: context.commercial, evidence: context.evidence });
  const gaps: GenerationGap[] = [];
  for (const section of sections) {
    const numbers = section.body.match(/\b\d+(?:[,.]\d+)*(?:%|\s?(?:USD|EUR|GBP|NGN))?\b/g) ?? [];
    const unsupported = [...new Set(numbers)].filter((number) => !trusted.includes(number.trim()));
    if (unsupported.length) gaps.push({ field: `section:${section.key}`, kind: "unsupported", severity: "needs_confirmation", message: `Review unsupported numeric claim(s): ${unsupported.slice(0, 5).join(", ")}.`, sourceRefs: [] });
  }
  return gaps;
}

/** A wording change may repeat supplied amounts, but it may not introduce one or present the client's budget as new text. */
function introducedAmounts(sections: { key: string; body: string }[], context: GenerationContext): string[] {
  const keyOf = (item: { currency: string | null; minor: bigint }) => `${item.currency} ${item.minor}`;
  const read = (text: string) => parseAmounts(text).map(keyOf);
  const allowed = new Set(backgroundText(context).flatMap(read));
  const { budget_minor: budget } = extractCommercialFacts({ estimatedPricing: String(context.intake.estimated_pricing ?? ""), evidence: context.evidence });
  if (budget) for (const item of [...allowed]) if (item.endsWith(` ${budget}`)) allowed.delete(item);
  const canonical = canonicalSectionBodies({ intake: context.intake, commercial: context.commercial, evidence: context.evidence });
  for (const item of [canonical.investment, canonical.terms, ...context.document.sections.map((section) => section.body)].flatMap(read)) allowed.add(item);
  return sections.flatMap((section) => read(section.body)).filter((item) => !allowed.has(item));
}

export function validateAndBuildCandidate(raw: unknown, contextValue: unknown, mode: { kind: OperationKind; sectionKey?: NarrativeSectionKey }) {
  const context = validateContext(contextValue);
  const decoded = decodeProviderJson(raw);
  const parsed = ProviderOutputSchema.safeParse(decoded);
  if (!parsed.success) throw new CandidateValidationError("The provider output did not match the proposal schema. The saved draft was not changed.", "provider_schema_invalid");
  const sections = parsed.data.sections;
  const keys = sections.map((section) => section.key);
  if (new Set(keys).size !== keys.length) throw new CandidateValidationError("The provider returned duplicate sections. The saved draft was not changed.", "provider_duplicate_sections");
  const expected = mode.kind === "generate_full" ? [...NARRATIVE_KEYS] : mode.sectionKey ? [mode.sectionKey] : [];
  if (keys.length !== expected.length || expected.some((key) => !keys.includes(key))) throw new CandidateValidationError("The provider returned missing or unexpected sections. The saved draft was not changed.", "provider_section_mismatch");
  const sources = allowedSourceRefs(context);
  for (const section of sections) {
    const invalid = section.sourceRefs.find((source) => !sources.has(source));
    if (invalid) throw new CandidateValidationError("The provider cited a source outside the authorized proposal context.", "provider_unauthorized_source");
  }
  for (const gap of parsed.data.gaps) {
    if (gap.sourceRefs.some((source) => !sources.has(source))) throw new CandidateValidationError("The provider cited a gap source outside the authorized proposal context.", "provider_unauthorized_source");
  }

  const claims = (items: { key: string; body: string }[]) => unsupportedFinancialClaims({ sections: items, intake: context.intake, commercial: context.commercial, background: backgroundText(context) });
  const existingClaims = new Set(claims(context.document.sections).map((claim) => claim.text));
  if (mode.kind === "regenerate_section" && (introducedAmounts(sections, context).length || claims(sections).some((claim) => !existingClaims.has(claim.text)))) throw new CandidateValidationError("The suggested wording changed a confirmed amount. The saved draft was not changed.", "provider_financial_change");

  const deterministic = mode.kind === "generate_full" ? [canonicalSection("timeline", context), canonicalSection("investment", context), canonicalSection("terms", context)] : [];
  const allSections = [...sections, ...deterministic].sort((a, b) => SECTION_KEYS.indexOf(a.key as SectionKey) - SECTION_KEYS.indexOf(b.key as SectionKey));
  const document: ProposalDocument = { schemaVersion: "proposal-v1", sections: allSections };
  if (mode.kind === "generate_full") {
    if (document.sections.length !== 10 || new Set(document.sections.map((section) => section.key)).size !== 10) throw new CandidateValidationError("The complete proposal did not contain each required section exactly once.", "provider_section_mismatch");
  }
  const documentParsed = ProposalDocumentSchema.safeParse(document);
  if (!documentParsed.success) throw new CandidateValidationError("Candidate document validation failed; saved draft was not changed.", "provider_schema_invalid");
  const gaps = [...buildMissingInformationGaps(context), ...parsed.data.gaps, ...unsupportedNumericClaims(sections, context)];
  const uniqueGaps = [...new Map(gaps.map((gap) => [JSON.stringify(gap), gap])).values()].map((gap) => GapSchema.parse(gap));
  const warnings = [...parsed.data.warnings, "AI-written narrative requires human fact checking against the cited sources before external use."];
  if (parsed.data.warnings.some((warning) => warning.length > 500)) throw new CandidateValidationError("Provider warning exceeded the configured limit.", "provider_schema_invalid");
  return { document: documentParsed.data, gaps: uniqueGaps, warnings };
}
