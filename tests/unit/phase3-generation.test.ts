import test from "node:test";
import assert from "node:assert/strict";
import { validateAndBuildCandidate, fingerprintRequest, decodeProviderJson, CandidateValidationError } from "../../src/lib/ai/context";
import { conservativeInputTokenUpperBound, MockProposalProvider, ProviderFailure } from "../../src/lib/ai/provider";
import { analyzePricingNotes, formatCanonicalCommercial } from "../../src/lib/proposals/commercial-presentation";
import { candidatePresentation, changedSectionBodies, sameDraftSnapshot } from "../../src/lib/proposals/editor-state";
import type { GenerationContext } from "../../src/lib/ai/schema";

const context: GenerationContext = {
  organization: { name: "Synthetic Studio", currency_default: "USD" },
  template: { name: "proposal-template", schema_version: "proposal-v1", section_keys: ["executive_summary", "objectives", "solution", "scope", "deliverables", "timeline", "investment", "assumptions", "terms", "next_steps"] },
  client: { company_name: "Synthetic Northwind", contact_name: "Test Contact", industry: "Synthetic services" },
  proposal: { title: "Synthetic intake workflow", owner_epoch: 1, version_id: "d44562a4-4da0-4c43-9d6d-81a7e701a1f2", revision: 0 },
  intake: {
    company_name: "Synthetic Northwind", client_name: "Test Contact", client_needs_summary: "Reduce repeated intake handling.",
    project_scope: "Review and document the current intake workflow.", goals_and_objectives: "Reduce manual handoffs.",
    recommended_services: "Workflow assessment and implementation plan.", proposed_timeline: "Timeline to be confirmed.", estimated_pricing: "TBD",
  },
  commercial: { kind: "fixed", currency: "USD", items: [{ description: "Synthetic assessment", quantity: 1, unit_price_minor: "425000" }], total_minor: "425000" },
  document: { schemaVersion: "proposal-v1", sections: [] },
  evidence: [],
};

const full = { kind: "generate_full" as const, editorialInstruction: "Use clear, measured language." };
const section = { kind: "regenerate_section" as const, sectionKey: "scope" as const, editorialInstruction: "Use a concise scope." };

