import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { dashboardErrorResponse } from "../../src/lib/dashboard/errors";
import { dashboardMetricsForRole, visibleDashboardMetrics } from "../../src/lib/dashboard/metrics";
import { InvitationEmailError, sendInvitationEmail } from "../../src/lib/invitations/email";

test("dashboard permission errors remain denied and infrastructure errors are retryable", () => {
  assert.deepEqual(dashboardErrorResponse("42501"), { status: 403, error: "You don't have access to these workspace statistics." });
  assert.deepEqual(dashboardErrorResponse("42P01"), { status: 503, error: "Workspace statistics are temporarily unavailable." });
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
