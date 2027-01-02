import { commercialSectionsStale } from "@/lib/proposals/canonical-sections";

export type SectionReview = { section: string; decision: "accepted" | "changes_requested"; feedback: string; carriedFrom?: number };
export type RevisionSection = { section: string; decision: SectionReview["decision"] | null; feedback: string; acceptedIn: number; changed: boolean; addressed: boolean; previousBody: string | null };
export type RevisionContext = { previousVersionId: string; previousVersionNo: number; decision: string; reason: string; reviewerName: string; commercial: unknown; sections: RevisionSection[] };
export type RevisionStatus = "accepted" | "changes_requested" | "addressed" | "pending";

/** Reads the section decisions returned by the review functions; anything malformed is ignored. */
export function parseSectionReviews(value: unknown): SectionReview[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const { section, decision, feedback, carriedFrom } = item as Record<string, unknown>;
    if (typeof section !== "string" || (decision !== "accepted" && decision !== "changes_requested")) return [];
    return [{ section, decision, feedback: typeof feedback === "string" ? feedback : "", ...(typeof carriedFrom === "number" ? { carriedFrom } : {}) }];
  });
}

export function reviewProgress(reviews: SectionReview[], total: number) {
  const changes = reviews.filter((item) => item.decision === "changes_requested").length;
  return { reviewed: reviews.length, accepted: reviews.length - changes, changes, remaining: Math.max(0, total - reviews.length) };
}

/** Sections whose typed feedback differs from what is saved, so it would be lost on submission. */
export function unsavedFeedbackSections(typed: Record<string, string>, reviews: SectionReview[]): string[] {
  return Object.keys(typed).filter((key) => typed[key].trim() !== (reviews.find((item) => item.section === key)?.feedback ?? ""));
}

/** Feedback on the reviewed version this revision came from, or null for a first version. */
export function parseRevisionContext(value: unknown): RevisionContext | null {
  if (!value || typeof value !== "object" || !Array.isArray((value as { sections?: unknown }).sections)) return null;
  return value as RevisionContext;
}

/** Author's view: a changed section needs review again, and an addressed request still awaits it. */
export function revisionStatus(section: RevisionSection): RevisionStatus {
  if (section.decision === "changes_requested") return section.addressed ? "addressed" : "changes_requested";
  return section.decision === "accepted" && !section.changed ? "accepted" : "pending";
}

export function revisionCounts(context: RevisionContext): Record<RevisionStatus, number> {
  const counts = { accepted: 0, changes_requested: 0, addressed: 0, pending: 0 };
  for (const section of context.sections) counts[revisionStatus(section)] += 1;
  return counts;
}

/** The next request still to address after the given section, wrapping to the start. */
export function nextOutstanding(context: RevisionContext, current: string): string | null {
  const start = context.sections.findIndex((item) => item.section === current) + 1;
  const ordered = [...context.sections.slice(start), ...context.sections.slice(0, start)];
  return ordered.find((item) => item.section !== current && revisionStatus(item) === "changes_requested")?.section ?? null;
}

type Draft = { intake: Record<string, unknown>; commercial: Record<string, unknown>; sections: { key: string; body: string }[] };
type Bodies = { timeline: string; investment: string; terms: string };

/**
 * A revision starts without the earlier documents, so rebuilding these sections could drop reviewed wording.
 * While the details behind a section are unchanged, its reviewed text is kept.
 */
export function keepReviewedBodies(bodies: Bodies, current: Omit<Draft, "sections">, previous: Draft, hasEvidence: boolean): Bodies {
  const reviewed = (key: keyof Bodies) => previous.sections.find((item) => item.key === key)?.body.trim() ? previous.sections.find((item) => item.key === key)!.body : bodies[key];
  const same = (key: string) => String(current.intake[key] ?? "") === String(previous.intake[key] ?? "");
  const pricing = !hasEvidence && same("estimated_pricing") && JSON.stringify(current.commercial) === JSON.stringify(previous.commercial) && !commercialSectionsStale(previous.commercial, previous.sections);
  return {
    timeline: same("proposed_timeline") ? reviewed("timeline") : bodies.timeline,
    investment: pricing ? reviewed("investment") : bodies.investment,
    terms: pricing ? reviewed("terms") : bodies.terms,
  };
}
