import { canonicalCommercial } from "@/lib/proposals/commercial";
import { canAutoApplyExtraction, commercialFromExtraction, extractCommercialFacts, type CommercialExtraction } from "@/lib/proposals/commercial-extract";
import { sharedCommercialSchema } from "@/lib/proposals/commercial-schema";

type FileRow = { original_name: string; extracted_text: string | null; include_in_generation: boolean | null; state: string };

export function evidenceFromFiles(files: FileRow[] | null | undefined) {
  return (files ?? []).flatMap((file) => file.state === "ready" && file.include_in_generation !== false && file.extracted_text ? [{ name: file.original_name, text: file.extracted_text }] : []);
}

export function extractFromDraft(input: {
  intake: Record<string, unknown>;
  commercial: Record<string, unknown>;
  files?: FileRow[] | null;
}): CommercialExtraction {
  return extractCommercialFacts({
    estimatedPricing: String(input.intake.estimated_pricing ?? ""),
    proposedTimeline: String(input.intake.proposed_timeline ?? ""),
    selectedCurrency: String(input.commercial.currency ?? ""),
    evidence: evidenceFromFiles(input.files),
  });
}

export function autoAppliedCommercial(commercial: Record<string, unknown>, extraction: CommercialExtraction) {
  if (String(commercial.kind ?? "tbd") !== "tbd" || !canAutoApplyExtraction(extraction)) return null;
  const next = commercialFromExtraction(extraction, String(commercial.currency ?? extraction.currency ?? "USD"));
  if (!next) return null;
  const parsed = sharedCommercialSchema.safeParse(next);
  if (!parsed.success) return null;
  try {
    return canonicalCommercial(parsed.data);
  } catch {
    return null;
  }
}
