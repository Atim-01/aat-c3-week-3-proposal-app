import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { dashboardErrorResponse } from "../../src/lib/dashboard/errors";
import { dashboardGreeting } from "../../src/lib/dashboard/greeting";
import { dashboardMetricsForRole, visibleDashboardMetrics } from "../../src/lib/dashboard/metrics";
import { InvitationEmailError, sendInvitationEmail } from "../../src/lib/invitations/email";

test("dashboard permission errors remain denied and infrastructure errors are retryable", () => {
  assert.deepEqual(dashboardErrorResponse("42501"), { status: 403, error: "You don't have access to these workspace statistics." });
  assert.deepEqual(dashboardErrorResponse("42P01"), { status: 503, error: "Workspace statistics are temporarily unavailable." });
});

test("dashboard greeting follows the local time of day", () => {
  assert.equal(dashboardGreeting(new Date("2027-01-01T08:15:00")), "Good morning");
  assert.equal(dashboardGreeting(new Date("2027-01-01T16:05:00")), "Good afternoon");
  assert.equal(dashboardGreeting(new Date("2027-01-01T19:30:00")), "Good evening");
});

test("each role shows four clear dashboard cards using existing statistic keys", () => {
  const stats = {
    my_active_drafts: 2, my_in_review: 1, my_approved: 3, my_changes_requested: 4,
    awaiting_my_review: 5, org_active_drafts: 6, org_in_review: 7, org_approved: 8,
    org_changes_requested: 9, active_members: 10, pending_invitations: 11,
  };
  const expected = {
    sales_rep: ["My active drafts", "My proposals in review", "Changes requested", "My approved proposals"],
    manager: ["Awaiting my review", "My active drafts", "Team active drafts", "Team proposals in review"],
    admin: ["Team active drafts", "Team proposals in review", "Team approved proposals", "Team members"],
    owner: ["Awaiting my review", "Team active drafts", "Team changes requested", "Open invitations"],
  } as const;
  for (const role of Object.keys(expected) as Array<keyof typeof expected>) {
    const metrics = dashboardMetricsForRole(role);
    const visible = visibleDashboardMetrics(role, stats);
    assert.equal(metrics.length, 4);
    assert.deepEqual(metrics.map((metric) => metric.label), [...expected[role]]);
    assert.equal(new Set(metrics.map((metric) => metric.icon)).size >= 3, true);
    assert.equal(metrics.some((metric) => metric.label === "My in review"), false);
    assert.deepEqual(visible.map((metric) => metric.value), metrics.map((metric) => stats[metric.key as keyof typeof stats]));
  }
  assert.deepEqual(dashboardMetricsForRole("manager").map((metric) => metric.scope), ["personal", "personal", "team", "team"]);
  assert.deepEqual(visibleDashboardMetrics("unknown", stats), []);
});

test("password and confirmation fields keep independent values and password-manager autocomplete", () => {
  const source = readFileSync(new URL("../../src/app/auth-form.tsx", import.meta.url), "utf8");
  assert.match(source, /const \[password, setPassword\] = useState\(""\)/);
  assert.match(source, /const \[confirmation, setConfirmation\] = useState\(""\)/);
  assert.match(source, /onChange=\{\(event\) => \{ setPassword\(event\.target\.value\); changeField\("password"\); \}\}/);
  assert.match(source, /onChange=\{\(event\) => \{ setConfirmation\(event\.target\.value\); changeField\("confirmPassword"\); \}\}/);
  assert.equal(source.includes("setConfirmation(password)"), false);
  assert.equal(source.includes("setConfirmation(event.target.value === password"), false);
  assert.match(source, /id=\{mode === "password" \? "new-password-confirm" : "register-password-confirm"\}/);
  assert.match(source, /autoComplete=\{mode === "login" \? "current-password" : "new-password"\}/);
  assert.match(source, /name="confirmPassword" type=\{showConfirmation \? "text" : "password"\} autoComplete="new-password"/);
});

test("invitation sending reports disabled configuration without claiming delivery", async () => {
  const previous = { enabled: process.env.EMAIL_ENABLED, provider: process.env.PHASE5_EMAIL_PROVIDER };
  process.env.EMAIL_ENABLED = "false";
  process.env.PHASE5_EMAIL_PROVIDER = "mailpit";
  try {
    await assert.rejects(sendInvitationEmail({ to: "member@example.test", workspaceName: "Sample", inviterName: "Admin", role: "Sales Rep", expiresAt: "2027-01-08T00:00:00.000Z", url: "http://127.0.0.1:3002/accept-invitation?token=synthetic" }), (error: unknown) => error instanceof InvitationEmailError && error.outcome === "failed" && error.code === "email_disabled");
  } finally {
    if (previous.enabled === undefined) delete process.env.EMAIL_ENABLED; else process.env.EMAIL_ENABLED = previous.enabled;
    if (previous.provider === undefined) delete process.env.PHASE5_EMAIL_PROVIDER; else process.env.PHASE5_EMAIL_PROVIDER = previous.provider;
  }
});

