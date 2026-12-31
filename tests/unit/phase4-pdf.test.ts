import test from "node:test";
import assert from "node:assert/strict";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { renderApprovedProposalPdf } from "../../src/lib/pdf/render-approved-proposal";

const sectionKeys = ["executive_summary", "objectives", "solution", "scope", "deliverables", "timeline", "investment", "assumptions", "terms", "next_steps"];
const baseSnapshot = {
  schemaVersion: "proposal-approval-v1",
  organization: { id: "a28bb8c6-2d01-4f44-9b63-bbd52ff07d28", displayName: "Synthetic Studio", defaultCurrency: "USD", branding: { organizationName: "Synthetic Studio", primaryColor: "#14324a", accentColor: "#187e83" } },
  proposal: { id: "11f6f2cb-b013-423c-8ae2-7df0d2580f74", title: "Synthetic workflow proposal", versionId: "1a2e8c4d-1723-48fa-a7a4-d3016d20db6e", versionNo: 1, revision: 10 },
  client: { companyName: "Synthetic Northwind", contactName: "Synthetic Contact", industry: "Synthetic services" },
  recipient: { deliveryMode: "export_only", email: null, emailConfirmed: false },
  salesperson: { userId: "a2872f9b-d8c7-4506-96cb-b1667dd3d2c1", displayName: "Synthetic Owner" },
  facts: { proposedTimeline: "TBD", timelineConfirmed: false, clientNeedsSummary: "Reduce repeated intake handling." },
  commercial: { kind: "fixed", currency: "USD", items: [{ description: "Synthetic review", quantity: 2, unit_price_minor: "12500" }], discount_minor: "0", tax_bps: 0, subtotal_minor: "25000", tax_minor: "0", total_minor: "25000" },
  sections: sectionKeys.map((key) => ({ key, body: key === "investment" ? "Unsupported narrative amount: USD 900.00" : `Synthetic ${key.replaceAll("_", " ")} content derived from approved inputs. This document is for validation only.${key === "executive_summary" ? " Café — résumé • naïve." : ""}` })),
  sources: [{ fileName: "synthetic-private-source.txt", mimeType: "text/plain", sha256: "a".repeat(64) }],
  documentGaps: [{ field: "proposed_timeline", severity: "needs_confirmation", message: "Internal review gap that must not be rendered as client text." }],
  documentWarnings: ["Synthetic internal warning must not be rendered."],
  submittedAtUtc: "2026-12-31T10:00:00.000Z",
};
const snapshotHash = "b".repeat(64);
const approval = { approvedAt: "2026-12-31T15:30:00.000Z", approvedBy: "Synthetic Independent Reviewer" };

async function extract(pdf: Buffer) {
  const document = await getDocument({ data: new Uint8Array(pdf), disableFontFace: true, useSystemFonts: false }).promise;
  const pages: string[] = [];
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => "str" in item ? item.str : "").join(" "));
  }
  return { count: pages.length, text: pages.join("\n") };
}

test("approved PDF is deterministic, extractable, canonical and excludes internal source/gap metadata", async () => {
  const first = await renderApprovedProposalPdf(baseSnapshot, snapshotHash, approval);
  const second = await renderApprovedProposalPdf(baseSnapshot, snapshotHash, approval);
  assert.deepEqual(first, second, "same frozen snapshot and template produce exactly the same PDF bytes for safe retry");
  const parsed = await extract(first);
  assert.ok(first.subarray(0, 5).equals(Buffer.from("%PDF-")));
  assert.match(parsed.text, /Synthetic workflow proposal/);
  assert.match(parsed.text, /Approved 2026-12-31/);
  assert.match(parsed.text, /Synthetic Independent Reviewer/);
  assert.match(parsed.text, /Synthetic executive summary content/);
  assert.match(parsed.text, /Café — résumé • naïve/);
  assert.match(parsed.text, /Verified proposal fee: USD 250\.00/);
  assert.match(parsed.text, /Tax treatment: not configured; confirm if applicable/);
  assert.match(parsed.text, /Total before any unconfigured tax: USD 250\.00/);
  assert.doesNotMatch(parsed.text, /USD 900\.00/, "AI-written investment prose does not replace canonical commercial data");
  assert.doesNotMatch(parsed.text, /synthetic-private-source\.txt|Internal review gap|Synthetic internal warning/);
});

test("range and TBD canonical pricing render without fabricated amounts", async () => {
  const range = await renderApprovedProposalPdf({ ...baseSnapshot, commercial: { kind: "range", currency: "NGN", minimum_minor: "1000000", maximum_minor: "2500000" } }, snapshotHash, approval);
  const rangeText = (await extract(range)).text;
  assert.match(rangeText, /Verified proposal range: NGN 10,000\.00 to NGN 25,000\.00/);
  assert.match(rangeText, /Tax treatment: not configured; confirm if applicable/);
  const tbd = await renderApprovedProposalPdf({ ...baseSnapshot, commercial: { kind: "tbd", currency: "USD", items: [] } }, snapshotHash, approval);
  const tbdText = (await extract(tbd)).text;
  assert.match(tbdText, /Pricing type: To be determined/);
  assert.match(tbdText, /No amount has been verified/);
  assert.doesNotMatch(tbdText, /Verified proposal fee:/);
});

test("long untrusted narrative wraps across valid pages without creating active markup", async () => {
  const longText = ("Synthetic long narrative includes plain literal text, angle brackets <tag>, and a harmless URL string. ").repeat(100);
  const snapshot = { ...baseSnapshot, sections: sectionKeys.map((key) => ({ key, body: key === "investment" ? "" : `${key}: ${longText}` })) };
  const pdf = await renderApprovedProposalPdf(snapshot, snapshotHash, approval);
  const parsed = await extract(pdf);
  assert.ok(parsed.count >= 2, "long content is paginated");
  assert.match(parsed.text, /<tag>/);
  assert.match(parsed.text, /Next steps/);
  assert.match(parsed.text, /Approved snapshot SHA-256/);
});

test("invalid, duplicate or incomplete frozen content fails before any PDF can be returned", async () => {
  await assert.rejects(renderApprovedProposalPdf({ ...baseSnapshot, sections: baseSnapshot.sections.slice(0, 9) }, snapshotHash, approval), /template contract/);
  const duplicate = [...baseSnapshot.sections]; duplicate[9] = { ...duplicate[0] };
  await assert.rejects(renderApprovedProposalPdf({ ...baseSnapshot, sections: duplicate }, snapshotHash, approval), /duplicate or missing/);
  await assert.rejects(renderApprovedProposalPdf(baseSnapshot, "not-a-hash", approval), /hash is invalid/);
  await assert.rejects(renderApprovedProposalPdf(baseSnapshot, snapshotHash, { approvedAt: "bad date", approvedBy: "" }), /approval metadata is invalid|Approval timestamp is invalid/);
});
