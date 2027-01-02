export type EligibleReviewer = { userId: string; fullName: string; role: "owner" | "manager" };

/**
 * Until this moment the submission form could fall back to the first eligible reviewer,
 * so earlier assignments do not prove a choice and are never carried into a revision.
 */
export const REVIEWER_CHOICE_RELIABLE_FROM = "2027-01-02T13:00:00Z";

export const REVIEWER_UNAVAILABLE_MESSAGE = "The selected reviewer can no longer review this proposal. Choose another reviewer. Nothing was submitted.";

/** Matches the selection to the eligible list. It never substitutes another person. */
export function resolveReviewer(selectedId: string, eligible: EligibleReviewer[]): { reviewer: EligibleReviewer | null; unavailable: boolean } {
  const reviewer = eligible.find((item) => item.userId === selectedId) ?? null;
  return { reviewer, unavailable: Boolean(selectedId) && !reviewer };
}

/** Explains a refused submission. The database raises the same code for the reviewer and the editing lease. */
export function submissionFailure(error: { code?: string; message?: string }): { error: string; status: 403 | 409 } {
  if (error.code === "42501" && error.message === "independent reviewer is unavailable") return { error: REVIEWER_UNAVAILABLE_MESSAGE, status: 409 };
  if (error.code === "42501") return { error: "Submission was denied. Verify your assigned owner status and current editing lease.", status: 403 };
  return { error: "Submission could not be completed. Refresh readiness and compare the latest revision.", status: 409 };
}
