import assert from "node:assert/strict";
import test from "node:test";
import { renderEmailLayout, renderPlainTextEmailBody, renderProposalDeliveryEmail } from "../../src/lib/email/layout";

test("shared email layout applies the standard typography and container styles", () => {
  const html = renderEmailLayout({
    title: "Sample email",
    heading: "Sample heading",
    bodyHtml: renderPlainTextEmailBody("Hello there.\n\nSecond paragraph."),
  });
  assert.match(html, /font-family:Arial, sans-serif/);
  assert.match(html, /font-size:18px;font-weight:700;line-height:1.3;color:#ffffff;">Proposal Platform/);
  assert.match(html, /font-size:13px;font-weight:400;line-height:1.4;color:#c4b5fd;">Create. Review. Deliver./);
  assert.match(html, /font-size:24px;font-weight:700;line-height:1.3;color:#160f24;">Sample heading/);
  assert.match(html, /font-size:15px;line-height:1.7;color:#45405a;">Hello there\./);
  assert.match(html, /font-size:12px;line-height:1.5;color:#716b85;">Proposal Platform · Create. Review. Deliver./);
  assert.match(html, /background:#f6f3ff/);
  assert.match(html, /max-width:560px/);
  assert.match(html, /border-radius:14px/);
  assert.match(html, /background:#160f24/);
  assert.match(html, /name="viewport"/);
  assert.match(html, /@media only screen and \(max-width:600px\)/);
  assert.equal(html.includes("Inter"), false);
});

test("plain-text proposal bodies keep their wording and escape HTML", () => {
  const body = "Hi <Alex>,\n\nPlease review the attached proposal.\nBest regards,\nSam";
  const rendered = renderProposalDeliveryEmail({ subject: "Proposal for Acme & Co", body });
  assert.equal(rendered.text, body);
  assert.match(rendered.html, /Proposal for Acme &amp; Co/);
  assert.match(rendered.html, /Hi &lt;Alex&gt;,/);
  assert.match(rendered.html, /Please review the attached proposal\.<br>Best regards,<br>Sam/);
  assert.equal(rendered.html.includes("<Alex>"), false);
});
