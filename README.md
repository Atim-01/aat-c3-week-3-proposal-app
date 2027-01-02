# Proposal Platform

Multi-user proposal workspaces built on Next.js, Supabase Auth/PostgreSQL/private Storage, and Inngest. Phase 0 through Phase 5 have local implementations. Phase 3 adds durable AI generation and candidate editing; Phase 4 adds independent approval and immutable PDF export; Phase 5 adds explicit release records, safe delivery intents and operational visibility. Hosted Phase 3–5 migrations, real Claude, live email, deployment, and browser acceptance remain pending. The approved Northstar frontend is implemented in the existing Next.js application; four-role browser verification is still pending because the guarded local Phase 5 environment was unavailable during this pass.

Product and architecture sources are in `requirements/` and `docs/01-product-requirements.html` through `docs/03-ui-ux-design.html`. The current implementation and test evidence are tracked in [docs/04-implementation-progress.md](docs/04-implementation-progress.md).

## Local setup

Requirements: Node.js 22+, npm 10+, and Docker Desktop. Keep the existing owner-managed `.env.local` untouched; it may contain hosted Supabase values. The Phase 3 launcher verifies the local Supabase API target before starting Next.js and supplies mock-only, process-scoped overrides.

1. Start the configured isolated local Supabase stack if it is stopped. This repository expects API `http://127.0.0.1:55431`, Studio `http://127.0.0.1:55433`, and Mailpit `http://127.0.0.1:55434`.
2. Apply pending local migrations without resetting data:

   ```powershell
   npm.cmd --cache .npm-cache exec --yes --package supabase@3.8.0 -- supabase migration up
   ```

   Before running that command, verify `supabase status --output json` reports API `http://127.0.0.1:55431`. Do not add `--remote`.
3. In one terminal, start the application:

   ```powershell
   npm.cmd run dev:phase3:local
   ```

   It opens at `http://127.0.0.1:3001`. The launcher sets `AI_PROVIDER=mock`, `INNGEST_DEV=1`, `APP_URL=http://127.0.0.1:3001`, and local Supabase credentials in the child process only. It stops if the local API target differs.
4. In a second terminal, start the local Inngest Dev Server:

   ```powershell
   npm.cmd run inngest:dev
   ```

   Inngest is local at `http://127.0.0.1:8288`; the command uses the SDK endpoint at port 3001. It must not send local events to Inngest Cloud.

See [the Phase 3 setup and validation runbook](docs/phase3-setup-and-validation.md) for migration replay, operation recovery, browser checks and limitations.

## Providers and safety

Local, CI and test runs use a deterministic synthetic provider. The visible editor identifies mock output as synthetic. Mock usage is not a Claude charge. Production mode does not fall back to mock: it requires server-only Anthropic configuration, an approved model ID, database-enforced budgets and the signed Inngest endpoint. No real Anthropic request was made for this phase. Real-Claude acceptance evidence remains pending separate owner approval.

Inngest event bodies contain only generation operation IDs. The database stores the operation, outbox, usage record and candidate separately. Candidate acceptance is explicit and checks membership, proposal owner, current version, editing lease, fencing token, revision, owner epoch and context fingerprint. Canonical pricing, timeline labeling and terms are application-controlled.

Hosted migrations have not been applied for Phase 3. Do not use `supabase migration up --remote`, `supabase db push`, deploy, or create paid resources from this checkout without explicit owner authorization. No email delivery is enabled by Phase 3.

## Phase 4 local review and PDF validation

Phase 4 adds independent review, immutable submitted versions, explicit revision creation, and a server-rendered private PDF artifact. The compact review and export controls use the existing interface. The PDF uses PDFKit 0.21.0 with the bundled Hanken Grotesk and Inter fonts; it is generated from the frozen snapshot and canonical pricing. Export does not send email or release a proposal to a client.

Use `npm.cmd run build:phase4:local` for the optimized build with process-only settings after it verifies the owner-local Supabase target. `npm.cmd run test:phase4:unit` runs deterministic PDF validation. `npm.cmd run test:phase4:integration` uses only the dedicated disposable Supabase project `proposal-platform-phase3-replay-20261230` at `127.0.0.1:57141`; it verifies that identity before any writes and resets only that disposable stack. It performs Phase 1–4 replay and synthetic regression checks. Never point that destructive test command at the owner stack or a hosted project.

See [the Phase 4 setup and validation runbook](docs/phase4-setup-and-validation.md) for the local approval flow, artifact recovery, migration fingerprints, and actual test evidence. Hosted Phase 3 and Phase 4 migrations still require separate review and owner approval.

## Phase 5 local delivery and operations

Phase 5 keeps the existing interface and adds a frozen recipient/message snapshot, explicit external-delivery recording, a durable email intent/outbox/worker path, safe unknown-outcome resolution, and a role-scoped operations view. Local runs keep the synthetic mock provider. Production proposal email can use Gmail SMTP through Nodemailer when `EMAIL_ENABLED=true` and `PHASE5_EMAIL_PROVIDER=smtp`. Workspace invitation emails reuse that same Gmail SMTP configuration. Invitation and proposal SMTP messages share one branded HTML layout and keep the original plain-text content as the text alternative. Export/download does not release a proposal. A proposal becomes `released` only after provider acceptance or an authorized, explicitly confirmed external-delivery record. SMTP acceptance is recorded as Sent and is not proof of client receipt. Supabase authentication emails are unchanged.

