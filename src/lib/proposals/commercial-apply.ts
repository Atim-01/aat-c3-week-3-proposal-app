import { visibleText } from "@/lib/ai/untrusted-text";
import { canonicalCommercial } from "@/lib/proposals/commercial";
import { commercialFromExtraction, extractCommercialFacts, uncontestedTerms, type CommercialExtraction } from "@/lib/proposals/commercial-extract";
import { sharedCommercialSchema } from "@/lib/proposals/commercial-schema";
import { canonicalSectionBodies } from "@/lib/proposals/canonical-sections";

type FileRow = { original_name: string; extracted_text: string | null; include_in_generation: boolean | null; state: string };
type DraftInput = { intake: Record<string, unknown>; commercial: Record<string, unknown>; files?: FileRow[] | null };

export function evidenceFromFiles(files: FileRow[] | null | undefined) {
  return (files ?? []).flatMap((file) => file.state === "ready" && file.include_in_generation !== false && file.extracted_text ? [{ name: file.original_name, text: visibleText(file.extracted_text) }] : []);
}

export function extractFromDraft(input: DraftInput): CommercialExtraction {
  return extractCommercialFacts({
    estimatedPricing: String(input.intake.estimated_pricing ?? ""),
    proposedTimeline: String(input.intake.proposed_timeline ?? ""),
    selectedCurrency: String(input.commercial.currency ?? ""),
    evidence: evidenceFromFiles(input.files),
  });
}

export function sectionBodiesFromDraft(input: DraftInput) {
  return canonicalSectionBodies({ intake: input.intake, commercial: input.commercial, evidence: evidenceFromFiles(input.files) });
}

function parseCanonical(value: unknown) {
  const parsed = sharedCommercialSchema.safeParse(value);
  if (!parsed.success) return null;
  try { return canonicalCommercial(parsed.data); } catch { return null; }
}

/**
 * Fills commercial values the sources state outright. A saved price is never
 * replaced: for priced drafts only a missing schedule or validity is added, and
 * only while the sources still describe the saved total.
 */
export function autoAppliedCommercial(commercial: Record<string, unknown>, extraction: CommercialExtraction) {
  const kind = String(commercial.kind ?? "tbd");
  if (kind === "tbd") {
    const next = commercialFromExtraction(extraction, String(commercial.currency ?? "USD"));
    return next ? parseCanonical(next) : null;
  }
  const saved = { ...commercial };
  for (const key of ["subtotal_minor", "tax_minor", "total_minor"]) delete saved[key];
  const current = parseCanonical(saved);
  if (!current) return null;
  if ("total_minor" in current && extraction.total_minor && extraction.total_minor !== current.total_minor) return null;
  const terms = uncontestedTerms(extraction);
  const missing = {
    ...(!current.payment_schedule?.length && terms.payment_schedule ? { payment_schedule: terms.payment_schedule } : {}),
    ...(typeof current.validity_days !== "number" && terms.validity_days ? { validity_days: terms.validity_days } : {}),
  };
  return Object.keys(missing).length ? parseCanonical({ ...saved, ...missing }) : null;
}
