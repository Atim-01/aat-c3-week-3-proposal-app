import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { keyFigures } from "../../src/lib/pdf/key-figures";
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
  const pages: Array<{ text: string; items: Array<{ str: string; transform: number[]; width: number; height: number }>; width: number; height: number; graphicsStateBalanced: boolean }> = [];
  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();
    const items = content.items.flatMap((item) => "str" in item
      ? [{ str: item.str, transform: item.transform, width: item.width, height: item.height }]
      : []);
    const operators = await page.getOperatorList();
    let graphicsDepth = 0;
    let minGraphicsDepth = 0;
    for (const operator of operators.fnArray) {
      if (operator === OPS.save) graphicsDepth++;
      if (operator === OPS.restore) {
        graphicsDepth--;
        minGraphicsDepth = Math.min(minGraphicsDepth, graphicsDepth);
      }
    }
    pages.push({
      text: items.map((item) => item.str).join(" "),
      items,
      width: page.view[2],
      height: page.view[3],
      graphicsStateBalanced: minGraphicsDepth === 0 && graphicsDepth === 0,
    });
  }
  return { count: pages.length, text: pages.map((page) => page.text).join("\n"), pages };
}

test("approved PDF is deterministic, extractable, canonical and excludes internal source/gap metadata", async () => {
  const first = await renderApprovedProposalPdf(baseSnapshot, snapshotHash, approval);
  const second = await renderApprovedProposalPdf(baseSnapshot, snapshotHash, approval);
  assert.deepEqual(first, second, "same frozen snapshot and template produce exactly the same PDF bytes for safe retry");
  const parsed = await extract(first);
  assert.ok(first.subarray(0, 5).equals(Buffer.from("%PDF-")));
  assert.match(parsed.text, /Synthetic workflow proposal/);
  assert.match(parsed.text, /Approved\s+31 December 2026/);
  assert.match(parsed.text, /Synthetic Independent Reviewer/);
  assert.match(parsed.text, /Synthetic executive summary content/);
  assert.match(parsed.text, /Café — résumé • naïve/);
  assert.match(parsed.text, /Total investment\s+USD 250\.00/);
  assert.match(parsed.text, /Tax treatment: to be confirmed/);
  assert.match(parsed.text, /Synthetic review\s+USD 250\.00\s+2 × USD 125\.00/);
  assert.doesNotMatch(parsed.text, /USD 900\.00/, "AI-written investment prose does not replace canonical commercial data");
  assert.doesNotMatch(parsed.text, /synthetic-private-source\.txt|Internal review gap|Synthetic internal warning/);
});

test("range and TBD canonical pricing render without fabricated amounts", async () => {
  const range = await renderApprovedProposalPdf({ ...baseSnapshot, commercial: { kind: "range", currency: "NGN", minimum_minor: "1000000", maximum_minor: "2500000" } }, snapshotHash, approval);
  const rangeText = (await extract(range)).text;
  assert.match(rangeText, /Estimated investment range\s+NGN 10,000\.00 to NGN 25,000\.00/);
  assert.match(rangeText, /Tax treatment: to be confirmed/);
  const tbd = await renderApprovedProposalPdf({ ...baseSnapshot, commercial: { kind: "tbd", currency: "USD", items: [] } }, snapshotHash, approval);
  const tbdText = (await extract(tbd)).text;
  assert.match(tbdText, /Investment: To be determined/);
  assert.match(tbdText, /No amount has been confirmed/);
  assert.doesNotMatch(tbdText, /Total investment|USD 900/);
});

test("email-enabled approved snapshot renders the same PDF without exposing recipient or email body", async () => {
  const snapshot = {
    ...baseSnapshot,
    recipient: { deliveryMode: "email", email: "contact@example.test", emailConfirmed: true },
    email: { subject: "Synthetic private subject", body: "Synthetic private email body must not appear in the PDF.", bodyFormat: "text/plain" },
  };
  const parsed = await extract(await renderApprovedProposalPdf(snapshot, snapshotHash, approval));
  assert.match(parsed.text, /Synthetic workflow proposal/);
  assert.doesNotMatch(parsed.text, /contact@example\.test|Synthetic private subject|Synthetic private email body/);
});

