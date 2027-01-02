import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { REVIEWER_UNAVAILABLE_MESSAGE, resolveReviewer, submissionFailure, type EligibleReviewer } from "../../src/lib/proposals/reviewer-selection";

const owner: EligibleReviewer = { userId: "owner-account", fullName: "Aaron Owner", role: "owner" };
const manager: EligibleReviewer = { userId: "manager-account", fullName: "Zoe Manager", role: "manager" };
const editorFolder = "src/app/[workspace]/proposals/[proposalId]";

test("the selected manager or owner is kept whatever the list order", () => {
  for (const eligible of [[owner, manager], [manager, owner]]) {
    assert.deepEqual(resolveReviewer(manager.userId, eligible), { reviewer: manager, unavailable: false });
    assert.deepEqual(resolveReviewer(owner.userId, eligible), { reviewer: owner, unavailable: false });
  }
});

test("nobody is assigned by default and an unavailable reviewer is never replaced", () => {
  assert.deepEqual(resolveReviewer("", [owner, manager]), { reviewer: null, unavailable: false });
  assert.deepEqual(resolveReviewer("", [owner]), { reviewer: null, unavailable: false });
  assert.deepEqual(resolveReviewer(manager.userId, [owner]), { reviewer: null, unavailable: true });
});

test("an invalid reviewer has its own error, separate from a lost editing lease", () => {
  assert.deepEqual(submissionFailure({ code: "42501", message: "independent reviewer is unavailable" }), { error: REVIEWER_UNAVAILABLE_MESSAGE, status: 409 });
  assert.equal(submissionFailure({ code: "42501", message: "active editing lease required" }).status, 403);
  assert.doesNotMatch(submissionFailure({ code: "40001", message: "proposal revision changed" }).error, /reviewer/);
});

test("reviewer forms have no automatic fallback and the choice outlives the Review tab", () => {
  const panel = readFileSync(`${editorFolder}/submission-panel.tsx`, "utf8");
  assert.doesNotMatch(panel, /eligibleReviewers\[0\]|setReviewerId/);
  assert.match(panel, /reviewerId: reviewer\.userId/);
  assert.match(readFileSync(`${editorFolder}/editor.tsx`, "utf8"), /reviewerId=\{reviewerId\} onReviewerChange=\{setReviewerId\}/);
  assert.doesNotMatch(readFileSync("src/app/[workspace]/review/review-decision-panel.tsx", "utf8"), /reviewers\[0\]/);
});
