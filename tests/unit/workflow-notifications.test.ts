import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { renderWorkflowNotificationEmail, sendWorkflowNotificationEmail, WorkflowEmailError, workflowActionPath } from "../../src/lib/notifications/email";

const base = {
  to: "rep@example.test",
  workspaceName: "Northstar Sales",
  actorName: "Alex Manager",
  clientName: "Acme & Co",
  proposalTitle: "Acme rollout",
  feedback: "",
  url: "http://127.0.0.1:3002/northstar/clients",
};

test("workflow emails reuse the branded layout, 15px body text, performer, client and action button", () => {
  const assigned = renderWorkflowNotificationEmail({ ...base, kind: "client.assigned" });
  assert.match(assigned.subject, /Acme & Co was assigned to you/);
  assert.match(assigned.html, /font-size:15px;line-height:1.7;color:#45405a;">Alex Manager assigned Acme &amp; Co to you in Northstar Sales\./);
  assert.match(assigned.html, /View client/);
  assert.match(assigned.html, /http:\/\/127\.0\.0\.1:3002\/northstar\/clients/);
  assert.match(assigned.html, /background:#7c3aed/);
  assert.equal(assigned.html.includes("<Acme"), false);

  const submitted = renderWorkflowNotificationEmail({ ...base, kind: "proposal.submitted", url: "http://127.0.0.1:3002/northstar/review/p1/v1" });
  assert.match(submitted.html, /Alex Manager submitted Acme rollout for Acme &amp; Co for your review/);
  assert.match(submitted.html, /Review proposal/);
  assert.match(submitted.text, /Proposal: Acme rollout/);

  const resubmitted = renderWorkflowNotificationEmail({ ...base, kind: "proposal.resubmitted", url: "http://127.0.0.1:3002/northstar/review/p1/v2" });
  assert.match(resubmitted.subject, /resubmitted for review/);
  assert.match(resubmitted.html, /resubmitted Acme rollout/);

  const reassigned = renderWorkflowNotificationEmail({ ...base, kind: "proposal.reviewer_reassigned", url: "http://127.0.0.1:3002/northstar/review/p1/v1" });
  assert.match(reassigned.html, /assigned you to review Acme rollout for Acme &amp; Co/);

  const changes = renderWorkflowNotificationEmail({ ...base, kind: "proposal.changes_requested", feedback: "Please confirm the timeline.", url: "http://127.0.0.1:3002/northstar/proposals/p1" });
  assert.match(changes.html, /requested changes on Acme rollout/);
  assert.match(changes.html, /Reviewer feedback: Please confirm the timeline\./);
  assert.match(changes.html, /Open proposal/);

  const approved = renderWorkflowNotificationEmail({ ...base, kind: "proposal.approved", url: "http://127.0.0.1:3002/northstar/proposals/p1" });
  assert.match(approved.html, /ready for PDF export and delivery/);

  const rejected = renderWorkflowNotificationEmail({ ...base, kind: "proposal.rejected", feedback: "Scope is outside current services.", url: "http://127.0.0.1:3002/northstar/proposals/p1" });
  assert.match(rejected.html, /rejected Acme rollout/);
  assert.match(rejected.html, /Reviewer feedback: Scope is outside current services\./);
});

test("workflow action paths stay inside the workspace", () => {
  assert.equal(workflowActionPath("client.assigned", "northstar", null, null), "/northstar/clients");
  assert.equal(workflowActionPath("proposal.submitted", "northstar", "p1", "v1"), "/northstar/review/p1/v1");
  assert.equal(workflowActionPath("proposal.resubmitted", "northstar", "p1", "v2"), "/northstar/review/p1/v2");
  assert.equal(workflowActionPath("proposal.reviewer_reassigned", "northstar", "p1", "v1"), "/northstar/review/p1/v1");
  assert.equal(workflowActionPath("proposal.changes_requested", "northstar", "p1", "v1"), "/northstar/proposals/p1");
  assert.equal(workflowActionPath("proposal.approved", "northstar", "p1", "v1"), "/northstar/proposals/p1");
  assert.equal(workflowActionPath("proposal.rejected", "northstar", "p1", "v1"), "/northstar/proposals/p1");
});

test("smtp workflow email reuses Gmail SMTP settings", async () => {
  const previous = {
    enabled: process.env.EMAIL_ENABLED, provider: process.env.PHASE5_EMAIL_PROVIDER, from: process.env.EMAIL_FROM,
    host: process.env.SMTP_HOST, port: process.env.SMTP_PORT, user: process.env.SMTP_USER, password: process.env.SMTP_PASSWORD,
  };
  Object.assign(process.env, {
    EMAIL_ENABLED: "true", PHASE5_EMAIL_PROVIDER: "smtp", EMAIL_FROM: "Proposal Platform <sender@example.test>",
    SMTP_HOST: "smtp.gmail.com", SMTP_PORT: "587", SMTP_USER: "sender@example.test", SMTP_PASSWORD: "test-password",
  });
  const sent: { to?: string; subject?: string; html?: string }[] = [];
  try {
    const outcome = await sendWorkflowNotificationEmail({ ...base, kind: "proposal.approved", url: "http://127.0.0.1:3002/northstar/proposals/p1" }, {
      async sendMail(message) {
        sent.push(message);
        return { messageId: "<workflow-smtp@example.test>", accepted: [message.to], rejected: [] };
      },
    });
    assert.equal(outcome.status, "accepted");
    assert.equal(sent[0]?.to, base.to);
    assert.match(sent[0]?.html ?? "", /font-size:15px;line-height:1.7/);
  } finally {
    for (const [key, value] of Object.entries({
      EMAIL_ENABLED: previous.enabled, PHASE5_EMAIL_PROVIDER: previous.provider, EMAIL_FROM: previous.from,
      SMTP_HOST: previous.host, SMTP_PORT: previous.port, SMTP_USER: previous.user, SMTP_PASSWORD: previous.password,
    })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test("workflow email stays off when sending is disabled", async () => {
  const previous = process.env.EMAIL_ENABLED;
  process.env.EMAIL_ENABLED = "false";
  try {
    await assert.rejects(
      sendWorkflowNotificationEmail({ ...base, kind: "client.assigned" }),
      (error: unknown) => error instanceof WorkflowEmailError && error.outcome === "failed" && error.code === "email_disabled",
    );
  } finally {
    if (previous === undefined) delete process.env.EMAIL_ENABLED; else process.env.EMAIL_ENABLED = previous;
  }
});

test("workflow routes notify after committed actions and keep assignment, auth and client delivery unchanged", () => {
  const clients = readFileSync(new URL("../../src/app/api/organizations/[orgId]/clients/route.ts", import.meta.url), "utf8");
  const client = readFileSync(new URL("../../src/app/api/organizations/[orgId]/clients/[clientId]/route.ts", import.meta.url), "utf8");
  const submit = readFileSync(new URL("../../src/app/api/organizations/[orgId]/proposals/[proposalId]/submission/route.ts", import.meta.url), "utf8");
  const review = readFileSync(new URL("../../src/app/api/organizations/[orgId]/review/[proposalId]/[versionId]/route.ts", import.meta.url), "utf8");
  const delivery = readFileSync(new URL("../../src/app/api/organizations/[orgId]/proposals/[proposalId]/delivery/route.ts", import.meta.url), "utf8");
  const invitations = readFileSync(new URL("../../src/lib/invitations/email.ts", import.meta.url), "utf8");
  const migration = readFileSync(new URL("../../supabase/migrations/20270102030000_workflow_email_notifications.sql", import.meta.url), "utf8");
  const assignment = readFileSync(new URL("../../supabase/migrations/20270102020000_client_sales_rep_assignment.sql", import.meta.url), "utf8");
  assert.match(clients, /notifyWorkflowEvent/);
  assert.match(client, /notifyWorkflowEvent/);
  assert.match(submit, /proposal\.submitted/);
  assert.match(review, /proposal\.changes_requested/);
  assert.match(review, /proposal\.approved/);
  assert.match(review, /proposal\.rejected/);
  assert.match(review, /proposal\.reviewer_reassigned/);
  assert.equal(delivery.includes("notifyWorkflowEvent"), false);
  assert.match(invitations, /sendInvitationEmail/);
  assert.match(migration, /self_notification/);
  assert.match(migration, /unique \(org_id, idempotency_key\)/);
  assert.match(migration, /WORKFLOW_EMAIL_ACCEPTED/);
  assert.equal(assignment.includes("notifyWorkflowEvent"), false);
});
