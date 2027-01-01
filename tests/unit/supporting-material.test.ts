import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { extractSupportingText, ExtractionError } from "../../src/lib/files/extract";
import { clientUploadIssue, formatFileSize, NO_READABLE_TEXT_MESSAGE, occupyingAttachmentCount, selectedGenerationCount } from "../../src/lib/files/limits";
import { classifyUploadIssue } from "../../src/lib/files/upload-issues";
import { editorSourcesPanel, includedReadySources } from "../../src/lib/files/sources";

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
  assert.equal(clientUploadIssue({ name: "07_Unsupported_Route_List.csv", size: 68, type: "text/csv" }, 0), "Unsupported file format.");
  assert.equal(clientUploadIssue({ name: "09_Over_10MB.txt", size: 10 * 1024 * 1024 + 1, type: "text/plain" }, 0), "File exceeds 10 MB.");
  assert.equal(clientUploadIssue({ name: "06_Extra_Shipment_Note.txt", size: 155, type: "text/plain" }, 5), "Maximum five attachments reached.");
  assert.equal(clientUploadIssue({ name: "04_Meridian_Discovery_Notes.txt", size: 700, type: "" }, 0), null);
  assert.equal(clientUploadIssue({ name: "09_Over_10MB.txt", size: 10 * 1024 * 1024 + 1, type: "text/plain" }, 5), "File exceeds 10 MB.");
  assert.equal(clientUploadIssue({ name: "07_Unsupported_Route_List.csv", size: 68, type: "text/csv" }, 5), "Unsupported file format.");
  assert.equal(clientUploadIssue({ name: "04_Meridian_Discovery_Notes.txt", size: 700, type: "text/plain" }, 5, true), "Duplicate file.");
  assert.equal(classifyUploadIssue({ name: "09_Over_10MB.txt", size: 10 * 1024 * 1024 + 1, type: "text/plain" }, { currentCount: 5 })?.kind, "size");
  assert.equal(formatFileSize(2562), "2.5 KB");
  assert.equal(occupyingAttachmentCount([{ state: "ready" }, { state: "failed" }, { state: "reserved" }]), 2);
  assert.equal(selectedGenerationCount([{ state: "ready", include_in_generation: true }, { state: "ready", include_in_generation: false }, { state: "failed", include_in_generation: false }]), 1);
});

test("editor sources show only included ready documents and generation snapshots", () => {
  const files = [
    { id: "ready-1", original_name: "brief.txt", state: "ready", include_in_generation: true, sha256: "a".repeat(64) },
    { id: "ready-2", original_name: "brief-copy.txt", state: "ready", include_in_generation: true, sha256: "a".repeat(64) },
    { id: "unchecked-default", original_name: "legacy.txt", state: "ready" },
    { id: "excluded", original_name: "notes.md", state: "ready", include_in_generation: false },
    { id: "failed", original_name: "scan.pdf", state: "failed", include_in_generation: false },
    { id: "processing", original_name: "draft.docx", state: "reserved", include_in_generation: false },
  ];
  assert.deepEqual(includedReadySources(files).map((file) => file.id), ["ready-1"]);
  assert.deepEqual(editorSourcesPanel(files, []).map((file) => file.name), ["brief.txt"]);
  assert.deepEqual(editorSourcesPanel(files, [{ state: "pending", evidence_sources: [{ id: "ready-1", name: "brief.txt" }] }]).map((file) => file.id), ["ready-1"]);
  assert.deepEqual(editorSourcesPanel(files, [{ state: "accepted", evidence_sources: [] }]), []);
});

test("supporting material UI exposes inclusion, counts and editing guidance", () => {
  const wizard = readFileSync(new URL("../../src/app/[workspace]/proposals/[proposalId]/intake-wizard.tsx", import.meta.url), "utf8");
  const route = readFileSync(new URL("../../src/app/api/organizations/[orgId]/proposals/[proposalId]/files/route.ts", import.meta.url), "utf8");
  assert.match(wizard, /Supporting material \(optional\)/);
  assert.match(wizard, /of 5 files/);
  assert.match(wizard, /selected for proposal generation/);
  assert.doesNotMatch(wizard, /Start editing to upload, include, retry or remove supporting files/);
  assert.match(wizard, /UploadErrorModal/);
  assert.match(wizard, /type="checkbox"/);
  assert.match(wizard, /multiple/);
  assert.match(route, /extractSupportingText/);
  assert.match(route, /Duplicate file/);
  assert.match(route, /File exceeds 10 MB/);
  assert.doesNotMatch(route, /upload was removed/);
  const panel = readFileSync(new URL("../../src/app/[workspace]/proposals/[proposalId]/generation-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /No supporting documents included/);
  assert.match(panel, /editorSourcesPanel/);
  const editor = readFileSync(new URL("../../src/app/[workspace]/proposals/[proposalId]/editor.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(editor, /Start editing/);
  assert.doesNotMatch(editor, /Take over editing/);
  assert.match(editor, /acquireExclusive/);
  const extract = readFileSync(new URL("../../src/lib/files/extract.ts", import.meta.url), "utf8");
  assert.match(extract, /pdfjs-dist\/legacy\/build\/pdf\.worker\.mjs/);
  assert.match(extract, /globalThis/);
  assert.doesNotMatch(extract, /require\.resolve\("pdfjs-dist\/package\.json"\)/);
});
