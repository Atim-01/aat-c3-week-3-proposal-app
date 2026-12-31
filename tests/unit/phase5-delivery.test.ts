import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createProposalEmailProvider, DeliveryProviderFailure, MockProposalEmailProvider } from "../../src/lib/delivery/provider";

const pdf = Buffer.from("%PDF-1.4 synthetic delivery fixture\n%%EOF", "ascii");
const request = {
  operationId: "11111111-2222-4333-8444-555555555555",
  recipient: "contact@example.test",
  subject: "Synthetic proposal review",
  body: "Synthetic test only.",
  pdfBytes: pdf,
  pdfSha256: createHash("sha256").update(pdf).digest("hex"),
};

test("mock provider returns deterministic synthetic acceptance without a network provider", async () => {
  const provider = createProposalEmailProvider("mock");
  const first = await provider.send(request);
  const second = await provider.send(request);
  assert.deepEqual(first, second);
  assert.equal(first.providerMode, "mock");
  assert.equal(first.synthetic, true);
  assert.equal(first.providerMessageId, `mock-${request.operationId}`);
});

test("mock provider rejects altered attachment bytes", async () => {
  const provider = new MockProposalEmailProvider();
  await assert.rejects(() => provider.send({ ...request, pdfBytes: Buffer.from("different") }), (error: unknown) => error instanceof DeliveryProviderFailure && error.code === "mock_artifact_integrity_failed");
});

test("provider rejection is definitive and does not report acceptance", async () => {
  const provider = new MockProposalEmailProvider("rejected");
  await assert.rejects(() => provider.send(request), (error: unknown) => error instanceof DeliveryProviderFailure && error.outcome === "definitive" && error.code === "mock_provider_rejected");
});

test("unknown mock outcome remains unknown and is not converted into a retryable rejection", async () => {
  const provider = new MockProposalEmailProvider("unknown");
  await assert.rejects(() => provider.send(request), (error: unknown) => error instanceof DeliveryProviderFailure && error.outcome === "unknown" && error.code === "mock_provider_timeout_unknown");
});

test("delayed mock acceptance is explicitly synthetic", async () => {
  const provider = new MockProposalEmailProvider("delayed", 1);
  const receipt = await provider.send(request);
  assert.equal(receipt.accepted, true);
  assert.equal(receipt.synthetic, true);
});

test("an unsupported real provider fails closed without falling back to mock", () => {
  assert.throws(() => createProposalEmailProvider("resend"), (error: unknown) => error instanceof DeliveryProviderFailure && error.code === "email_provider_unavailable");
});
