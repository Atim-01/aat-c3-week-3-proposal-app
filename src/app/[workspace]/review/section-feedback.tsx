import { parseSectionReviews, type RevisionContext } from "@/lib/proposals/section-review";
import { proposalSectionLabels } from "../proposals/[proposalId]/proposal-preview";
import { SectionContent } from "../proposals/[proposalId]/section-content";

/** Finalised feedback for the sections that need changes. */
export function SectionFeedback({ reviews }: { reviews: unknown }) {
  const flagged = parseSectionReviews(reviews).filter((item) => item.decision === "changes_requested");
  if (!flagged.length) return null;
  return <ul className="section-feedback">{flagged.map((item) => <li key={item.section}><strong>{proposalSectionLabels[item.section] ?? item.section}</strong><p>{item.feedback}</p></li>)}</ul>;
}

/** Reviewer's view of what was asked for, or accepted, in the previous version of a section. */
export function PreviousReview({ context, section }: { context: RevisionContext | null; section: string }) {
  const item = context?.sections.find((entry) => entry.section === section);
  if (!context || !item || (item.decision !== "changes_requested" && !item.changed)) return null;
  return <div className={`demo-alert${item.decision === "changes_requested" ? "" : " info"} previous-review`}><div>
    {item.decision === "changes_requested"
      ? <><strong>Changes requested in version {context.previousVersionNo} by {context.reviewerName}</strong><p>{item.feedback}</p></>
      : <strong>{item.decision === "accepted" ? `Changed since it was accepted in version ${item.acceptedIn}` : `Changed since version ${context.previousVersionNo}`}</strong>}
    {item.changed && item.previousBody ? <details><summary>Show version {context.previousVersionNo} text</summary><SectionContent sectionKey={section} body={item.previousBody} commercial={context.commercial} /></details> : null}
  </div></div>;
}