test("long untrusted narrative wraps across valid pages without creating active markup", async () => {
  const longText = ("Synthetic long narrative includes plain literal text, angle brackets <tag>, and a harmless URL string. ").repeat(100);
  const snapshot = { ...baseSnapshot, sections: sectionKeys.map((key) => ({ key, body: key === "investment" ? "" : `${key}: ${longText}` })) };
  const pdf = await renderApprovedProposalPdf(snapshot, snapshotHash, approval);
  const parsed = await extract(pdf);
  assert.ok(parsed.count >= 2, "long content is paginated");
  assert.match(parsed.text, /<tag>/);
  assert.match(parsed.text, /Next steps/);
  assert.doesNotMatch(parsed.text, /SHA-256|b{64}/);
});

test("every content page has the brand, client, version and page number, and no technical reference", async () => {
  const repeated = "Verified synthetic scope remains bounded, client-facing, and grounded in the approved snapshot. ".repeat(5);
  const pdf = await renderApprovedProposalPdf({ ...baseSnapshot, sections: sectionKeys.map((key) => ({ key, body: key === "investment" ? "" : `${key}: ${repeated}` })) }, snapshotHash, approval);
  const parsed = await extract(pdf);
  if (process.env.PHASE5_PDF_SAMPLE_OUTPUT) await writeFile(process.env.PHASE5_PDF_SAMPLE_OUTPUT, pdf, { flag: "wx" });
  assert.doesNotMatch(parsed.pages[0]!.text, / of \d+$/, "the cover has no page number");
  for (const [index, page] of parsed.pages.entries()) {
    assert.ok(page.graphicsStateBalanced);
    if (!index) continue;
    const footer = page.items.find((item) => item.str === "Synthetic Northwind, Version 1");
    const number = page.items.find((item) => item.str === `${index + 1} of ${parsed.count}`);
    assert.ok(footer && number, `footer is present on page ${index + 1}`);
    assert.ok(Math.abs(footer.transform[4]! - 56.69) < 1);
    assert.ok(Math.abs(number.transform[4]! + number.width - 538.58) < 1);
    assert.ok(page.items.some((item) => item.str === "Synthetic Studio"));
  }
  const source = pdf.toString("latin1");
  assert.ok(!source.includes(snapshotHash) && !parsed.text.includes(baseSnapshot.proposal.id));
  assert.ok(source.includes("/FontFile2") && source.includes("/ToUnicode"));
});

const squash = (text: string) => text.replace(/\s+/g, "");

test("approved wording survives layout exactly, in order, without clipping or overlap", async () => {
  const bodies: Record<string, string> = {
    executive_summary: "Over four weeks, 240 of 1,200 deliveries arrived late.\n\nOur targets are to raise on-time delivery from 80% to at least 92% and reduce the complaint rate by 25%.",
    objectives: "The pilot has the following objectives:\n\n1. Improve efficient staff workflow.\n2. Keep the fee at ₦2,400,000 for Oluwaṣeun.\n\nProgress is reviewed weekly.",
    solution: `Assessment: we will review the office.\n\nTraining: we will train ${"all affected staff carefully ".repeat(120).trim()}.`,
    deliverables: Array.from({ length: 60 }, (_, index) => `${index + 1}. Deliverable number ${index + 1} ${"with detail ".repeat(index % 9)}`.trim()).join("\n"),
  };
  const snapshot = { ...baseSnapshot, sections: baseSnapshot.sections.map((section) => ({ ...section, body: bodies[section.key] ?? section.body })) };
  const parsed = await extract(await renderApprovedProposalPdf(snapshot, snapshotHash, approval));
  const column = squash(parsed.pages.slice(1).flatMap((page) => page.items.filter((item) => item.transform[4]! > 175 && item.transform[5]! > 60)).map((item) => item.str).join(" "));
  for (const key of ["executive_summary", "objectives", "solution", "deliverables"]) {
    for (const line of bodies[key]!.split(/\n+/)) assert.ok(column.includes(squash(line.replace(/^(\d+)\. /, "$1 "))), `${key} keeps: ${line.slice(0, 60)}`);
  }
  for (const page of parsed.pages) {
    for (const item of page.items.filter((entry) => entry.str.trim())) {
      assert.ok(item.transform[4]! >= 56 && item.transform[4]! + item.width <= 539.5, `inside the margins: ${item.str}`);
      assert.ok(item.transform[5]! > 30 && item.transform[5]! < 812);
      const clash = page.items.find((other) => other !== item && other.str.trim() && Math.abs(other.transform[5]! - item.transform[5]!) < 7 && other.transform[4]! < item.transform[4]! + item.width - 1 && item.transform[4]! < other.transform[4]! + other.width - 1);
      assert.ok(!clash, `no overlap: ${item.str} / ${clash?.str}`);
    }
  }
});

