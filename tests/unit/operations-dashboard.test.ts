import assert from "node:assert/strict";
import test from "node:test";
import { auditActionLabel, availabilityLabel, buildStatusIndicators, countNoun, deliveryEventLabel, formatUsdFromMicros, jobLimitLabel, remainingMicros, usagePercent, usageStateLabel } from "../../src/lib/operations/overview";

test("operations currency is formatted to two decimal places from micros", () => {
  assert.equal(formatUsdFromMicros("0"), "$0.00");
  assert.equal(formatUsdFromMicros("150000"), "$0.15");
  assert.equal(formatUsdFromMicros("5000000"), "$5.00");
  assert.equal(formatUsdFromMicros(1234567), "$1.23");
});

test("remaining balance subtracts spend and reservations from the monthly cap", () => {
  assert.equal(remainingMicros("5000000", "1250000", "250000"), BigInt(3500000));
  assert.equal(formatUsdFromMicros(remainingMicros("5000000", "1250000", "250000")), "$3.50");
  assert.equal(usagePercent("5000000", "1250000", "250000"), 30);
});

test("availability and service indicators use business language", () => {
  assert.equal(availabilityLabel(true, true, "anthropic").value, "Available");
  assert.equal(availabilityLabel(false, true, "anthropic").value, "Paused");
  const indicators = buildStatusIndicators({
    aiEnabled: true,
    generationStates: { failed: 1 },
    fileStates: { ready: 2 },
    pdfStates: { succeeded: 1 },
    deliveryStates: {},
    emailEnabled: false,
  });
  assert.equal(indicators[0]?.status, "Needs attention");
  assert.equal(indicators[3]?.status, "Turned off");
});

test("advanced details labels use plain English and correct plurals", () => {
  assert.equal(countNoun(1, "record"), "1 record");
  assert.equal(countNoun(2, "record"), "2 records");
  assert.equal(countNoun("1", "event"), "1 event");
  assert.equal(jobLimitLabel(1), "1 job");
  assert.equal(jobLimitLabel(2), "2 jobs");
  assert.equal(usageStateLabel("in_flight"), "In progress");
  assert.equal(usageStateLabel("synthetic"), "Sample only");
  assert.equal(deliveryEventLabel("provider_accepted"), "Email accepted for sending");
  assert.equal(auditActionLabel("proposal.submitted"), "Proposal submitted");
});
