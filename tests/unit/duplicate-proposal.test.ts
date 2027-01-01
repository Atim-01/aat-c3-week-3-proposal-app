import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { canDuplicateProposal, duplicateProposalTitle } from "../../src/lib/proposals/duplicate";

test("duplicate titles keep a copy suffix within the proposal title limit", () => {
  assert.equal(duplicateProposalTitle("Meridian rollout"), "Meridian rollout (copy)");
  assert.equal(duplicateProposalTitle("  "), "Proposal (copy)");
  const long = "A".repeat(180);
  const next = duplicateProposalTitle(long);
  assert.equal(next.endsWith(" (copy)"), true);
  assert.equal(next.length <= 180, true);
});

test("duplicate intake is hidden for administrators in the current create UI", () => {
  assert.equal(canDuplicateProposal("owner"), true);
  assert.equal(canDuplicateProposal("manager"), true);
  assert.equal(canDuplicateProposal("sales_rep"), true);
  assert.equal(canDuplicateProposal("admin"), false);
});

test("duplicate intake copies committed intake and commercial values only", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/20270101201000_duplicate_proposal_intake_qualify.sql", import.meta.url), "utf8");
  const route = readFileSync(new URL("../../src/app/api/organizations/[orgId]/proposals/[proposalId]/duplicate/route.ts", import.meta.url), "utf8");
  const list = readFileSync(new URL("../../src/app/[workspace]/proposals/list.tsx", import.meta.url), "utf8");
  assert.match(sql, /v_version\.intake, v_version\.commercial/);
  assert.equal(sql.includes("proposal_document"), false);
  assert.equal(sql.includes("supporting_files"), false);
  assert.match(sql, /PROPOSAL_INTAKE_DUPLICATED/);
  assert.match(route, /duplicate_proposal_intake/);
  assert.match(route, /sameOrigin/);
  assert.match(list, /Duplicate intake/);
});