test("client dialogs keep required marks inline and expose restore", () => {
  const dialog = readFileSync(new URL("../../src/components/app-dialog.tsx", import.meta.url), "utf8");
  const clientsUi = readFileSync(new URL("../../src/app/[workspace]/clients/panel.tsx", import.meta.url), "utf8");
  assert.match(dialog, /onCloseRef/);
  assert.match(dialog, /input:not\(\[disabled\]\)/);
  assert.match(clientsUi, /Restore client/);
  assert.match(clientsUi, /Assigned Sales Rep/);
  assert.match(clientsUi, /<span>Company name <span className="required-mark">\*<\/span><\/span>/);
});

test("timeline, pricing and terms statuses do not label missing values as verified", async () => {
  const { timelineStatus, commercialStatus, termsStatus } = await import("../../src/lib/intake/status");
  const { missingIntakeFields, optionalMissingIntakeFields } = await import("../../src/lib/intake/validate");
  assert.equal(timelineStatus(""), "Not provided");
  assert.equal(timelineStatus("TBD"), "To be confirmed");
  assert.equal(timelineStatus("4 weeks"), "Confirmed");
  assert.equal(commercialStatus({ kind: "tbd", currency: "USD" }), "To be confirmed");
  assert.equal(commercialStatus({ kind: "fixed", currency: "USD" }), "Confirmed");
  assert.equal(termsStatus([]), "Not provided");
  assert.deepEqual(missingIntakeFields({ company_name: "Acme", estimated_pricing: "" }).includes("estimated_pricing"), false);
  assert.equal(optionalMissingIntakeFields({ estimated_pricing: "" }).includes("estimated_pricing"), true);
});

test("draft workspace archives from a basket control instead of a More actions menu", () => {
  const editor = readFileSync(new URL("../../src/app/[workspace]/proposals/[proposalId]/editor.tsx", import.meta.url), "utf8");
  assert.equal(editor.includes("More actions"), false);
  assert.equal(editor.includes("actions-dropdown"), false);
  assert.match(editor, /aria-label="Archive proposal"/);
  assert.match(editor, /<BasketIcon \/>/);
  assert.match(editor, /Reassign owner/);
  assert.match(editor, /Archive “\$\{props\.title\}”\?/);
  assert.equal(editor.includes("Archive this draft?"), false);
});

