import "server-only";
import nodemailer from "nodemailer";
import { liveProposalEmailEnabled, readSmtpSettings } from "@/lib/delivery/config";
import { emailCta, emailParagraph, emailParagraphHtml, escapeHtml, renderEmailLayout } from "@/lib/email/layout";

export type InvitationEmail = { to: string; workspaceName: string; inviterName: string; role: string; expiresAt: string; url: string };
export type EmailOutcome = { status: "accepted"; providerMessageId: string | null };
export type InvitationSmtpTransport = {
  sendMail(message: { from: string; to: string; subject: string; html: string; text: string }): Promise<{ messageId?: string; accepted?: unknown[]; rejected?: unknown[] }>;
};
export class InvitationEmailError extends Error {
  constructor(readonly outcome: "failed" | "unknown", readonly code: string) { super("Invitation email submission was not confirmed."); this.name = "InvitationEmailError"; }
}

const dateLabel = (value: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(value));

function render(email: InvitationEmail) {
  const workspace = escapeHtml(email.workspaceName); const inviter = escapeHtml(email.inviterName);
  const role = escapeHtml(email.role);
  const heading = `You're invited to join ${email.workspaceName}`;
  const html = renderEmailLayout({
    title: heading,
    heading,
    bodyHtml: [
      emailParagraphHtml(`${inviter} has invited you to join ${workspace} as a ${role}.`),
      emailParagraph("Join your team to collaborate on proposals and manage your work in one secure workspace."),
      emailCta(email.url, "Accept invitation"),
      emailParagraph(`This invitation expires on ${dateLabel(email.expiresAt)}. If you were not expecting this invitation, you can ignore this email.`),
      emailParagraphHtml("Best regards,<br>The Proposal Platform Team", { last: true }),
    ].join(""),
  });
  const text = `You're invited to join ${email.workspaceName}\n\n${email.inviterName} has invited you as a ${email.role}.\n\nAccept invitation: ${email.url}\n\nThis invitation expires on ${dateLabel(email.expiresAt)}. If you were not expecting it, you can ignore this email.\n\nProposal Platform`;
  return { html, text };
}

function smtpFailure(error: unknown): InvitationEmailError {
  const record = error && typeof error === "object" ? error as { code?: unknown; responseCode?: unknown } : {};
  const code = typeof record.code === "string" ? record.code : "";
  const responseCode = typeof record.responseCode === "number" ? record.responseCode : 0;
  if (["ETIMEDOUT", "ESOCKET", "ECONNECTION", "ETLS"].includes(code) || responseCode === 0 && !code) {
    return new InvitationEmailError("unknown", "smtp_outcome_unknown");
  }
  if (code === "EAUTH" || responseCode === 535) return new InvitationEmailError("failed", "smtp_auth_failed");
  if (code === "EENVELOPE" || responseCode >= 400) return new InvitationEmailError("failed", "smtp_rejected");
  return new InvitationEmailError("unknown", "smtp_outcome_unknown");
}

async function sendViaSmtp(email: InvitationEmail, content: { html: string; text: string }, transport?: InvitationSmtpTransport): Promise<EmailOutcome> {
  const settings = readSmtpSettings();
  if (!transport && !liveProposalEmailEnabled()) throw new InvitationEmailError("failed", settings ? "email_provider_unavailable" : "smtp_not_configured");
  const from = settings?.from || process.env.EMAIL_FROM?.trim();
  if (!from) throw new InvitationEmailError("failed", "smtp_not_configured");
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
    const info = await mailer.sendMail({
      from,
      to: email.to,
      subject: `You're invited to ${email.workspaceName}`,
      html: content.html,
      text: content.text,
    });
    if (Array.isArray(info.rejected) && info.rejected.length > 0) throw new InvitationEmailError("failed", "smtp_recipient_rejected");
    if (!info.messageId && !(Array.isArray(info.accepted) && info.accepted.length > 0)) {
      throw new InvitationEmailError("unknown", "smtp_acceptance_unconfirmed");
    }
    return { status: "accepted", providerMessageId: typeof info.messageId === "string" ? info.messageId.slice(0, 200) : null };
  } catch (error) {
    if (error instanceof InvitationEmailError) throw error;
    throw smtpFailure(error);
  }
}

export async function sendInvitationEmail(email: InvitationEmail, transport?: InvitationSmtpTransport): Promise<EmailOutcome> {
  if (process.env.EMAIL_ENABLED !== "true") throw new InvitationEmailError("failed", "email_disabled");
  const from = process.env.EMAIL_FROM?.trim();
  if (!from) throw new InvitationEmailError("failed", "sender_not_configured");
  const content = render(email);
  const provider = process.env.PHASE5_EMAIL_PROVIDER;
  if (provider === "smtp") return sendViaSmtp(email, content, transport);
  const senderParts = from.match(/^\s*(.*?)\s*<([^<>]+)>\s*$/);
  // Local invitation testing captures mail in Mailpit. Production invitations
  // reuse the Gmail SMTP settings when PHASE5_EMAIL_PROVIDER=smtp.
  const useMailpit = provider === "mailpit" || provider === "mock" || Boolean(process.env.MAILPIT_API_URL?.trim());
  if (!useMailpit) throw new InvitationEmailError("failed", "email_provider_unavailable");
  const body = { From: { Email: senderParts?.[2] ?? from, ...(senderParts?.[1] ? { Name: senderParts[1].replace(/^\"|\"$/g, "") } : {}) }, To: [{ Email: email.to }], Subject: `You're invited to ${email.workspaceName}`, HTML: content.html, Text: content.text };
  let response: Response;
  try {
    const target = process.env.MAILPIT_API_URL?.trim() || "http://127.0.0.1:57344";
    const url = new URL(target);
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "::1"].includes(url.hostname)) throw new InvitationEmailError("failed", "mailpit_must_be_local");
    response = await fetch(new URL("/api/v1/send", url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8_000), cache: "no-store" });
  } catch (error) {
    if (error instanceof InvitationEmailError) throw error;
    throw new InvitationEmailError("unknown", "provider_outcome_unknown");
  }
  if (!response.ok) throw new InvitationEmailError(response.status >= 500 ? "unknown" : "failed", `provider_http_${response.status}`);
  const result = await response.json().catch(() => null) as { id?: unknown; ID?: unknown } | null;
  const messageId = result?.id ?? result?.ID;
  return { status: "accepted", providerMessageId: typeof messageId === "string" ? messageId.slice(0, 200) : null };
}
