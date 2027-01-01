import "server-only";

export type InvitationEmail = { to: string; workspaceName: string; inviterName: string; role: string; expiresAt: string; url: string };
export type EmailOutcome = { status: "accepted"; providerMessageId: string | null };
export class InvitationEmailError extends Error {
  constructor(readonly outcome: "failed" | "unknown", readonly code: string) { super("Invitation email submission was not confirmed."); this.name = "InvitationEmailError"; }
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
const dateLabel = (value: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(value));

function render(email: InvitationEmail) {
  const workspace = escapeHtml(email.workspaceName); const inviter = escapeHtml(email.inviterName);
  const role = escapeHtml(email.role); const url = escapeHtml(email.url); const expiry = escapeHtml(dateLabel(email.expiresAt));
  const html = `<!doctype html><html lang="en"><body style="margin:0;padding:28px 12px;background:#f6f2ff;font-family:Inter,Arial,sans-serif;color:#171124"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#fff;border:1px solid #e4ddf0;border-radius:14px;overflow:hidden"><tr><td style="background:#160f24;padding:22px 26px;color:white;font-size:17px;font-weight:700">Proposal Platform <span style="color:#c4b5fd;font-size:12px;font-weight:400">Create. Review. Deliver.</span></td></tr><tr><td style="padding:30px 26px"><h1 style="margin:0 0 15px;font-size:24px">You're invited to join ${workspace}</h1><p style="font-size:15px;line-height:1.6;color:#51485f">${inviter} has invited you to join ${workspace} as a ${role}.</p><p style="font-size:15px;line-height:1.6;color:#51485f">Join your team to collaborate on proposals and manage your work in one secure workspace.</p><p style="margin:24px 0"><a href="${url}" style="display:inline-block;padding:13px 19px;border-radius:9px;background:#7c3aed;color:white;text-decoration:none;font-weight:650">Accept invitation</a></p><p style="font-size:13px;line-height:1.6;color:#615775">This invitation expires on ${expiry}. If you were not expecting this invitation, you can ignore this email.</p><p style="font-size:14px;color:#51485f">Best regards,<br>The Proposal Platform Team</p></td></tr><tr><td style="padding:14px 26px;border-top:1px solid #eee9f4;color:#81798c;font-size:12px">Proposal Platform · Create. Review. Deliver.</td></tr></table></td></tr></table></body></html>`;
  const text = `You're invited to join ${email.workspaceName}\n\n${email.inviterName} has invited you as a ${email.role}.\n\nAccept invitation: ${email.url}\n\nThis invitation expires on ${dateLabel(email.expiresAt)}. If you were not expecting it, you can ignore this email.\n\nProposal Platform`;
  return { html, text };
}

export async function sendInvitationEmail(email: InvitationEmail): Promise<EmailOutcome> {
  if (process.env.EMAIL_ENABLED !== "true") throw new InvitationEmailError("failed", "email_disabled");
  const from = process.env.EMAIL_FROM?.trim();
  if (!from) throw new InvitationEmailError("failed", "sender_not_configured");
  const content = render(email);
  const provider = process.env.PHASE5_EMAIL_PROVIDER;
  const senderParts = from.match(/^\s*(.*?)\s*<([^<>]+)>\s*$/);
  // Proposal delivery stays on PHASE5_EMAIL_PROVIDER. Local invitation testing
  // captures mail in Mailpit unless Resend is explicitly configured.
  const useMailpit = provider !== "resend" && (provider === "mailpit" || provider === "mock" || Boolean(process.env.MAILPIT_API_URL?.trim()));
  if (!useMailpit && provider !== "resend") throw new InvitationEmailError("failed", "email_provider_unavailable");
  const body = useMailpit
    ? { From: { Email: senderParts?.[2] ?? from, ...(senderParts?.[1] ? { Name: senderParts[1].replace(/^\"|\"$/g, "") } : {}) }, To: [{ Email: email.to }], Subject: `You're invited to ${email.workspaceName}`, HTML: content.html, Text: content.text }
    : { from, to: [email.to], subject: `You're invited to ${email.workspaceName}`, html: content.html, text: content.text };
  let response: Response;
  try {
    if (useMailpit) {
      const target = process.env.MAILPIT_API_URL?.trim() || "http://127.0.0.1:57344";
      const url = new URL(target);
      if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "::1"].includes(url.hostname)) throw new InvitationEmailError("failed", "mailpit_must_be_local");
      response = await fetch(new URL("/api/v1/send", url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8_000), cache: "no-store" });
    } else {
      const key = process.env.RESEND_API_KEY;
      if (!key) throw new InvitationEmailError("failed", "email_provider_not_configured");
      response = await fetch("https://api.resend.com/emails", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8_000), cache: "no-store" });
    }
  } catch (error) {
    if (error instanceof InvitationEmailError) throw error;
    throw new InvitationEmailError("unknown", "provider_outcome_unknown");
  }
  if (!response.ok) throw new InvitationEmailError(response.status >= 500 ? "unknown" : "failed", `provider_http_${response.status}`);
  const result = await response.json().catch(() => null) as { id?: unknown; ID?: unknown } | null;
  const messageId = result?.id ?? result?.ID;
  return { status: "accepted", providerMessageId: typeof messageId === "string" ? messageId.slice(0, 200) : null };
}
