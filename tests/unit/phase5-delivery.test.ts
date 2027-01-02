import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { liveProposalEmailEnabled, proposalEmailDispatchMode } from "../../src/lib/delivery/config";
import { createProposalEmailProvider, DeliveryProviderFailure, MockProposalEmailProvider, SmtpProposalEmailProvider } from "../../src/lib/delivery/provider";

const pdf = Buffer.from("%PDF-1.4 synthetic delivery fixture\n%%EOF", "ascii");
const request = {
  operationId: "11111111-2222-4333-8444-555555555555",
  recipient: "contact@example.test",
  subject: "Synthetic proposal review",
  body: "Synthetic test only.",
  pdfBytes: pdf,
  pdfSha256: createHash("sha256").update(pdf).digest("hex"),
  filename: "Synthetic Co - Synthetic Proposal - V2.pdf",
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

test("smtp dispatch stays off unless email is enabled and SMTP settings are complete", () => {
  const previous = {
    enabled: process.env.EMAIL_ENABLED,
    provider: process.env.PHASE5_EMAIL_PROVIDER,
    host: process.env.SMTP_HOST,
    port: process.env.SMTP_PORT,
    user: process.env.SMTP_USER,
    password: process.env.SMTP_PASSWORD,
    from: process.env.EMAIL_FROM,
  };
  try {
    process.env.EMAIL_ENABLED = "false";
    process.env.PHASE5_EMAIL_PROVIDER = "smtp";
    process.env.SMTP_HOST = "smtp.gmail.com";
    process.env.SMTP_PORT = "587";
    process.env.SMTP_USER = "sender@example.test";
    process.env.SMTP_PASSWORD = "test-password";
    process.env.EMAIL_FROM = "Proposal Platform <sender@example.test>";
    assert.equal(liveProposalEmailEnabled(), false);
    assert.equal(proposalEmailDispatchMode(), null);
    process.env.EMAIL_ENABLED = "true";
    assert.equal(liveProposalEmailEnabled(), true);
    assert.equal(proposalEmailDispatchMode(), "smtp");
    delete process.env.SMTP_PASSWORD;
    assert.equal(liveProposalEmailEnabled(), false);
    assert.throws(() => createProposalEmailProvider("smtp"), (error: unknown) => error instanceof DeliveryProviderFailure && error.code === "email_provider_unavailable");
  } finally {
    for (const [key, value] of Object.entries({
      EMAIL_ENABLED: previous.enabled,
      PHASE5_EMAIL_PROVIDER: previous.provider,
      SMTP_HOST: previous.host,
      SMTP_PORT: previous.port,
      SMTP_USER: previous.user,
      SMTP_PASSWORD: previous.password,
      EMAIL_FROM: previous.from,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("smtp provider attaches the approved PDF and records a non-synthetic acceptance", async () => {
  const previousFrom = process.env.EMAIL_FROM;
  process.env.EMAIL_FROM = "Proposal Platform <sender@example.test>";
  const sent: { attachments?: { filename: string; contentType: string }[]; to?: string; text?: string; html?: string; subject?: string }[] = [];
  try {
    const provider = new SmtpProposalEmailProvider({
      async sendMail(message) {
        sent.push(message);
        return { messageId: "<smtp-receipt@example.test>", accepted: [message.to], rejected: [] };
      },
    });
    const receipt = await provider.send(request);
    assert.equal(receipt.providerMode, "smtp");
    assert.equal(receipt.synthetic, false);
    assert.equal(receipt.accepted, true);
    assert.match(receipt.providerMessageId, /^provider-[a-f0-9]{32}$/);
    assert.equal(sent[0]?.to, request.recipient);
    assert.equal(sent[0]?.subject, request.subject);
    assert.equal(sent[0]?.text, request.body);
    assert.match(sent[0]?.html ?? "", /font-family:Arial, sans-serif/);
    assert.match(sent[0]?.html ?? "", /Synthetic proposal review/);
    assert.match(sent[0]?.html ?? "", /Synthetic test only\./);
    assert.match(sent[0]?.html ?? "", /max-width:560px/);
    assert.equal(sent[0]?.attachments?.[0]?.filename, request.filename);
    assert.equal(sent[0]?.attachments?.[0]?.contentType, "application/pdf");
  } finally {
    if (previousFrom === undefined) delete process.env.EMAIL_FROM;
    else process.env.EMAIL_FROM = previousFrom;
  }
});

test("smtp recipient rejection is definitive and a transport timeout stays unknown", async () => {
  const previousFrom = process.env.EMAIL_FROM;
  process.env.EMAIL_FROM = "Proposal Platform <sender@example.test>";
  try {
    const rejected = new SmtpProposalEmailProvider({
      async sendMail() { return { messageId: "<rejected@example.test>", accepted: [], rejected: [request.recipient] }; },
    });
    await assert.rejects(() => rejected.send(request), (error: unknown) => error instanceof DeliveryProviderFailure && error.outcome === "definitive" && error.code === "smtp_recipient_rejected");
    const timedOut = new SmtpProposalEmailProvider({
      async sendMail() { throw Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }); },
    });
    await assert.rejects(() => timedOut.send(request), (error: unknown) => error instanceof DeliveryProviderFailure && error.outcome === "unknown" && error.code === "smtp_outcome_unknown");
  } finally {
    if (previousFrom === undefined) delete process.env.EMAIL_FROM;
    else process.env.EMAIL_FROM = previousFrom;
  }
});
