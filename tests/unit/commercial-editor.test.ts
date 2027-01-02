import test from "node:test";
import assert from "node:assert/strict";
import { extractCommercialFacts, commercialFromExtraction, canAutoApplyExtraction } from "../../src/lib/proposals/commercial-extract";
import { autoAppliedCommercial, extractFromDraft, sectionBodiesFromDraft } from "../../src/lib/proposals/commercial-apply";
import { commercialSectionsStale, formatCanonicalInvestment, formatCanonicalTerms, paymentAmounts, sectionView } from "../../src/lib/proposals/canonical-sections";
import { attentionItems, openAttentionItems } from "../../src/lib/proposals/attention";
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
  assert.doesNotMatch(terms, /organi[sz]ation|configured|workspace/i);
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

// Synthetic documents modelled on the Kora Pantry draft: the same facts worded differently in each source.
const kora = {
  intake: {
    estimated_pricing: "PROJECT COST BREAKDOWN\n\n1. Operational Assessment and Analysis – NGN 350,000\n2. Route Optimisation and Tracking System – NGN 650,000\n3. Staff Training and Documentation – NGN 400,000\n4. Implementation and Pilot Support – NGN 700,000\n5. Final Evaluation and Handover – NGN 300,000\n\nTOTAL PROJECT COST: NGN 2,400,000\n\nPAYMENT TERMS\n\n- 50% upon proposal acceptance – NGN 1,200,000\n- 30% upon completion of staff training in Week 3 – NGN 720,000\n- 20% upon final project handover – NGN 480,000\n\nCOMMERCIAL TERMS\n\n- All prices are inclusive of applicable taxes and local transportation.\n- No recurring subscription fees are required.\n- This proposal is valid for 30 days from the date of issue.\n- Additional services outside the agreed scope will require separate written approval and pricing.",
    proposed_timeline: "Project duration: Six weeks from the agreed commencement date.\n\nWeek 1 – Discovery\nReview dispatch processes.\n\nWeek 2 – Solution Design\nDevelop delivery routes.",
  } as Record<string, unknown>,
  files: [
    { original_name: "offer.txt", state: "ready", include_in_generation: true, extracted_text: "WINNING TEAM\nDelivery pilot | Approved scope and commercial terms for Kora Pantry Ltd\n\nWeek 1 | Review dispatch logs and map both routes.\nWeeks 5 and 6 | Measure results and hand over a final report.\n\nFixed fees in NGN\nBaseline assessment                 350,000\nRoute design and tracker            650,000\nTraining and dispatch guide         400,000\nPilot support                       700,000\nFinal report and handover           300,000\nTotal                             2,400,000\n\nThe price includes applicable taxes and local travel. No recurring fees. Quote valid for 30 days from issue. Payment is 50% on acceptance (NGN 1,200,000), 30% after week 3 training (NGN 720,000) and 20% on final handover (NGN 480,000).\n\nAdditional routes require separate written agreement." },
    { original_name: "brief.txt", state: "ready", include_in_generation: true, extracted_text: "KORA PANTRY LTD\nRequest for proposal | Lagos delivery pilot\n\nWe need a six-week pilot to make delivery times more predictable.\n\nDecision\nKeep the total within NGN 2,500,000 inclusive of any applicable taxes." },
    { original_name: "notes.txt", state: "ready", include_in_generation: true, extracted_text: "Dispatch review | Four full weeks immediately before the pilot\n\nRoute     Completed    On time    Late    Late complaints\nIkeja           700        595     105                 25\nTotal         1,200        960     240                 72\n\nBaseline on-time performance is 80%. Aim for at least 92% on time. Compare rates because the baseline covers four weeks." },
  ],
};
const tbd = { kind: "tbd", currency: "NGN", items: [] };

test("Kora Pantry facts agree across intake and documents without a false conflict", () => {
  const extraction = extractFromDraft({ ...kora, commercial: tbd });
  assert.deepEqual(extraction.conflicts, []);
  assert.equal(extraction.items.length, 5);
  assert.equal(extraction.items[0]?.description, "Operational Assessment and Analysis");
  assert.equal(extraction.total_minor, "240000000");
  assert.equal(extraction.budget_minor, "250000000");
  assert.deepEqual(extraction.payment_schedule, [{ percent: 50, label: "Upon proposal acceptance" }, { percent: 30, label: "Upon completion of staff training in Week 3" }, { percent: 20, label: "Upon final project handover" }]);
  assert.equal(extraction.validity_days, 30);
  assert.equal(extraction.conditions.length, 4);
});

