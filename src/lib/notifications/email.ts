import "server-only";
import nodemailer from "nodemailer";
import { liveProposalEmailEnabled, readSmtpSettings } from "@/lib/delivery/config";
import { emailCta, emailParagraph, emailParagraphHtml, renderEmailLayout } from "@/lib/email/layout";

export type WorkflowNotificationKind =
  | "client.assigned"
  | "proposal.submitted"
  | "proposal.resubmitted"
  | "proposal.reviewer_reassigned"
  | "proposal.changes_requested"
  | "proposal.approved"
  | "proposal.rejected";

export type WorkflowNotificationEmail = {
  to: string;
  kind: WorkflowNotificationKind;
  workspaceName: string;
  actorName: string;
  clientName: string;
  proposalTitle: string;
  feedback: string;
  url: string;
};

export type WorkflowEmailOutcome = { status: "accepted"; providerMessageId: string | null };
export type WorkflowSmtpTransport = {
  sendMail(message: { from: string; to: string; subject: string; html: string; text: string }): Promise<{ messageId?: string; accepted?: unknown[]; rejected?: unknown[] }>;
};

export class WorkflowEmailError extends Error {
  constructor(readonly outcome: "failed" | "unknown", readonly code: string) {
    super("Workflow email submission was not confirmed.");
    this.name = "WorkflowEmailError";
  }
}

const CTA_LABEL: Record<WorkflowNotificationKind, string> = {
  "client.assigned": "View client",
  "proposal.submitted": "Review proposal",
  "proposal.resubmitted": "Review proposal",
  "proposal.reviewer_reassigned": "Review proposal",
  "proposal.changes_requested": "Open proposal",
  "proposal.approved": "Open proposal",
  "proposal.rejected": "Open proposal",
};

function headingFor(email: WorkflowNotificationEmail): string {
  switch (email.kind) {
    case "client.assigned": return `A client was assigned to you`;
    case "proposal.submitted": return `A proposal is ready for your review`;
    case "proposal.resubmitted": return `A proposal was resubmitted for your review`;
    case "proposal.reviewer_reassigned": return `A proposal review was assigned to you`;
    case "proposal.changes_requested": return `Changes were requested on your proposal`;
    case "proposal.approved": return `Your proposal was approved`;
    case "proposal.rejected": return `Your proposal was rejected`;
  }
}

function subjectFor(email: WorkflowNotificationEmail): string {
  switch (email.kind) {
    case "client.assigned": return `${email.clientName} was assigned to you`;
    case "proposal.submitted": return `${email.proposalTitle} is ready for review`;
    case "proposal.resubmitted": return `${email.proposalTitle} was resubmitted for review`;
    case "proposal.reviewer_reassigned": return `${email.proposalTitle} was assigned to you for review`;
    case "proposal.changes_requested": return `Changes requested on ${email.proposalTitle}`;
    case "proposal.approved": return `${email.proposalTitle} was approved`;
    case "proposal.rejected": return `${email.proposalTitle} was rejected`;
  }
}

function introFor(email: WorkflowNotificationEmail): string {
  const actor = email.actorName;
  switch (email.kind) {
    case "client.assigned":
      return `${actor} assigned ${email.clientName} to you in ${email.workspaceName}.`;
    case "proposal.submitted":
      return `${actor} submitted ${email.proposalTitle} for ${email.clientName} for your review.`;
    case "proposal.resubmitted":
      return `${actor} resubmitted ${email.proposalTitle} for ${email.clientName} for your review.`;
    case "proposal.reviewer_reassigned":
      return `${actor} assigned you to review ${email.proposalTitle} for ${email.clientName}.`;
    case "proposal.changes_requested":
      return `${actor} requested changes on ${email.proposalTitle} for ${email.clientName}.`;
    case "proposal.approved":
      return `${actor} approved ${email.proposalTitle} for ${email.clientName}. It is ready for PDF export and delivery.`;
    case "proposal.rejected":
      return `${actor} rejected ${email.proposalTitle} for ${email.clientName}.`;
  }
}

export function renderWorkflowNotificationEmail(email: WorkflowNotificationEmail): { subject: string; html: string; text: string } {
  const heading = headingFor(email);
  const intro = introFor(email);
  const cta = CTA_LABEL[email.kind];
  const feedback = email.feedback.trim();
  const details = email.kind === "client.assigned"
    ? [`Client: ${email.clientName}`, `Assigned by: ${email.actorName}`, `Workspace: ${email.workspaceName}`]
    : [`Client: ${email.clientName}`, `Proposal: ${email.proposalTitle}`, `Action by: ${email.actorName}`, `Workspace: ${email.workspaceName}`];
  const body = [
    emailParagraph(intro),
    ...details.map((line) => emailParagraph(line)),
    ...(feedback && (email.kind === "proposal.changes_requested" || email.kind === "proposal.rejected" || email.kind === "proposal.approved")
      ? [emailParagraph(email.kind === "proposal.approved" ? `Reviewer note: ${feedback}` : `Reviewer feedback: ${feedback}`)]
      : []),
    emailCta(email.url, cta),
    emailParagraphHtml("Best regards,<br>The Proposal Platform Team", { last: true }),
  ].join("");
  const text = [
    heading,
    "",
    intro,
    "",
    ...details,
    ...(feedback && (email.kind === "proposal.changes_requested" || email.kind === "proposal.rejected" || email.kind === "proposal.approved")
      ? ["", email.kind === "proposal.approved" ? `Reviewer note: ${feedback}` : `Reviewer feedback: ${feedback}`]
      : []),
    "",
    `${cta}: ${email.url}`,
    "",
    "Proposal Platform",
  ].join("\n");
  return {
    subject: subjectFor(email),
    html: renderEmailLayout({ title: heading, heading, bodyHtml: body }),
    text,
  };
}