test("invitation email cannot be redirected to a non-local Mailpit host", async () => {
  const previous = { enabled: process.env.EMAIL_ENABLED, provider: process.env.PHASE5_EMAIL_PROVIDER, from: process.env.EMAIL_FROM, url: process.env.MAILPIT_API_URL };
  Object.assign(process.env, { EMAIL_ENABLED: "true", PHASE5_EMAIL_PROVIDER: "mock", EMAIL_FROM: "Proposal Platform <proposal-platform@localhost>", MAILPIT_API_URL: "http://mailpit.example.test" });
  try {
    await assert.rejects(sendInvitationEmail({ to: "member@example.test", workspaceName: "Sample", inviterName: "Admin", role: "Sales Rep", expiresAt: "2027-01-08T00:00:00.000Z", url: "http://127.0.0.1:3002/accept-invitation?token=synthetic" }), (error: unknown) => error instanceof InvitationEmailError && error.code === "mailpit_must_be_local");
  } finally {
    for (const [key, value] of [["EMAIL_ENABLED", previous.enabled], ["PHASE5_EMAIL_PROVIDER", previous.provider], ["EMAIL_FROM", previous.from], ["MAILPIT_API_URL", previous.url]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

const invitationFixture = { to: "member@example.test", workspaceName: "Sample", inviterName: "Admin", role: "Sales Rep", expiresAt: "2027-01-08T00:00:00.000Z", url: "http://127.0.0.1:3002/accept-invitation?token=synthetic" };

test("smtp invitation email reuses Gmail SMTP settings and does not call Resend", async () => {
  const previous = {
    enabled: process.env.EMAIL_ENABLED, provider: process.env.PHASE5_EMAIL_PROVIDER, from: process.env.EMAIL_FROM,
    host: process.env.SMTP_HOST, port: process.env.SMTP_PORT, user: process.env.SMTP_USER, password: process.env.SMTP_PASSWORD,
    resend: process.env.RESEND_API_KEY, mailpit: process.env.MAILPIT_API_URL,
  };
  Object.assign(process.env, {
    EMAIL_ENABLED: "true", PHASE5_EMAIL_PROVIDER: "smtp", EMAIL_FROM: "Proposal Platform <sender@example.test>",
    SMTP_HOST: "smtp.gmail.com", SMTP_PORT: "587", SMTP_USER: "sender@example.test", SMTP_PASSWORD: "test-password",
  });
  delete process.env.RESEND_API_KEY;
  delete process.env.MAILPIT_API_URL;
  const sent: { from?: string; to?: string; subject?: string; html?: string; text?: string }[] = [];
  try {
    const outcome = await sendInvitationEmail(invitationFixture, {
      async sendMail(message) {
        sent.push(message);
        return { messageId: "<invite-smtp@example.test>", accepted: [message.to], rejected: [] };
      },
    });
    assert.equal(outcome.status, "accepted");
    assert.equal(outcome.providerMessageId, "<invite-smtp@example.test>");
    assert.equal(sent[0]?.to, invitationFixture.to);
    assert.equal(sent[0]?.from, "Proposal Platform <sender@example.test>");
    assert.match(sent[0]?.subject ?? "", /You're invited to Sample/);
    assert.match(sent[0]?.html ?? "", /accept-invitation\?token=synthetic/);
    assert.match(sent[0]?.html ?? "", /font-family:Arial, sans-serif/);
    assert.match(sent[0]?.html ?? "", /font-size:18px;font-weight:700/);
    assert.match(sent[0]?.html ?? "", /You(?:'|&#39;)re invited to join Sample/);
    assert.match(sent[0]?.html ?? "", /This invitation expires on 8 Jan 2027/);
    assert.match(sent[0]?.html ?? "", /font-size:15px;line-height:1.7;color:#45405a;">This invitation expires on 8 Jan 2027/);
    assert.match(sent[0]?.html ?? "", /background:#7c3aed/);
    assert.match(sent[0]?.html ?? "", /border-radius:8px/);
    assert.match(sent[0]?.html ?? "", /Best regards,<br>The Proposal Platform Team/);
    assert.match(sent[0]?.text ?? "", /Sales Rep/);
    assert.match(sent[0]?.text ?? "", /This invitation expires on 8 Jan 2027/);
  } finally {
    for (const [key, value] of Object.entries({
      EMAIL_ENABLED: previous.enabled, PHASE5_EMAIL_PROVIDER: previous.provider, EMAIL_FROM: previous.from,
      SMTP_HOST: previous.host, SMTP_PORT: previous.port, SMTP_USER: previous.user, SMTP_PASSWORD: previous.password,
      RESEND_API_KEY: previous.resend, MAILPIT_API_URL: previous.mailpit,
    })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("smtp invitation email fails closed when SMTP settings are incomplete", async () => {
  const previous = {
    enabled: process.env.EMAIL_ENABLED, provider: process.env.PHASE5_EMAIL_PROVIDER, from: process.env.EMAIL_FROM,
    host: process.env.SMTP_HOST, port: process.env.SMTP_PORT, user: process.env.SMTP_USER, password: process.env.SMTP_PASSWORD,
  };
  Object.assign(process.env, { EMAIL_ENABLED: "true", PHASE5_EMAIL_PROVIDER: "smtp", EMAIL_FROM: "Proposal Platform <sender@example.test>", SMTP_HOST: "smtp.gmail.com", SMTP_PORT: "587", SMTP_USER: "sender@example.test" });
  delete process.env.SMTP_PASSWORD;
  try {
    await assert.rejects(sendInvitationEmail(invitationFixture), (error: unknown) => error instanceof InvitationEmailError && error.outcome === "failed" && error.code === "smtp_not_configured");
  } finally {
    for (const [key, value] of Object.entries({
      EMAIL_ENABLED: previous.enabled, PHASE5_EMAIL_PROVIDER: previous.provider, EMAIL_FROM: previous.from,
      SMTP_HOST: previous.host, SMTP_PORT: previous.port, SMTP_USER: previous.user, SMTP_PASSWORD: previous.password,
    })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("smtp invitation recipient rejection is definitive and a transport timeout stays unknown", async () => {
  const previousFrom = process.env.EMAIL_FROM;
  const previousProvider = process.env.PHASE5_EMAIL_PROVIDER;
  const previousEnabled = process.env.EMAIL_ENABLED;
  process.env.EMAIL_ENABLED = "true";
  process.env.PHASE5_EMAIL_PROVIDER = "smtp";
  process.env.EMAIL_FROM = "Proposal Platform <sender@example.test>";
  try {
    await assert.rejects(sendInvitationEmail(invitationFixture, {
      async sendMail() { return { messageId: "<rejected@example.test>", accepted: [], rejected: [invitationFixture.to] }; },
    }), (error: unknown) => error instanceof InvitationEmailError && error.outcome === "failed" && error.code === "smtp_recipient_rejected");
    await assert.rejects(sendInvitationEmail(invitationFixture, {
      async sendMail() { throw Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }); },
    }), (error: unknown) => error instanceof InvitationEmailError && error.outcome === "unknown" && error.code === "smtp_outcome_unknown");
  } finally {
    if (previousFrom === undefined) delete process.env.EMAIL_FROM; else process.env.EMAIL_FROM = previousFrom;
    if (previousProvider === undefined) delete process.env.PHASE5_EMAIL_PROVIDER; else process.env.PHASE5_EMAIL_PROVIDER = previousProvider;
    if (previousEnabled === undefined) delete process.env.EMAIL_ENABLED; else process.env.EMAIL_ENABLED = previousEnabled;
  }
});