test("Kora Pantry prices and terms can also come from the offer document alone", () => {
  const extraction = extractFromDraft({ intake: {}, files: kora.files, commercial: tbd });
  assert.deepEqual(extraction.conflicts, []);
  assert.equal(extraction.items.length, 5);
  assert.equal(extraction.total_minor, "240000000");
  assert.deepEqual(extraction.payment_schedule.map((item) => [item.percent, item.label]), [[50, "On acceptance"], [30, "After week 3 training"], [20, "On final handover"]]);
  assert.equal(extraction.validity_days, 30);
  assert.ok(extraction.conditions.some((item) => /applicable taxes/.test(item)));
  assert.ok(extraction.conditions.some((item) => /separate written agreement/.test(item)));
});

test("an existing draft is upgraded once from saved material and keeps no internal text", () => {
  const saved = autoAppliedCommercial(tbd, extractFromDraft({ ...kora, commercial: tbd }));
  assert.ok(saved && saved.kind === "fixed");
  const before = [
    { key: "investment", body: `Currency: NGN\nEstimated pricing: ${String(kora.intake.estimated_pricing)}` },
    { key: "terms", body: "No approved organization terms are configured for this proposal. Confirm terms through the authorized human review process." },
  ];
  assert.equal(commercialSectionsStale(tbd, before), false);
  assert.equal(commercialSectionsStale(saved, before), true);
  const bodies = sectionBodiesFromDraft({ ...kora, commercial: saved });
  assert.equal(commercialSectionsStale(saved, [{ key: "investment", body: bodies.investment }, { key: "terms", body: bodies.terms }]), false);
  assert.doesNotMatch(bodies.investment + bodies.terms, /to be confirmed|configured|2,500,000|organi[sz]ation/i);
  assert.match(bodies.investment, /Total investment: NGN 2,400,000\.00/);
  assert.match(bodies.investment, /Prices include applicable taxes/);

  const investment = sectionView("investment", bodies.investment, saved);
  assert.ok(investment.type === "investment");
  assert.equal(investment.view.rows.length, 5);
  assert.equal(investment.view.total?.amount, "NGN 2,400,000.00");
  const terms = sectionView("terms", bodies.terms, saved);
  assert.ok(terms.type === "terms");
  assert.deepEqual(terms.view.milestones.map((item) => item.amount), ["NGN 1,200,000.00", "NGN 720,000.00", "NGN 480,000.00"]);
  assert.equal(terms.view.conditions.length, 4);
  assert.deepEqual(terms.view.missing, []);
  const old = sectionView("terms", before[1]!.body, saved);
  assert.ok(old.type === "terms");
  assert.deepEqual(old.view.conditions, ["This proposal is valid for 30 days."]);
  assert.equal(autoAppliedCommercial(saved as Record<string, unknown>, extractFromDraft({ ...kora, commercial: saved as Record<string, unknown> })), null, "nothing is rewritten once complete");
});

test("a saved price is never replaced, and only its missing terms are filled", () => {
  const saved = { kind: "fixed", currency: "NGN", items: [{ description: "Agreed fee", quantity: 1, unit_price_minor: "240000000" }], discount_minor: "0", tax_bps: 0 };
  const filled = autoAppliedCommercial(saved, extractFromDraft({ ...kora, commercial: saved }));
  assert.ok(filled && filled.kind === "fixed");
  assert.equal(filled.items[0]?.description, "Agreed fee");
  assert.equal(filled.payment_schedule?.length, 3);
  assert.equal(filled.validity_days, 30);
  const different = { ...saved, items: [{ description: "Agreed fee", quantity: 1, unit_price_minor: "230000000" }] };
  assert.equal(autoAppliedCommercial(different, extractFromDraft({ ...kora, commercial: different })), null);
});

test("genuine contradictions are still flagged by field", () => {
  const fields = (pricing: string, text = "", timeline = "") => extractCommercialFacts({ estimatedPricing: pricing, proposedTimeline: timeline, selectedCurrency: "NGN", evidence: text ? [{ name: "offer.txt", text }] : [] }).conflicts.map((item) => item.field);
  assert.deepEqual(fields("Total investment NGN 2,400,000", "Total price: NGN 2,600,000"), ["estimated_pricing"]);
  assert.deepEqual(fields("Total NGN 1,000\nPayment: 50% on acceptance, 50% on handover", "Payment is 40% on acceptance and 60% on handover."), ["payment_schedule"]);
  assert.deepEqual(fields("Total NGN 1,000,000\n50% on acceptance – NGN 400,000\n50% on handover – NGN 600,000"), ["payment_schedule"]);
  assert.deepEqual(fields("Total NGN 1,000\nProposal valid for 30 days", "This quote is valid for 60 days."), ["validity_days"]);
  assert.deepEqual(fields("Total NGN 1,000", "We need an eight-week pilot.", "Six weeks"), ["proposed_timeline"]);
  assert.deepEqual(fields("Total USD 1,000"), ["currency"]);
});

