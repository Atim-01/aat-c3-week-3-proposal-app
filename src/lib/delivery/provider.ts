import "server-only";
import { createHash } from "node:crypto";

export type DeliveryRequest = {
  operationId: string;
  recipient: string;
  subject: string;
  body: string;
  pdfBytes: Uint8Array;
  pdfSha256: string;
};

export type DeliveryReceipt = {
  providerMode: "mock";
  providerMessageId: string;
  accepted: true;
  synthetic: true;
};

export type DeliveryFixture = "accepted" | "rejected" | "unknown" | "delayed";

export class DeliveryProviderFailure extends Error {
  constructor(readonly outcome: "definitive" | "unknown", readonly code: string) {
    super("Proposal email provider did not return a confirmed acceptance.");
    this.name = "DeliveryProviderFailure";
  }
}

export interface ProposalEmailProvider {
  readonly mode: "mock";
  send(request: DeliveryRequest): Promise<DeliveryReceipt>;
}

/**
 * Controlled, non-network synthetic delivery. It does not contact SMTP, Resend,
 * Inngest Cloud, or any external service and must never be presented as a sent email.
 */
export class MockProposalEmailProvider implements ProposalEmailProvider {
  readonly mode = "mock" as const;

  constructor(private readonly fixture: DeliveryFixture = "accepted", private readonly delayMs = 250) {}

  async send(request: DeliveryRequest): Promise<DeliveryReceipt> {
    if (!/^[0-9a-f-]{36}$/.test(request.operationId) || !request.recipient || !request.subject || !request.body || request.pdfBytes.byteLength < 1) {
      throw new DeliveryProviderFailure("definitive", "mock_payload_invalid");
    }
    const digest = createHash("sha256").update(request.pdfBytes).digest("hex");
    if (digest !== request.pdfSha256) throw new DeliveryProviderFailure("definitive", "mock_artifact_integrity_failed");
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

export function createProposalEmailProvider(mode: string): ProposalEmailProvider {
  if (mode === "mock") return new MockProposalEmailProvider();
  // Production provider credentials and verified delivery infrastructure are not
  // configured in this phase. There is intentionally no implicit mock fallback.
  throw new DeliveryProviderFailure("definitive", "email_provider_unavailable");
}
