import test from "node:test";
import assert from "node:assert/strict";
import { extractCommercialFacts, commercialFromExtraction, canAutoApplyExtraction } from "../../src/lib/proposals/commercial-extract";
import { autoAppliedCommercial } from "../../src/lib/proposals/commercial-apply";
import { formatCanonicalInvestment, formatCanonicalTerms, paymentAmounts } from "../../src/lib/proposals/canonical-sections";
import { attentionItems } from "../../src/lib/proposals/attention";
import { resolvedClientContactName, resolvedSalespersonName, shouldPrefillClientContact } from "../../src/lib/proposals/identity";
import { sharedCommercialSchema } from "../../src/lib/proposals/commercial-schema";

const pricingNotes = [
  "Discovery workshop NGN 400,000",
  "Workflow design NGN 500,000",
  "Implementation NGN 800,000",
  "Training NGN 400,000",
  "Handover support NGN 300,000",
  "Total investment NGN 2,400,000",
  "Payment schedule 50/30/20 on kickoff, during delivery and on completion",
  "Proposal valid for 30 days",
].join("\n");

test("intake notes and documents yield structured pricing without inventing amounts", () => {
  const extraction = extractCommercialFacts({
    estimatedPricing: pricingNotes,
    proposedTimeline: "Six-week delivery",
    selectedCurrency: "NGN",
    evidence: [],
  });
  assert.equal(extraction.currency, "NGN");
  assert.equal(extraction.items.length, 5);
  assert.equal(extraction.total_minor, "240000000");
  assert.deepEqual(extraction.payment_schedule.map((item) => item.percent), [50, 30, 20]);
  assert.equal(extraction.validity_days, 30);
  assert.match(String(extraction.timeline), /6 weeks|Six-week/i);
  assert.equal(extraction.conflicts.length, 0);
  assert.equal(extraction.autoApply, true);
  assert.equal(extraction.needsConfirmation, false);
  assert.equal(canAutoApplyExtraction(extraction), true);
});

test("clean extraction saves authoritative commercial totals and payment amounts without a confirmation step", () => {
  const extraction = extractCommercialFacts({ estimatedPricing: pricingNotes, proposedTimeline: "6 weeks", selectedCurrency: "NGN" });
  const confirmed = commercialFromExtraction(extraction, "NGN");
  assert.ok(confirmed);
  const applied = autoAppliedCommercial({ kind: "tbd", currency: "NGN", items: [] }, extraction);
  assert.equal(applied?.kind, "fixed");
  assert.equal(applied && "total_minor" in applied ? applied.total_minor : "", "240000000");
  const parsed = sharedCommercialSchema.parse(confirmed);
  assert.equal(parsed.kind, "fixed");
  if (parsed.kind !== "fixed") return;
  const total = parsed.items.reduce((sum, item) => sum + BigInt(item.unit_price_minor) * BigInt(item.quantity), BigInt(0)).toString();
  const saved = { ...parsed, subtotal_minor: total, tax_minor: "0", total_minor: total, payment_schedule: paymentAmounts(total, parsed.payment_schedule ?? []) };
  assert.equal(saved.total_minor, "240000000");
  assert.equal(saved.payment_schedule[0]?.amount_minor, "120000000");
  assert.equal(saved.payment_schedule[1]?.amount_minor, "72000000");
  assert.equal(saved.payment_schedule[2]?.amount_minor, "48000000");
  const investment = formatCanonicalInvestment(saved, pricingNotes);
  const terms = formatCanonicalTerms(saved);
  assert.match(investment, /NGN 2,400,000\.00/);
  assert.doesNotMatch(investment, /To be determined/);
  assert.match(terms, /50%/);
  assert.match(terms, /30 days/);
  assert.match(terms, /Organisation legal terms/);
});

test("payment amounts allocate the last milestone the remaining total", () => {
  assert.deepEqual(paymentAmounts("240000000", [{ percent: 50, label: "Kickoff" }, { percent: 30, label: "Delivery" }, { percent: 20, label: "Completion" }]).map((item) => item.amount_minor), ["120000000", "72000000", "48000000"]);
});

test("conflicting totals are flagged and TBD remains only when pricing is genuinely missing", () => {
  const conflicted = extractCommercialFacts({
    estimatedPricing: "Line A NGN 100,000\nTotal investment NGN 250,000",
    selectedCurrency: "NGN",
  });
  assert.ok(conflicted.conflicts.some((item) => item.field === "estimated_pricing"));
  assert.equal(conflicted.needsConfirmation, true);
  assert.equal(conflicted.autoApply, false);
  assert.equal(commercialFromExtraction(conflicted, "NGN"), null);
  const missing = extractCommercialFacts({ estimatedPricing: "TBD", selectedCurrency: "NGN" });
  assert.equal(missing.items.length, 0);
  assert.equal(missing.needsConfirmation, false);
  assert.equal(missing.autoApply, false);
});

test("attention items stay concise, skip optional dates and hide internal terminology", () => {
  const items = attentionItems({
    gaps: [
      { field: "date_of_call", message: "Confirm the discovery date." },
      { field: "commercial", message: "Canonical commercial snapshot is TBD." },
      { field: "project_scope", message: "Confirm the project scope." },
    ],
    warnings: ["AI-written narrative requires human fact checking against the cited sources before external use."],
    commercial: { kind: "tbd", currency: "NGN", items: [] },
    intake: { proposed_timeline: "6 weeks" },
    extractionReady: true,
  });
  assert.equal(items.some((item) => /date_of_call|canonical|snapshot|confirm the pricing/i.test(`${item.title} ${item.detail}`)), false);
  assert.ok(items.some((item) => item.action === "pricing" && /missing investment/i.test(item.title)));
  assert.equal(items.filter((item) => item.action === "pricing").length, 1);
});

test("attention asks only for missing payment or validity after pricing is saved", () => {
  const items = attentionItems({
    commercial: { kind: "fixed", currency: "NGN", items: [{ description: "Implementation", quantity: 1, unit_price_minor: "240000000" }], payment_schedule: [], },
    intake: { proposed_timeline: "6 weeks" },
  });
  assert.equal(items.some((item) => item.id === "pricing"), false);
  assert.ok(items.some((item) => item.id === "payment"));
  assert.ok(items.some((item) => item.id === "validity"));
});

test("client contact and salesperson names come from real records rather than the company name", () => {
  assert.equal(resolvedClientContactName({ intakeContact: "Kora Pantry", clientContact: "Ada Client", companyName: "Kora Pantry" }), "Ada Client");
  assert.equal(shouldPrefillClientContact({ intakeContact: "Kora Pantry", clientContact: "Ada Client", companyName: "Kora Pantry" }), true);
  assert.equal(resolvedSalespersonName({ intakeName: "", profileName: "Atim Edubio", email: "atim@example.test" }), "Atim Edubio");
});