test("a disputed schedule does not hold back an agreed price", () => {
  const extraction = extractCommercialFacts({ estimatedPricing: "Total NGN 1,000\nPayment: 50% on acceptance, 50% on handover\nProposal valid for 30 days", selectedCurrency: "NGN", evidence: [{ name: "offer.txt", text: "Payment is 40% on acceptance and 60% on handover." }] });
  const saved = autoAppliedCommercial(tbd, extraction);
  assert.ok(saved && saved.kind === "fixed");
  assert.equal(saved.payment_schedule, undefined);
  assert.equal(saved.validity_days, 30);
});

test("budgets, instalments, discounts, tax and quantities keep their own meaning", () => {
  const read = (estimatedPricing: string) => extractCommercialFacts({ estimatedPricing, selectedCurrency: "NGN" });
  const budget = read("Client budget: NGN 2,500,000");
  assert.equal(budget.total_minor, null);
  assert.equal(budget.autoApply, false);
  assert.equal(read("Our total of NGN 2.4 million is within the client's NGN 2.5m budget").total_minor, "240000000");
  const full = read("Workshops qty 2 NGN 100,000\nBuild NGN 300,000\nDiscount NGN 100,000\nVAT 7.5% NGN 30,000\nTotal NGN 430,000");
  assert.deepEqual(full.conflicts, []);
  assert.equal(full.discount_minor, "10000000");
  assert.equal(full.tax_bps, 750);
  const instalments = read("Total NGN 1,000\nFirst instalment NGN 600\nFinal instalment NGN 400");
  assert.equal(instalments.total_minor, "100000");
  assert.deepEqual(instalments.payment_schedule.map((item) => item.percent), [60, 40]);
  assert.equal(read("Discovery NGN 400,000, design NGN 500,000. Total NGN 900,000").items.length, 2);
});

test("resolved and repeated warnings disappear while open ones stay", () => {
  const commercial = autoAppliedCommercial(tbd, extractFromDraft({ ...kora, commercial: tbd })) as Record<string, unknown>;
  const gaps = [
    { field: "approved_terms", kind: "missing", message: "No approved organization terms are configured in this draft." },
    { field: "commercial", kind: "missing", message: "The structured commercial record is marked TBD." },
    { field: "contact_name", kind: "conflict", message: "The client contact is recorded as Kora Pantry Ltd." },
    { field: "salesperson_name", kind: "unsupported", message: "The salesperson name 'Sales _Rep' appears to be a placeholder." },
    { field: "section:scope", kind: "unsupported", message: "Review unsupported numeric claim(s): 17, 99%." },
    { field: "project_scope", kind: "missing", message: "Confirm project scope." },
  ];
  const warnings = ["The offer is valid for 30 days from issue.", "These are targets.", "These are targets."];
  const intake = { ...kora.intake, company_name: "Kora Pantry Ltd", client_name: "Kora Pantry Ltd", salesperson_name: "Sales _Rep", project_scope: "Two routes" };
  const open = attentionItems({ gaps, warnings, commercial, intake, sections: [{ key: "scope", body: "Uplift of 99%" }] });
  assert.deepEqual(open.map((item) => item.id), ["gap-client_name", "gap-salesperson_name", "gap-section:scope", open[3]!.id]);
  assert.equal(open[3]!.detail, "These are targets.");
  const resolved = attentionItems({ gaps, commercial, intake: { ...intake, client_name: "Amaka Okafor", salesperson_name: "Ada Obi" }, sections: [{ key: "scope", body: "Two routes" }] });
  assert.deepEqual(resolved, []);
});

test("undecided pricing never shows AI-written amounts as the investment", () => {
  const view = sectionView("investment", "The fee is NGN 900.00", tbd);
  assert.ok(view.type === "investment");
  assert.match(view.view.notes.join(" "), /To be determined/);
});

const fixedPrice = { kind: "fixed", currency: "NGN", items: [{ description: "Pilot", quantity: 1, unit_price_minor: "240000000" }], discount_minor: "0", tax_bps: 0 };