test("a long price table repeats its header and keeps the total with the last items", async () => {
  const items = Array.from({ length: 45 }, (_, index) => ({ description: `Package ${index + 1}`, quantity: 1, unit_price_minor: "10000" }));
  const parsed = await extract(await renderApprovedProposalPdf({ ...baseSnapshot, commercial: { kind: "fixed", currency: "USD", items, discount_minor: "0", tax_bps: 0 } }, snapshotHash, approval));
  const pages = parsed.pages.filter((page) => /Package \d+/.test(page.text));
  assert.ok(pages.length >= 2);
  for (const page of pages) assert.match(page.text, /Item\s+Amount/);
  assert.match(pages.at(-1)!.text, /Package 45\s+USD 100\.00\s+Total investment\s+USD 4,500\.00/);
});

test("key figures come only from approved statements", () => {
  assert.deepEqual(keyFigures("Over four weeks, 240 of 1,200 deliveries arrived late.\n\nOur targets are to raise on-time delivery from 80% to at least 92% and reduce the complaint rate by 25%, from 6 to 4.5. These are targets, not guarantees.", ""), [
    { value: "240", label: "of 1,200 deliveries arrived late" },
    { value: "92%", label: "Minimum target for on-time delivery, up from 80%" },
    { value: "25%", label: "Target reduction in the complaint rate" },
  ]);
  assert.deepEqual(keyFigures("960 of 1,200 deliveries were on time (80%). Yaba had 365 of 500 deliveries on time, compared with 595 of 700 in Ikeja. The targets are at least 92% on-time delivery and fewer complaints.", "Project duration: Six weeks from acceptance."), [
    { value: "960", label: "of 1,200 deliveries were on time" },
    { value: "92%", label: "Minimum target for on-time delivery" },
    { value: "Six weeks", label: "Project duration" },
  ]);
  assert.deepEqual(keyFigures("We could reduce costs by 40%. Costs may not fall by 10%.", "Project duration: 4 to 6 weeks"), []);
  assert.deepEqual(keyFigures("We reduce costs by 40%.", "TBD"), [], "a percentage is not presented as a target unless the text calls it one");
});

test("the cover falls back to the default colour and uses the workspace colour when it is valid", async () => {
  const cover = async (branding: Record<string, unknown>) => (await renderApprovedProposalPdf({ ...baseSnapshot, organization: { ...baseSnapshot.organization, branding } }, snapshotHash, approval)).toString("latin1");
  const standard = await cover({ primaryColor: "#14324a" });
  assert.equal(await cover({}), standard);
  assert.equal(await cover({ primaryColor: "red" }), standard);
  assert.notEqual(await cover({ primaryColor: "#693DB2" }), standard);
});

test("invalid, duplicate or incomplete frozen content fails before any PDF can be returned", async () => {
  await assert.rejects(renderApprovedProposalPdf({ ...baseSnapshot, sections: baseSnapshot.sections.slice(0, 9) }, snapshotHash, approval), /template contract/);
  const duplicate = [...baseSnapshot.sections]; duplicate[9] = { ...duplicate[0] };
  await assert.rejects(renderApprovedProposalPdf({ ...baseSnapshot, sections: duplicate }, snapshotHash, approval), /duplicate or missing/);
  await assert.rejects(renderApprovedProposalPdf(baseSnapshot, "not-a-hash", approval), /hash is invalid/);
  await assert.rejects(renderApprovedProposalPdf(baseSnapshot, snapshotHash, { approvedAt: "bad date", approvedBy: "" }), /approval metadata is invalid|Approval timestamp is invalid/);
});
