import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { extractSupportingText, ExtractionError } from "../../src/lib/files/extract";
import { clientUploadIssue, formatFileSize, NO_READABLE_TEXT_MESSAGE, occupyingAttachmentCount, selectedGenerationCount } from "../../src/lib/files/limits";

const fixture = (...parts: string[]) => join(process.cwd(), "tests", "fixtures", "meridian-supporting", ...parts);

test("Meridian PDF, DOCX, TXT and MD extracts contain the expected references", async () => {
  const pdf = await extractSupportingText(readFileSync(fixture("primary", "01_Meridian_Distribution_Requirements.pdf")), "application/pdf");
  const docx = await extractSupportingText(readFileSync(fixture("primary", "03_Meridian_Service_And_Reporting.docx")), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  const txt = await extractSupportingText(readFileSync(fixture("primary", "04_Meridian_Discovery_Notes.txt")), "text/plain");
  const md = await extractSupportingText(readFileSync(fixture("primary", "05_Meridian_Proposal_Assumptions.md")), "text/markdown");
  assert.match(pdf, /MF-ROUTES-01/);
  assert.match(docx, /MF-SERVICE-03/);
  assert.match(txt, /MF-DISCOVERY-04/);
  assert.match(md, /MF-ASSUMPTIONS-05/);
});

test("image-only and whitespace-only files never become generation context", async () => {
  await assert.rejects(() => extractSupportingText(readFileSync(fixture("primary", "02_Meridian_Scanned_Warehouse_Notes.pdf")), "application/pdf"), (error: unknown) => error instanceof ExtractionError && error.message === NO_READABLE_TEXT_MESSAGE);
  await assert.rejects(() => extractSupportingText(readFileSync(fixture("edge-cases", "08_Whitespace_Only.txt")), "text/plain"), (error: unknown) => error instanceof ExtractionError && error.message === NO_READABLE_TEXT_MESSAGE);
});

test("client upload limits reject unsupported, oversized and sixth files", () => {
  assert.equal(clientUploadIssue({ name: "07_Unsupported_Route_List.csv", size: 68, type: "text/csv" }, 0), "Only PDF, DOCX, TXT and Markdown files are accepted.");
  assert.equal(clientUploadIssue({ name: "09_Over_10MB.txt", size: 10 * 1024 * 1024 + 1, type: "text/plain" }, 0), "Each supporting file must be 10 MB or smaller.");
  assert.equal(clientUploadIssue({ name: "06_Extra_Shipment_Note.txt", size: 155, type: "text/plain" }, 5), "This draft already has 5 supporting files. Remove a file before adding another.");
  assert.equal(clientUploadIssue({ name: "04_Meridian_Discovery_Notes.txt", size: 700, type: "" }, 0), null);
  assert.equal(formatFileSize(2562), "2.5 KB");
  assert.equal(occupyingAttachmentCount([{ state: "ready" }, { state: "failed" }, { state: "reserved" }]), 2);
  assert.equal(selectedGenerationCount([{ state: "ready", include_in_generation: true }, { state: "ready", include_in_generation: false }, { state: "failed", include_in_generation: false }]), 1);
});

test("supporting material UI exposes inclusion, counts and editing guidance", () => {
  const wizard = readFileSync(new URL("../../src/app/[workspace]/proposals/[proposalId]/intake-wizard.tsx", import.meta.url), "utf8");
  const route = readFileSync(new URL("../../src/app/api/organizations/[orgId]/proposals/[proposalId]/files/route.ts", import.meta.url), "utf8");
  assert.match(wizard, /Supporting material \(optional\)/);
  assert.match(wizard, /of 5 files/);
  assert.match(wizard, /selected for proposal generation/);
  assert.match(wizard, /Start editing to upload, include, retry or remove supporting files/);
  assert.match(wizard, /type="checkbox"/);
  assert.match(wizard, /multiple/);
  assert.match(route, /extractSupportingText/);
  assert.doesNotMatch(route, /upload was removed/);
  const extract = readFileSync(new URL("../../src/lib/files/extract.ts", import.meta.url), "utf8");
  assert.match(extract, /pdfjs-dist\/legacy\/build\/pdf\.worker\.mjs/);
  assert.match(extract, /globalThis/);
  assert.doesNotMatch(extract, /require\.resolve\("pdfjs-dist\/package\.json"\)/);
});
