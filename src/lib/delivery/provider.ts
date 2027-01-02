import "server-only";
import { createHash } from "node:crypto";
import nodemailer from "nodemailer";
import { renderProposalDeliveryEmail } from "@/lib/email/layout";
import { liveProposalEmailEnabled, readSmtpSettings } from "./config";

export type DeliveryRequest = {
  operationId: string;
  recipient: string;
  subject: string;
  body: string;
  pdfBytes: Uint8Array;
  pdfSha256: string;
  filename: string;
};

export type DeliveryReceipt = {
  providerMode: "mock" | "smtp";
  providerMessageId: string;
  accepted: true;
  synthetic: boolean;
};

export type DeliveryFixture = "accepted" | "rejected" | "unknown" | "delayed";

export class DeliveryProviderFailure extends Error {
  constructor(readonly outcome: "definitive" | "unknown", readonly code: string) {
    super("Proposal email provider did not return a confirmed acceptance.");
    this.name = "DeliveryProviderFailure";
  }
}

export interface ProposalEmailProvider {
  readonly mode: "mock" | "smtp";
  send(request: DeliveryRequest): Promise<DeliveryReceipt>;
}

export type SmtpTransport = {
  sendMail(message: {
    from: string;
    to: string;
    subject: string;
    text: string;
    html: string;
    attachments: { filename: string; content: Buffer; contentType: string }[];
  }): Promise<{ messageId?: string; accepted?: unknown[]; rejected?: unknown[] }>;
};

function assertDeliveryPayload(request: DeliveryRequest, invalidCode: string, integrityCode: string) {
  if (!/^[0-9a-f-]{36}$/.test(request.operationId) || !request.recipient || !request.subject || !request.body || !request.filename || request.pdfBytes.byteLength < 1) {
    throw new DeliveryProviderFailure("definitive", invalidCode);
  }
  const digest = createHash("sha256").update(request.pdfBytes).digest("hex");
  if (digest !== request.pdfSha256) throw new DeliveryProviderFailure("definitive", integrityCode);
}

function smtpReceiptId(messageId: string | undefined, operationId: string): string {
  const source = messageId?.trim() || operationId;
  return `provider-${createHash("sha256").update(source).digest("hex").slice(0, 32)}`;
}

function smtpFailure(error: unknown): DeliveryProviderFailure {
  const record = error && typeof error === "object" ? error as { code?: unknown; responseCode?: unknown } : {};
  const code = typeof record.code === "string" ? record.code : "";
  const responseCode = typeof record.responseCode === "number" ? record.responseCode : 0;
  if (["ETIMEDOUT", "ESOCKET", "ECONNECTION", "ETLS"].includes(code) || responseCode === 0 && !code) {
    return new DeliveryProviderFailure("unknown", "smtp_outcome_unknown");
  }
  if (code === "EAUTH" || responseCode === 535) return new DeliveryProviderFailure("definitive", "smtp_auth_failed");
  if (code === "EENVELOPE" || responseCode >= 500) return new DeliveryProviderFailure("definitive", "smtp_rejected");
  if (responseCode >= 400) return new DeliveryProviderFailure("definitive", "smtp_rejected");
  return new DeliveryProviderFailure("unknown", "smtp_outcome_unknown");
}

/**
 * Controlled, non-network synthetic delivery. It does not contact SMTP, Resend,
 * Inngest Cloud, or any external service and must never be presented as a sent email.
 */
export class MockProposalEmailProvider implements ProposalEmailProvider {
  readonly mode = "mock" as const;

  constructor(private readonly fixture: DeliveryFixture = "accepted", private readonly delayMs = 250) {}

  async send(request: DeliveryRequest): Promise<DeliveryReceipt> {
    assertDeliveryPayload(request, "mock_payload_invalid", "mock_artifact_integrity_failed");
    if (this.fixture === "rejected") throw new DeliveryProviderFailure("definitive", "mock_provider_rejected");
    if (this.fixture === "unknown") throw new DeliveryProviderFailure("unknown", "mock_provider_timeout_unknown");
    if (this.fixture === "delayed") await new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(this.delayMs, 0), 5_000)));
    return {
      providerMode: "mock",
      providerMessageId: `mock-${request.operationId}`,
      accepted: true,
      synthetic: true,
    };
  }
}

export class SmtpProposalEmailProvider implements ProposalEmailProvider {
  readonly mode = "smtp" as const;

  constructor(private readonly transport?: SmtpTransport) {}

  async send(request: DeliveryRequest): Promise<DeliveryReceipt> {
    assertDeliveryPayload(request, "smtp_payload_invalid", "smtp_artifact_integrity_failed");
    const settings = readSmtpSettings();
    if (!this.transport && !liveProposalEmailEnabled()) throw new DeliveryProviderFailure("definitive", "email_disabled");
    if (!this.transport && !settings) throw new DeliveryProviderFailure("definitive", "smtp_not_configured");
    const from = settings?.from || process.env.EMAIL_FROM?.trim();
    if (!from) throw new DeliveryProviderFailure("definitive", "smtp_not_configured");
    const content = renderProposalDeliveryEmail({ subject: request.subject, body: request.body });
    const transport = this.transport ?? nodemailer.createTransport({
      host: settings!.host,
      port: settings!.port,
      secure: settings!.port === 465,
      requireTLS: settings!.port !== 465,
      auth: { user: settings!.user, pass: settings!.password },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
    try {
      const info = await transport.sendMail({
        from,
        to: request.recipient,
        subject: request.subject,
        text: content.text,
        html: content.html,
        attachments: [{ filename: request.filename, content: Buffer.from(request.pdfBytes), contentType: "application/pdf" }],
      });
      if (Array.isArray(info.rejected) && info.rejected.length > 0) throw new DeliveryProviderFailure("definitive", "smtp_recipient_rejected");
      if (!info.messageId && !(Array.isArray(info.accepted) && info.accepted.length > 0)) {
        throw new DeliveryProviderFailure("unknown", "smtp_acceptance_unconfirmed");
      }
      return {
        providerMode: "smtp",
        providerMessageId: smtpReceiptId(info.messageId, request.operationId),
        accepted: true,
        synthetic: false,
      };
    } catch (error) {
      if (error instanceof DeliveryProviderFailure) throw error;
      throw smtpFailure(error);
    }
  }
}

export function createProposalEmailProvider(mode: string): ProposalEmailProvider {
  if (mode === "mock") return new MockProposalEmailProvider();
  if (mode === "smtp") {
    if (!liveProposalEmailEnabled()) throw new DeliveryProviderFailure("definitive", "email_provider_unavailable");
    return new SmtpProposalEmailProvider();
  }
  // There is intentionally no implicit mock fallback for unsupported providers.
  throw new DeliveryProviderFailure("definitive", "email_provider_unavailable");
}