test("each advisory warning leads to its own field or section and can be kept", () => {
  const items = attentionItems({
    gaps: [
      { field: "contact_name", kind: "conflict", message: "The client contact is recorded as the company." },
      { field: "section:scope", kind: "unsupported", message: "Review unsupported numeric claim(s): 99%." },
    ],
    warnings: ["Dispatch coverage at weekends was inferred."],
    commercial: fixedPrice,
    intake: { company_name: "Kora", client_name: "Kora", proposed_timeline: "TBD" },
    sections: [{ key: "scope", body: "Uplift of 99%" }, { key: "solution", body: "Dispatch coverage includes weekends." }],
  });
  assert.deepEqual(items.map((item) => [item.target, item.actionLabel, item.keepLabel, item.required]), [
    [{ step: 3, field: "payment_schedule" }, "Edit payment schedule", "Keep as is", false],
    [{ step: 3, field: "validity_days" }, "Edit validity", "Keep as is", false],
    [{ step: 1, field: "client_name" }, "Edit client contact", "Keep as is", false],
    [{ section: "scope" }, "View section", "Looks good", false],
    [{ section: "solution" }, "View section", "Looks good", false],
  ]);
  for (const item of items) assert.match(item.id, /^[A-Za-z0-9_:-]{1,120}$/);
});

test("a kept warning stays hidden until its content changes", () => {
  const read = (body: string, name = "Sales _Rep") => attentionItems({
    gaps: [{ field: "salesperson_name", kind: "unsupported", message: "The name 'Sales _Rep' appears to be a placeholder." }],
    warnings: ["Dispatch coverage at weekends was inferred."], commercial: { ...fixedPrice, payment_schedule: [{ percent: 100, label: "Full" }], validity_days: 30 },
    intake: { salesperson_name: name, proposed_timeline: "6 weeks" }, sections: [{ key: "solution", body }],
  });
  const first = read("Dispatch coverage includes weekends.");
  const kept = Object.fromEntries(first.map((item) => [item.id, item.fingerprint]));
  assert.equal(first.length, 2);
  for (const item of first) assert.match(item.fingerprint, /^[0-9a-f]{14}$/);
  assert.deepEqual(openAttentionItems(read("Dispatch coverage includes weekends."), kept), []);
  assert.deepEqual(openAttentionItems(read("Dispatch coverage includes weekends and holidays."), kept).map((item) => item.target), [{ section: "solution" }]);
  assert.equal(read("Dispatch coverage includes weekends.", "Ada Obi").length, 1, "a corrected name clears its warning");
});

test("missing required details and price discrepancies cannot be kept", () => {
  const items = attentionItems({
    gaps: [{ field: "project_scope", kind: "missing", message: "Confirm project scope." }],
    commercial: fixedPrice, intake: { estimated_pricing: "Total NGN 3,000,000", proposed_timeline: "" },
  });
  const required = items.filter((item) => item.required);
  assert.deepEqual(required.map((item) => item.target), [{ step: 3, field: "estimated_pricing" }, { step: 3, field: "proposed_timeline" }, { step: 2, field: "project_scope" }]);
  const kept = Object.fromEntries(items.map((item) => [item.id, item.fingerprint]));
  assert.deepEqual(openAttentionItems(items, kept), required);
  const corrected = attentionItems({ commercial: fixedPrice, intake: { estimated_pricing: "Total NGN 2,400,000", proposed_timeline: "6 weeks" } });
  assert.equal(corrected.some((item) => item.required), false);
  const conflicting = attentionItems({ commercial: { kind: "tbd", currency: "NGN" }, intake: { proposed_timeline: "6 weeks" }, extractionConflicts: [{ field: "estimated_pricing", message: "Two totals were found." }, { field: "validity_days", message: "Two periods were found." }] });
  assert.deepEqual(conflicting.map((item) => item.required), [true, false]);
});

test("warnings the generated wording already covers are not shown", () => {
  const read = (body: string, warnings: string[], gaps: { field: string; kind: string; message: string }[] = []) => attentionItems({ warnings, gaps, commercial: { ...fixedPrice, payment_schedule: [{ percent: 100, label: "Full" }], validity_days: 30 }, intake: { proposed_timeline: "TBD" }, sections: [{ key: "objectives", body }] }).length;
  const targets = "The on-time and complaint figures are pilot targets, not guarantees.";
  assert.equal(read("The pilot targets an on-time rate of 92% and fewer complaints.", [targets]), 0);
  assert.equal(read("We guarantee an on-time rate of 92% against pilot targets.", [targets]), 1);
  assert.equal(read("On-time delivery will reach 92%.", [targets]), 1);
  const vehicles = { field: "fleet", kind: "missing", message: "Confirm the number of delivery vehicles." };
  assert.equal(read("The number of delivery vehicles is to be confirmed.", [], [vehicles]), 0);
  assert.equal(read("Twelve delivery vehicles will be used.", [], [vehicles]), 1);
  assert.equal(read("The number of delivery vehicles is to be confirmed.", [], [{ ...vehicles, kind: "conflict" }]), 1);
});