Workflow notifications reuse the same Gmail SMTP settings and branded layout. After a successful assignment, submission, resubmission, reviewer reassignment, or review decision, the application emails the newly assigned Sales Rep, assigned reviewer, or proposal creator. Duplicate sends and self-notifications are skipped. Email failure does not undo the workflow action. Manual client proposal delivery is unchanged. Apply the additive local migration `20270102030000_workflow_email_notifications.sql` before using this flow. Hosted databases are not migrated without owner approval.

The dedicated Phase 5 test stack is `proposal-platform-phase5-replay-20261231` at Supabase API `http://127.0.0.1:57341`, database port `57342`, browser app `http://localhost:3002`, and local Inngest `http://127.0.0.1:8289`. Its guarded script verifies the project ID, active API/database target, Docker label, all 16 prior migration fingerprints and exact 22-migration replay before synthetic writes. It resets only that named disposable project.

```powershell
npm.cmd run test:phase5:unit
npm.cmd run test:phase5:integration
npm.cmd run build:phase5:local
```

Required production SMTP variables: `EMAIL_ENABLED`, `PHASE5_EMAIL_PROVIDER=smtp`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, and `EMAIL_FROM`. Keep `EMAIL_ENABLED=false` until those values are configured.

Use `npm.cmd run dev:phase5:local` to start the existing app on port 3002 with process-only local Supabase settings, mock AI, local Inngest and live email disabled. Open `http://localhost:3002`. In a second terminal run `npm.cmd run inngest:dev:phase5`. Both commands fail closed if the isolated Supabase identity/target or app ports are wrong. They do not read or replace `.env.local`. Supabase, Inngest and Mailpit stay on their existing `127.0.0.1` ports.

See [the Phase 5 setup and validation runbook](docs/phase5-setup-and-validation.md), [the hosted and final-release gates](docs/phase5-hosted-and-release-validation.md), and [the T01–T07 / edge-case evidence matrix](docs/phase5-evidence-matrix.md). Phase 5 is a local implementation checkpoint, not deployed acceptance. No hosted Phase 3–5 migrations, real Claude request, real email, Inngest Cloud event, or deployment is included.

## Duplicate intake

A readable proposal can be duplicated from the proposal list or workspace. Duplication copies the saved intake and verified pricing into a new independent draft owned by the person who duplicated it. The default title is `{title} (copy)`. Generated proposal text, supporting files, review, approval, PDF and delivery stay on the original. The new draft starts at version 1, revision 0, with an empty proposal document.

The Duplicate intake control follows the current create UI and is hidden for administrators. The database still requires a readable source, an active usable client, and a valid committed intake/commercial payload. Apply the additive local migrations `20270101200000_duplicate_proposal_intake.sql` and `20270101201000_duplicate_proposal_intake_qualify.sql` before using this flow. Hosted databases are not migrated without owner approval.

## Client assignment

Owners, admins and sales managers can assign an existing client to an active Sales Rep in the same workspace from the Create Client and Edit Client forms. Sales Reps can see clients they created or are assigned to, and they can start proposals for those clients. Existing client records stay unassigned until someone with assignment permission chooses a Sales Rep. Apply the additive local migration `20270102020000_client_sales_rep_assignment.sql` before using this flow. Hosted databases are not migrated without owner approval.

## Workspace generation reservation

Saving a workspace monthly AI cap now copies the already configured project per-operation reservation onto that workspace when the workspace reservation is still unset. New workspaces inherit the same project value. Monthly caps, project caps and the generation budget check are unchanged. Apply the additive migration `20270102040000_inherit_workspace_operation_budget.sql` before using this flow. The hosted production database received this migration after owner approval.

## Pricing and commercial terms

Intake pricing notes and included supporting documents are read automatically. When the extracted amounts, totals, payment schedule and validity agree, those values are saved and shown without an extra confirmation step. The salesperson is asked to intervene only when sources disagree, or when a required amount, payment schedule or validity period is missing. Investment and Terms keep the same section-version controls as the other proposal sections. Apply the additive local migrations `20270102050000_section_versions_and_commercial_terms.sql` and `20270102060000_select_refreshed_commercial_sections.sql` before using this flow. Hosted databases are not migrated without owner approval.

## Validation commands

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run build:phase3:local
npm.cmd run test:phase3:unit
node --conditions=react-server --import tsx --test tests/unit/commercial-editor.test.ts
npm.cmd run test:phase4:unit
npm.cmd run test:phase5:unit
npm.cmd run test:workflow-notifications
npm.cmd run test:phase2:recovery
npm.cmd run test:duplicate-proposal
git diff --check
```

Phase 3 migration replay and authenticated integration tests use a separate disposable local Supabase project with a unique project ID and port range. They do not reset the existing owner local project. Actual completed and blocked checks are recorded in the progress log and runbook.