test("full mock generation returns the ten stable proposal sections and canonical commercial content", async () => {
  const result = await new MockProposalProvider("valid").generate({ context, ...full });
  const candidate = validateAndBuildCandidate(result.raw, context, { kind: "generate_full" });
  assert.deepEqual(candidate.document.sections.map((item) => item.key), ["executive_summary", "objectives", "solution", "scope", "deliverables", "timeline", "investment", "assumptions", "terms", "next_steps"]);
  const investment = candidate.document.sections.find((item) => item.key === "investment")?.body ?? "";
  assert.match(investment, /Total investment: USD 4,250\.00/);
  assert.doesNotMatch(investment, /425000|\{"kind"/);
  assert.equal(result.synthetic, true);
  assert.equal(result.estimatedCostMicros, BigInt(0));
});

test("identical provider inputs produce deterministic synthetic output", async () => {
  const provider = new MockProposalProvider("valid");
  const first = await provider.generate({ context, ...full });
  const second = await provider.generate({ context, ...full });
  assert.equal(JSON.stringify(first.raw), JSON.stringify(second.raw));
});

test("single-section regeneration returns one narrative section only", async () => {
  const result = await new MockProposalProvider("valid").generate({ context, ...section });
  const candidate = validateAndBuildCandidate(result.raw, context, { kind: "regenerate_section", sectionKey: "scope" });
  assert.deepEqual(candidate.document.sections.map((item) => item.key), ["scope"]);
});

for (const fixture of ["malformed", "missing-section", "unexpected-section", "duplicate-section"] as const) {
  test(`${fixture} output is rejected without producing an applicable candidate`, async () => {
    const result = await new MockProposalProvider(fixture).generate({ context, ...full });
    assert.throws(() => validateAndBuildCandidate(result.raw, context, { kind: "generate_full" }));
  });
}

test("fenced provider JSON is accepted and architecture-style gap type fields are rejected", async () => {
  const result = await new MockProposalProvider("valid").generate({ context, ...full });
  const fenced = "```json\n" + JSON.stringify(result.raw) + "\n```";
  const candidate = validateAndBuildCandidate(fenced, context, { kind: "generate_full" });
  assert.equal(candidate.document.sections.length, 10);
  assert.deepEqual(decodeProviderJson(fenced), result.raw);
  const invalidGaps = { ...(result.raw as Record<string, unknown>), gaps: [{ field: "timeline", type: "missing", severity: "needs_confirmation", message: "Confirm the timeline.", sourceRefs: ["intake:proposed_timeline"] }] };
  assert.throws(() => validateAndBuildCandidate(invalidGaps, context, { kind: "generate_full" }), (error: unknown) => error instanceof CandidateValidationError && error.code === "provider_schema_invalid");
});

test("unsupported numeric claims are visibly flagged for human review", async () => {
  const result = await new MockProposalProvider("unsupported-claim").generate({ context, ...full });
  const candidate = validateAndBuildCandidate(result.raw, context, { kind: "generate_full" });
  assert.ok(candidate.gaps.some((gap) => gap.kind === "unsupported" && gap.field === "section:executive_summary"));
  assert.ok(candidate.warnings.some((warning) => warning.includes("human fact checking")));
});

test("provider rejections, unknown outcomes, budget exhaustion and delays have typed deterministic fixtures", async () => {
  await assert.rejects(new MockProposalProvider("reject").generate({ context, ...full }), (error: unknown) => error instanceof ProviderFailure && error.outcome === "definitive");
  await assert.rejects(new MockProposalProvider("timeout").generate({ context, ...full }), (error: unknown) => error instanceof ProviderFailure && error.outcome === "unknown");
  await assert.rejects(new MockProposalProvider("budget-exhausted").generate({ context, ...full }), (error: unknown) => error instanceof ProviderFailure && error.code === "budget_exhausted");
  const started = Date.now();
  const delayed = await new MockProposalProvider("delayed").generate({ context, ...full });
  assert.ok(Date.now() - started >= 200);
  assert.equal(delayed.synthetic, true);
});

test("Anthropic input preflight uses a conservative UTF-8 byte ceiling including system text and framing", () => {
  assert.equal(conservativeInputTokenUpperBound("system", "input"), Buffer.byteLength("systeminput", "utf8") + 1024);
  assert.ok(conservativeInputTokenUpperBound("s", "₦") > conservativeInputTokenUpperBound("s", "a"));
});

test("request fingerprints are stable for exact retries and vary for a changed section or revision", () => {
  const request = { kind: "regenerate_section" as const, sectionKey: "scope" as const, editorialInstruction: "Focused scope", versionId: context.proposal.version_id, ownerEpoch: 2, expectedRevision: 4 };
  assert.equal(fingerprintRequest(request), fingerprintRequest({ ...request, editorialInstruction: " Focused scope " }));
  assert.notEqual(fingerprintRequest(request), fingerprintRequest({ ...request, expectedRevision: 5 }));
  assert.notEqual(fingerprintRequest(request), fingerprintRequest({ ...request, sectionKey: "objectives" }));
});

test("commercial presentation uses exact minor units for fixed, range and TBD prices", () => {
  assert.match(formatCanonicalCommercial(context.commercial), /USD 4,250\.00/);
  assert.match(formatCanonicalCommercial(context.commercial), /Tax treatment: to be confirmed/);
  assert.doesNotMatch(formatCanonicalCommercial(context.commercial), /425000/);
  assert.match(formatCanonicalCommercial({ kind: "range", currency: "GBP", minimum_minor: "250000", maximum_minor: "375050" }), /GBP 2,500\.00 to GBP 3,750\.50/);
  assert.match(formatCanonicalCommercial({ kind: "tbd", currency: "NGN", items: [] }), /To be determined/);
});

test("pricing conflicts distinguish an actual amount mismatch from unconfirmed tax treatment", async () => {
  const matching = structuredClone(context);
  matching.intake.estimated_pricing = "USD 2,500 fixed project fee, excluding applicable taxes.";
  matching.commercial = { kind: "fixed", currency: "USD", items: [{ description: "Verified project fee", quantity: 1, unit_price_minor: "250000" }], discount_minor: "0", tax_bps: 0, subtotal_minor: "250000", tax_minor: "0", total_minor: "250000" };
  const matchingResult = await new MockProposalProvider("valid").generate({ context: matching, ...full });
  const matchingCandidate = validateAndBuildCandidate(matchingResult.raw, matching, { kind: "generate_full" });
  assert.equal(matchingCandidate.gaps.some((gap) => gap.field === "estimated_pricing" && gap.kind === "conflict"), false);
  assert.ok(matchingCandidate.gaps.some((gap) => gap.field === "tax_treatment" && gap.kind === "missing"));

  const mismatching = structuredClone(matching);
  mismatching.intake.estimated_pricing = "USD 2,750 fixed project fee, excluding applicable taxes.";
  const mismatchGaps = analyzePricingNotes(String(mismatching.intake.estimated_pricing), mismatching.commercial);
  assert.ok(mismatchGaps.some((gap) => gap.field === "estimated_pricing" && gap.kind === "conflict"));
  assert.ok(mismatchGaps.some((gap) => gap.field === "tax_treatment" && gap.kind === "missing"));
});

test("unchanged draft and section edits do not create extra work; stale and resolved candidates are non-actionable", () => {
  assert.equal(sameDraftSnapshot({ intake: { a: "one", b: "two" }, commercial: { currency: "USD" } }, { intake: { b: "two", a: "one" }, commercial: { currency: "USD" } }), true);
  assert.deepEqual(changedSectionBodies({ scope: "saved scope", objectives: "new objective" }, [{ key: "scope", body: "saved scope" }]), { objectives: "new objective" });
  const stale = candidatePresentation("pending", 14, 15);
  assert.equal(stale.actionable, false);
  assert.equal(stale.canDiscard, true);
  assert.match(stale.label, /Stale/);
  assert.match(stale.explanation, /cannot be accepted/);
  assert.equal(candidatePresentation("accepted", 15, 15).actionable, false);
  assert.equal(candidatePresentation("accepted", 15, 15).canDiscard, false);
  assert.equal(candidatePresentation("discarded", 15, 15).actionable, false);
});

test("a section rewrite may repeat confirmed amounts but cannot introduce one or quote the budget as price", () => {
  const priced = structuredClone(context);
  priced.evidence = [...priced.evidence, { source_id: "evidence:budget", name: "brief.txt", text: "Keep the total within USD 5,000." }];
  const rewrite = (body: string) => validateAndBuildCandidate({ schemaVersion: "proposal-v1", sections: [{ key: "solution", body, sourceRefs: [] }], gaps: [], warnings: [] }, priced, { kind: "regenerate_section", sectionKey: "solution" });
  assert.equal(rewrite("The assessment costs USD 4,250.").document.sections.length, 1);
  for (const body of ["The assessment costs USD 4,000.", "The assessment costs USD 5,000."]) {
    assert.throws(() => rewrite(body), (error: unknown) => error instanceof Error && "code" in error && error.code === "provider_financial_change");
  }
});
