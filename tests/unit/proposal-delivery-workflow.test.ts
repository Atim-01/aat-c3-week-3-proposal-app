import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { deliveryErrorText, deliveryHistoryLabel, filenameFromDisposition, isPdf } from "../../src/lib/delivery/presentation";
import type { DeliveryRequest, ProposalEmailProvider } from "../../src/lib/delivery/provider";
import { runClaimedProposalEmailDelivery } from "../../src/lib/inngest/functions";
import { approvedPdfFilename, attachmentDisposition } from "../../src/lib/proposals/document-name";

test("approved PDFs are named from the client, title and version without repeating the client", () => {
  const name = (clientName: string, title: string, versionNo = 2) => approvedPdfFilename({ clientName, title, versionNo });
  const expected = "Kora Pantry Ltd - Logistics and Delivery Optimisation Proposal - V2.pdf";
  assert.equal(name("Kora Pantry Ltd", "Logistics and Delivery Optimisation for Kora Pantry Ltd"), expected);
  assert.equal(name("Kora Pantry Ltd", "Logistics and Delivery Optimisation for Kora Pantry"), expected);
  assert.equal(name("Kora Pantry Ltd", "Kora Pantry - Logistics and Delivery Optimisation Proposal v2"), expected);
  assert.equal(name("Kora Pantry Ltd", "Logistics and Delivery Optimisation Proposal 05afe969-8370-46c0-869e-9fb057baa888"), expected);
  assert.equal(name("Logistics Ltd", "Logistics and Delivery", 1), "Logistics Ltd - Logistics and Delivery Proposal - V1.pdf");
  assert.equal(name("Kora Pantry Ltd", "Kora Pantry Ltd", 3), "Kora Pantry Ltd - Kora Pantry Ltd Proposal - V3.pdf");
});

test("filenames stay safe for file systems and response headers", () => {
  const unsafe = approvedPdfFilename({ clientName: "Café / \"A\"\r\nX: 1", title: "../Résumé <b>\u202e", versionNo: 1 });
  assert.doesNotMatch(unsafe, /[<>:"/\\|?*\r\n\u202e]/);
  const header = attachmentDisposition(unsafe);
  assert.match(header, /^[\x20-\x7e]+$/);
  assert.equal(filenameFromDisposition(header), unsafe);
  assert.equal(filenameFromDisposition(null), null);
  assert.equal(approvedPdfFilename({}), "Proposal - V1.pdf");
});

test("an empty or non-PDF download is rejected", async () => {
  assert.equal(await isPdf(new Blob([])), false);
  assert.equal(await isPdf(new Blob(["{\"error\":\"PDF unavailable.\"}"])), false);
  assert.equal(await isPdf(new Blob(["%PDF-1.7 synthetic"])), true);
});

test("delivery status text is plain language without internal codes", () => {
  assert.equal(deliveryHistoryLabel({ channel: "email", status: "accepted" }), "Email · sent");
  assert.equal(deliveryHistoryLabel({ channel: "external_recorded", status: "external_recorded", method: "in_person" }), "External delivery · in person");
  for (const code of ["smtp_auth_failed", "smtp_rejected", "approved_artifact_unavailable", "something_else", null]) assert.doesNotMatch(deliveryErrorText(code), /_/);
});

test("the email worker attaches the verified PDF under the same filename as the download", async () => {
  const pdf = Buffer.from("%PDF-1.4 synthetic\n%%EOF");
  const op = { storagePath: "synthetic.pdf", pdfSha256: createHash("sha256").update(pdf).digest("hex"), byteSize: pdf.byteLength, recipient: "contact@example.test", subject: "Proposal for Synthetic", body: "Hi",
    clientName: "Kora Pantry Ltd", title: "Logistics and Delivery Optimisation for Kora Pantry Ltd", versionNo: 2 };
  const calls: string[] = []; const sent: DeliveryRequest[] = [];
  const admin = {
    storage: { from: () => ({ download: async () => ({ data: new Blob([pdf]), error: null }) }) },
    rpc: async (name: string, args: Record<string, unknown>) => { calls.push(`${name}:${args.p_outcome ?? ""}`); return { data: name === "mark_proposal_email_provider_started" ? true : args.p_outcome, error: null }; },
  } as unknown as Parameters<typeof runClaimedProposalEmailDelivery>[0];
  const provider: ProposalEmailProvider = { mode: "mock", async send(request) { sent.push(request); return { providerMode: "mock", providerMessageId: "mock-synthetic", accepted: true, synthetic: true }; } };
  const result = await runClaimedProposalEmailDelivery(admin, "11111111-2222-4333-8444-555555555555", "11111111-2222-4333-8444-666666666666", op, provider);
  assert.equal(result.state, "accepted");
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.filename, approvedPdfFilename(op));
  assert.deepEqual(calls, ["mark_proposal_email_provider_started:", "finish_proposal_email_delivery:accepted"]);
  const altered = await runClaimedProposalEmailDelivery(admin, "11111111-2222-4333-8444-555555555555", "11111111-2222-4333-8444-666666666666", { ...op, pdfSha256: "0".repeat(64) }, provider);
  assert.equal("errorCode" in altered && altered.errorCode, "approved_artifact_integrity_failed");
  assert.equal(sent.length, 1, "altered bytes are never sent");
});
