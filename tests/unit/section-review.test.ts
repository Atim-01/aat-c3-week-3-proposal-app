import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { keepReviewedBodies, nextOutstanding, parseRevisionContext, parseSectionReviews, reviewProgress, revisionCounts, revisionStatus, unsavedFeedbackSections, type RevisionSection } from "../../src/lib/proposals/section-review";

const reviews = parseSectionReviews([
  { section: "scope", decision: "changes_requested", feedback: "List the exclusions." },
  { section: "objectives", decision: "accepted", feedback: "" },
  { section: "terms", decision: "approved" }, null, "scope",
]);

test("malformed section decisions are ignored", () => {
  assert.deepEqual(reviews.map((item) => item.section), ["scope", "objectives"]);
  assert.deepEqual(parseSectionReviews(undefined), []);
});

test("progress counts accepted, changed and remaining sections", () => {
  assert.deepEqual(reviewProgress(reviews, 10), { reviewed: 2, accepted: 1, changes: 1, remaining: 8 });
});

test("only feedback that differs from the saved draft is unsaved", () => {
  assert.deepEqual(unsavedFeedbackSections({ scope: " List the exclusions. ", terms: "" }, reviews), []);
  assert.deepEqual(unsavedFeedbackSections({ scope: "Different", timeline: "New note" }, reviews), ["scope", "timeline"]);
});

test("saving a section draft never finalises the review or notifies the author", () => {
  const route = readFileSync("src/app/api/organizations/[orgId]/review/[proposalId]/[versionId]/route.ts", "utf8");
  const put = route.slice(route.indexOf("export async function PUT"), route.indexOf("export async function PATCH"));
  assert.match(put, /save_section_review/);
  assert.doesNotMatch(put, /notifyWorkflowEvent|decide_proposal_review/);
});

const item = (section: string, decision: RevisionSection["decision"], changed = false, addressed = false): RevisionSection => ({ section, decision, feedback: "", acceptedIn: 1, changed, addressed, previousBody: null });
const context = parseRevisionContext({ previousVersionId: "v1", previousVersionNo: 1, decision: "changes_requested", reason: "", reviewerName: "Reviewer", commercial: {}, sections: [
  item("objectives", "accepted"), item("solution", "accepted", true), item("scope", "changes_requested", true, true), item("timeline", "changes_requested", true), item("terms", "changes_requested"), item("next_steps", null),
] })!;

test("revision statuses separate accepted, requested, addressed and pending sections", () => {
  assert.deepEqual(context.sections.map(revisionStatus), ["accepted", "pending", "addressed", "changes_requested", "changes_requested", "pending"]);
  assert.deepEqual(revisionCounts(context), { accepted: 1, changes_requested: 2, addressed: 1, pending: 2 });
  assert.equal(parseRevisionContext(null), null);
});

test("navigation moves to the next outstanding request and wraps", () => {
  assert.equal(nextOutstanding(context, "objectives"), "timeline");
  assert.equal(nextOutstanding(context, "timeline"), "terms");
  assert.equal(nextOutstanding(context, "terms"), "timeline");
  assert.equal(nextOutstanding({ ...context, sections: [item("scope", "changes_requested")] }, "scope"), null);
});

test("reviewed pricing text is kept until its details change", () => {
  const rebuilt = { timeline: "New timeline", investment: "New investment", terms: "Terms without the document condition" };
  const previous = { intake: { proposed_timeline: "March", estimated_pricing: "USD 10" }, commercial: { kind: "tbd" }, sections: [{ key: "timeline", body: "March" }, { key: "investment", body: "Reviewed investment" }, { key: "terms", body: "Reviewed terms" }] };
  const same = { intake: { ...previous.intake, project_scope: "Edited" }, commercial: { kind: "tbd" } };
  assert.deepEqual(keepReviewedBodies(rebuilt, same, previous, false), { timeline: "March", investment: "Reviewed investment", terms: "Reviewed terms" });
  assert.deepEqual(keepReviewedBodies(rebuilt, { ...same, intake: { ...previous.intake, proposed_timeline: "April" } }, previous, false), { timeline: "New timeline", investment: "Reviewed investment", terms: "Reviewed terms" });
  assert.equal(keepReviewedBodies(rebuilt, { ...same, commercial: { kind: "fixed" } }, previous, false).terms, rebuilt.terms);
  assert.equal(keepReviewedBodies(rebuilt, same, previous, true).terms, rebuilt.terms);
});