function smtpFailure(error: unknown): WorkflowEmailError {
  const record = error && typeof error === "object" ? error as { code?: unknown; responseCode?: unknown } : {};
  const code = typeof record.code === "string" ? record.code : "";
  const responseCode = typeof record.responseCode === "number" ? record.responseCode : 0;
  if (["ETIMEDOUT", "ESOCKET", "ECONNECTION", "ETLS"].includes(code) || responseCode === 0 && !code) {
    return new WorkflowEmailError("unknown", "smtp_outcome_unknown");
  }
  if (code === "EAUTH" || responseCode === 535) return new WorkflowEmailError("failed", "smtp_auth_failed");
  if (code === "EENVELOPE" || responseCode >= 400) return new WorkflowEmailError("failed", "smtp_rejected");
  return new WorkflowEmailError("unknown", "smtp_outcome_unknown");
}

async function sendViaSmtp(email: WorkflowNotificationEmail, content: { subject: string; html: string; text: string }, transport?: WorkflowSmtpTransport): Promise<WorkflowEmailOutcome> {
  const settings = readSmtpSettings();
  if (!transport && !liveProposalEmailEnabled()) throw new WorkflowEmailError("failed", settings ? "email_provider_unavailable" : "smtp_not_configured");
  const from = settings?.from || process.env.EMAIL_FROM?.trim();
  if (!from) throw new WorkflowEmailError("failed", "smtp_not_configured");
  const mailer = transport ?? nodemailer.createTransport({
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
    const info = await mailer.sendMail({ from, to: email.to, subject: content.subject, html: content.html, text: content.text });
    if (Array.isArray(info.rejected) && info.rejected.length > 0) throw new WorkflowEmailError("failed", "smtp_recipient_rejected");
    if (!info.messageId && !(Array.isArray(info.accepted) && info.accepted.length > 0)) {
      throw new WorkflowEmailError("unknown", "smtp_acceptance_unconfirmed");
    }
    return { status: "accepted", providerMessageId: typeof info.messageId === "string" ? info.messageId.slice(0, 200) : null };
  } catch (error) {
    if (error instanceof WorkflowEmailError) throw error;
    throw smtpFailure(error);
  }
}

export async function sendWorkflowNotificationEmail(email: WorkflowNotificationEmail, transport?: WorkflowSmtpTransport): Promise<WorkflowEmailOutcome> {
  if (process.env.EMAIL_ENABLED !== "true") throw new WorkflowEmailError("failed", "email_disabled");
  const from = process.env.EMAIL_FROM?.trim();
  if (!from) throw new WorkflowEmailError("failed", "sender_not_configured");
  const content = renderWorkflowNotificationEmail(email);
  const provider = process.env.PHASE5_EMAIL_PROVIDER;
  if (provider === "smtp") return sendViaSmtp(email, content, transport);
  const senderParts = from.match(/^\s*(.*?)\s*<([^<>]+)>\s*$/);
  const useMailpit = provider === "mailpit" || provider === "mock" || Boolean(process.env.MAILPIT_API_URL?.trim());
  if (!useMailpit) throw new WorkflowEmailError("failed", "email_provider_unavailable");
  const body = {
    From: { Email: senderParts?.[2] ?? from, ...(senderParts?.[1] ? { Name: senderParts[1].replace(/^\"|\"$/g, "") } : {}) },
    To: [{ Email: email.to }],
    Subject: content.subject,
    HTML: content.html,
    Text: content.text,
  };
  let response: Response;
  try {
    const target = process.env.MAILPIT_API_URL?.trim() || "http://127.0.0.1:57344";
    const url = new URL(target);
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "::1"].includes(url.hostname)) throw new WorkflowEmailError("failed", "mailpit_must_be_local");
    response = await fetch(new URL("/api/v1/send", url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8_000), cache: "no-store" });
  } catch (error) {
    if (error instanceof WorkflowEmailError) throw error;
    throw new WorkflowEmailError("unknown", "provider_outcome_unknown");
  }
  if (!response.ok) throw new WorkflowEmailError(response.status >= 500 ? "unknown" : "failed", `provider_http_${response.status}`);
  const result = await response.json().catch(() => null) as { id?: unknown; ID?: unknown } | null;
  const messageId = result?.id ?? result?.ID;
  return { status: "accepted", providerMessageId: typeof messageId === "string" ? messageId.slice(0, 200) : null };
}

export function workflowActionPath(kind: WorkflowNotificationKind, slug: string, proposalId: string | null, versionId: string | null): string | null {
  if (kind === "client.assigned") return `/${slug}/clients`;
  if (!proposalId) return null;
  if (kind === "proposal.submitted" || kind === "proposal.resubmitted" || kind === "proposal.reviewer_reassigned") {
    return versionId ? `/${slug}/review/${proposalId}/${versionId}` : `/${slug}/proposals/${proposalId}`;
  }
  return `/${slug}/proposals/${proposalId}`;
}
