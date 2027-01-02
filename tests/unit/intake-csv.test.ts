import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { csvImportUsesAi, csvTemplate, parseCsvText, previewCsv } from "../../src/lib/intake/csv";
import { GOOGLE_FORM_HEADERS, INTAKE_FIELD_KEYS } from "../../src/lib/intake/fields";
import { collectCommercialIssues, collectIntakeIssues, defaultCommercial, validateDraftPayload } from "../../src/lib/intake/validate";

const clients = [{ id: "11111111-1111-4111-8111-111111111111", company_name: "Example Company", contact_name: "Taylor Example", contact_email: "orders@example.com" }];

test("CSV import never uses an AI provider", () => {
  assert.equal(csvImportUsesAi(), false);
  const route = readFileSync(new URL("../../src/app/api/organizations/[orgId]/intake/csv/route.ts", import.meta.url), "utf8");
  assert.doesNotMatch(route, /anthropic|claude|generateProposal|AI_PROVIDER/i);
  assert.match(route, /provider: "none"/);
});

test("Google Forms CSV mapping handles quoted commas, multiline text and metadata columns", () => {
  const csv = [
    "Timestamp,Email Address,Client Name,Client Email,Company Name,Date of Call,Salesperson Name,Summary of Client's Needs,Project Scope,Goals and Objectives,Recommended Services or Deliverables,Proposed Timeline,Estimated Pricing",
    '01/01/2027 09:00:00,forms@example.com,"Taylor, Example",orders@example.com,Example Company,12/20/2026,,"Needs intake, routing and review.","Capture requests\nand route exceptions.",Reduce manual entry.,Workflow build.,4 weeks,Pricing to be confirmed',
  ].join("\n");
  const parsed = parseCsvText(csv);
  assert.equal(parsed.errors.length, 0);
  const preview = previewCsv(csv, clients);
  assert.equal(preview.unknownHeaders.length, 0);
  assert.deepEqual(preview.ignoredMetadata.sort(), ["Email Address", "Timestamp"]);
  assert.equal(preview.rows.length, 1);
  assert.equal(preview.rows[0].intake.client_name, "Taylor, Example");
  assert.equal(preview.rows[0].intake.project_scope, "Capture requests\nand route exceptions.");
  assert.equal(preview.rows[0].intake.date_of_call, "2026-12-20");
  assert.equal(preview.rows[0].clientMatch?.company_name, "Example Company");
  assert.equal(preview.rows[0].commercialConfirmed, false);
  assert.equal((preview.rows[0].commercial as { kind: string }).kind, "tbd");
});

test("unknown headers, invalid dates and invalid currency are rejected", () => {
  const csv = [
    `${GOOGLE_FORM_HEADERS.company_name},Secret Notes,Date of Call,pricing_kind,currency,unit_price`,
    "Example Company,do not import,32/40/2026,fixed,ZZZ,12.345",
  ].join("\n");
  const preview = previewCsv(csv, clients);
  assert.ok(preview.unknownHeaders.includes("Secret Notes"));
  assert.ok(preview.rows[0].issues.some((issue) => issue.field === "csv" || issue.field === "date_of_call" || issue.field === "currency" || issue.field === "unit_price" || issue.field === "commercial"));
});

test("unverified commercial amounts stay TBD and manual validation matches import validation", () => {
  const csv = [
    `${INTAKE_FIELD_KEYS.map((key) => GOOGLE_FORM_HEADERS[key]).join(",")},unit_price`,
    "Taylor Example,orders@example.com,Example Company,2026-12-20,,Need,Scope,Goals,Services,4 weeks,About 2000,2500",
  ].join("\n");
  const preview = previewCsv(csv, clients);
  assert.equal(preview.rows[0].commercialConfirmed, false);
  assert.equal((preview.rows[0].commercial as { kind: string }).kind, "tbd");
  const imported = validateDraftPayload(preview.rows[0].intake, preview.rows[0].commercial);
  const manual = validateDraftPayload(preview.rows[0].intake, defaultCommercial("USD"));
  assert.equal(imported.ok, manual.ok);
  assert.deepEqual(collectIntakeIssues(preview.rows[0].intake), collectIntakeIssues({ ...preview.rows[0].intake }));
  assert.deepEqual(collectCommercialIssues(preview.rows[0].commercial), collectCommercialIssues(defaultCommercial("USD")));
});

test("downloadable template uses the actual intake schema headers", () => {
  const template = csvTemplate();
  for (const key of INTAKE_FIELD_KEYS) assert.match(template, new RegExp(GOOGLE_FORM_HEADERS[key].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(template, /pricing_kind/);
});

test("clients and proposals screens use the directory table layout", () => {
  const clientsUi = readFileSync(new URL("../../src/app/[workspace]/clients/panel.tsx", import.meta.url), "utf8");
  const proposalsUi = readFileSync(new URL("../../src/app/[workspace]/proposals/list.tsx", import.meta.url), "utf8");
  const editorUi = readFileSync(new URL("../../src/app/[workspace]/proposals/[proposalId]/editor.tsx", import.meta.url), "utf8");
  assert.match(clientsUi, /\+ Add client/);
  assert.match(clientsUi, /directory-table/);
  assert.match(clientsUi, /Archived/);
  assert.match(clientsUi, /Assigned Sales Rep/);
  assert.match(clientsUi, /assignedSalesRepId/);
  assert.match(proposalsUi, /Proposal and client/);
  assert.match(proposalsUi, /Assigned reviews/);
  assert.match(editorUi, /Intake/);
  assert.match(editorUi, /Editor/);
  assert.match(editorUi, /Review/);
  assert.match(editorUi, /Delivery/);
  assert.match(editorUi, /History/);
});
