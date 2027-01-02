import "server-only";

export const EMAIL_FONT = "Arial, sans-serif";
export const EMAIL_BODY_COLOR = "#45405a";
export const EMAIL_HEADING_COLOR = "#160f24";
export const EMAIL_FOOTER_COLOR = "#716b85";
export const EMAIL_BACKGROUND = "#f6f3ff";
export const EMAIL_HEADER = "#160f24";
export const EMAIL_TAGLINE_COLOR = "#c4b5fd";
export const EMAIL_CTA = "#7c3aed";

const BODY_STYLE = `margin:0 0 16px;font-family:${EMAIL_FONT};font-size:15px;line-height:1.7;color:${EMAIL_BODY_COLOR};`;
const LAST_BODY_STYLE = `margin:0;font-family:${EMAIL_FONT};font-size:15px;line-height:1.7;color:${EMAIL_BODY_COLOR};`;

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
}

export function emailParagraph(text: string, options?: { last?: boolean }): string {
  return `<p style="${options?.last ? LAST_BODY_STYLE : BODY_STYLE}">${escapeHtml(text)}</p>`;
}

export function emailParagraphHtml(innerHtml: string, options?: { last?: boolean }): string {
  return `<p style="${options?.last ? LAST_BODY_STYLE : BODY_STYLE}">${innerHtml}</p>`;
}

export function emailCta(href: string, label: string): string {
  return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:8px 0 24px;"><tr><td style="border-radius:8px;background:${EMAIL_CTA};"><a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:${EMAIL_CTA};color:#ffffff;text-decoration:none;font-family:${EMAIL_FONT};font-size:15px;font-weight:600;line-height:1.4;">${escapeHtml(label)}</a></td></tr></table>`;
}

export function renderPlainTextEmailBody(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!normalized) return emailParagraph("", { last: true });
  const paragraphs = normalized.split(/\n{2,}/);
  return paragraphs.map((paragraph, index) => {
    const innerHtml = escapeHtml(paragraph).replace(/\n/g, "<br>");
    return emailParagraphHtml(innerHtml, { last: index === paragraphs.length - 1 });
  }).join("");
}

export function renderEmailLayout(input: { title: string; heading: string; bodyHtml: string }): string {
  const title = escapeHtml(input.title);
  const heading = escapeHtml(input.heading);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="x-ua-compatible" content="ie=edge">
<title>${title}</title>
<style>
  @media only screen and (max-width:600px) {
    .email-outer { padding:16px 8px !important; }
    .email-header, .email-body, .email-footer { padding-left:18px !important; padding-right:18px !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background:${EMAIL_BACKGROUND};font-family:${EMAIL_FONT};">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:${EMAIL_BACKGROUND};">
<tr>
<td class="email-outer" align="center" style="padding:28px 12px;background:${EMAIL_BACKGROUND};">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:14px;overflow:hidden;">
<tr>
<td class="email-header" style="background:${EMAIL_HEADER};padding:22px 26px;">
<p style="margin:0;font-family:${EMAIL_FONT};font-size:18px;font-weight:700;line-height:1.3;color:#ffffff;">Proposal Platform</p>
<p style="margin:4px 0 0;font-family:${EMAIL_FONT};font-size:13px;font-weight:400;line-height:1.4;color:${EMAIL_TAGLINE_COLOR};">Create. Review. Deliver.</p>
</td>
</tr>
<tr>
<td class="email-body" style="padding:30px 26px;background:#ffffff;">
<h1 class="email-heading" style="margin:0 0 16px;font-family:${EMAIL_FONT};font-size:24px;font-weight:700;line-height:1.3;color:${EMAIL_HEADING_COLOR};">${heading}</h1>
${input.bodyHtml}
</td>
</tr>
<tr>
<td class="email-footer" style="padding:14px 26px;border-top:1px solid #eee9f4;font-family:${EMAIL_FONT};font-size:12px;line-height:1.5;color:${EMAIL_FOOTER_COLOR};">Proposal Platform · Create. Review. Deliver.</td>
</tr>
</table>
</td>
</tr>
</table>
</body>
</html>`;
}

export function renderProposalDeliveryEmail(input: { subject: string; body: string }): { html: string; text: string } {
  return {
    html: renderEmailLayout({
      title: input.subject,
      heading: input.subject,
      bodyHtml: renderPlainTextEmailBody(input.body),
    }),
    text: input.body,
  };
}
