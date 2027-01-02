# Proposal Platform

Proposal Platform helps sales teams turn client notes into reviewed, client-ready proposals. A Sales Rep enters the client's needs, Claude drafts the proposal, a second person approves it, and the approved version is downloaded as a PDF or emailed to the client.

**Live app:** <https://aat-c3-week-3-proposal-app-five.vercel.app>

Built by Atim Edubio for Week 3 of the Koya AI Automation Developer Program.

## Contents

- [How it works](#how-it-works)
- [Features](#features)
- [Roles and permissions](#roles-and-permissions)
- [Technology](#technology)
- [Run it locally](#run-it-locally)
- [Environment variables](#environment-variables)
- [Testing](#testing)
- [Deployment](#deployment)
- [Project structure](#project-structure)
- [Security and data rules](#security-and-data-rules)
- [Current status and limitations](#current-status-and-limitations)
- [Troubleshooting](#troubleshooting)
- [Further documentation](#further-documentation)

## How it works

1. **Intake:** choose a client, enter the requirements and pricing, and attach supporting documents if you have them.
2. **Generate:** Claude drafts ten proposal sections. You decide whether to use the draft.
3. **Edit:** change the text yourself, or ask for a new version of one section.
4. **Submit:** choose a reviewer. The version is then locked.
5. **Review:** the assigned reviewer approves it, requests changes or rejects it. Changes are made in a new version, which needs a new review.
6. **Deliver:** download the approved PDF, email it to the client, or record that you sent it another way.

Each step is kept in the proposal's history.

## Features

- **Workspaces:** email sign-up, password reset, invitations, four roles and separate data for each workspace.
- **Clients:** client records that can be assigned to a Sales Rep.
- **Intake:** guided form with autosave and CSV import. Up to five supporting files (PDF, DOCX, TXT or Markdown), 10 MB each.
- **Pricing:** amounts are read from the intake and documents, and totals are calculated by the server. The author is asked only when something is missing or conflicting.
- **AI editor:** full drafts, single-section regeneration, section versions and warnings about missing or unsupported information.
- **Safe editing:** one active editor at a time, with protection against overwriting newer work.
- **Independent review:** the author must choose the reviewer. Reviewers decide section by section, and requested changes are tracked until they are addressed.
- **PDF and email:** branded PDFs built from the exact approved version, sent through Gmail SMTP.
- **Notifications:** emails for client assignments, submissions, reviewer changes and decisions.
- **Oversight:** dashboard, proposal history, audit log, AI usage and budget limits, and an operations page for failed jobs.
- **Duplicate intake:** start a new draft from an existing proposal's intake and pricing.

## Roles and permissions

| Action | Owner | Admin | Sales Manager | Sales Rep |
|---|:---:|:---:|:---:|:---:|
| View all workspace proposals | Yes | Yes | Yes | Own only |
| Edit and submit proposals they own | Yes | Yes | Yes | Yes |
| Review a proposal assigned to them | Yes | No | Yes | No |
| Reassign a reviewer or proposal owner | Yes | Yes | No | No |
| Assign clients to Sales Reps | Yes | Yes | Yes | No |
| Download or email an approved proposal | Yes | Yes | Yes | Own only |
| Manage team, settings and audit log | Yes | Yes | No | No |
| View operations | Yes | Yes | Yes | No |

Nobody can review a proposal they created, own or contributed to. These rules are enforced by the server and database, not only by the interface.

## Technology

| Area | Tool |
|---|---|
| Web app and API | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4 |
| Sign-in, database and file storage | Supabase (Auth, PostgreSQL with row-level security, private Storage) |
| AI | Anthropic Claude, called only from the server |
| Background jobs | Inngest |
| PDF and email | PDFKit, Nodemailer with Gmail SMTP |
| Validation | Zod |
| Hosting and CI | Vercel, GitHub Actions |

## Run it locally

Local runs use synthetic AI responses, so they cost nothing and need no Anthropic key.

### Requirements

- Node.js 22 or later, with npm
- Docker Desktop, running
- Windows PowerShell, which the local scripts use

### Steps

1. Clone the repository and install its packages:

   ```powershell
   git clone https://github.com/Atim-01/aat-c3-week-3-proposal-app.git
   cd aat-c3-week-3-proposal-app
   npm.cmd ci
   ```

2. Start the local Supabase stack, then apply any pending migrations:

   ```powershell
   npm.cmd --cache .npm-cache exec --yes --package supabase@3.8.0 -- supabase start
   npm.cmd --cache .npm-cache exec --yes --package supabase@3.8.0 -- supabase migration up
   ```

   Do not add `--remote`; that targets the hosted database.

3. Start the app:

   ```powershell
   npm.cmd run dev:phase3:local
   ```

   The script confirms that it is using the local database and sets the local values itself. You do not need an `.env.local` file, and an existing one is not changed.

4. In a second terminal, start the background jobs:

   ```powershell
   npm.cmd run inngest:dev
   ```

5. Open <http://127.0.0.1:3001>, register, and open the confirmation email in Mailpit at <http://127.0.0.1:55434>. Then create a workspace.

To try the review step, invite a second account as a Sales Manager. Authors cannot approve their own work.

### Local addresses

| Service | Address |
|---|---|
| App | <http://127.0.0.1:3001> |
| Supabase API | <http://127.0.0.1:55431> |
| Supabase Studio | <http://127.0.0.1:55433> |
| Mailpit (local email inbox) | <http://127.0.0.1:55434> |
| Inngest | <http://127.0.0.1:8288> |

The `*:phase5:local` scripts use a separate test stack. See the [Phase 5 setup guide](docs/phase5-setup-and-validation.md).

## Environment variables

The local script above sets what it needs. For a hosted deployment, use [.env.example](.env.example) as the template and store the values in the hosting provider. Never commit real values.

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase project address and public key |
| `SUPABASE_SECRET_KEY` | Supabase server key. **Secret** |
| `APP_URL` | Public address of the app, used in links |
| `AI_PROVIDER` | `mock` for synthetic responses, `anthropic` for real Claude calls |
| `ANTHROPIC_API_KEY` | Claude key. **Secret** |
| `CLAUDE_MODEL_ID` | Claude model to use |
| `CLAUDE_MAX_INPUT_TOKENS`, `CLAUDE_MAX_OUTPUT_TOKENS`, `CLAUDE_TIMEOUT_MS` | Limits for each request |
| `CLAUDE_INPUT_PRICE_MICROS_PER_MILLION`, `CLAUDE_OUTPUT_PRICE_MICROS_PER_MILLION` | Model prices, used for budget tracking |
| `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY` | Background job keys. **Secret** |
| `APP_INNGEST_EVENT_KEY`, `APP_INNGEST_SIGNING_KEY` | Optional replacements for the two keys above. **Secret** |
| `INNGEST_DEV` | `1` for local development only; leave unset in production |
| `EMAIL_ENABLED` | `true` to send real email |
| `PHASE5_EMAIL_PROVIDER` | `smtp` for real proposal email, `mock` for tests, `disabled` for none |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `EMAIL_FROM` | Email server and sender |
| `SMTP_PASSWORD` | Email password or app password. **Secret** |

Real Claude calls also need AI budgets to be configured in the database. If Claude is not configured in production, generation shows an error; it never falls back to synthetic text.

## Testing

Automated tests never call Claude or send real email.

```powershell
# Code checks
npm.cmd run lint
npm.cmd run typecheck

# All unit tests
node --conditions=react-server --import tsx --test tests/unit/*.test.ts tests/unit/*.test.mjs
```

These integration tests need the local Supabase stack. They undo their own changes:

```powershell
node tests/integration/reviewer-assignment.mjs
node tests/integration/section-review-drafts.mjs
node tests/integration/revision-change-requests.mjs
node tests/integration/proposal-delivery.mjs
node tests/integration/optional-supporting-documents.mjs
node tests/integration/attention-acknowledgements.mjs
```

To make a production build against the local stack, run `npm.cmd run build:phase3:local`.

> **Warning:** `test:phase3:integration`, `test:phase4:integration` and `test:phase5:integration` reset their own dedicated test databases. Read the matching setup guide first, and never point them at another database.

GitHub Actions runs lint, type checks, selected unit tests and a production build on every push to `main` and every pull request.

## Deployment

The app runs on Vercel, and a push to `main` deploys to production. For a new environment:

1. Create a Supabase project, link it with the Supabase CLI, and apply `supabase/migrations/`.
2. Add the app's address and its `/auth/callback` path to the allowed redirect URLs in Supabase Auth.
3. Create a Vercel project from this repository and add the environment variables.
4. Connect Inngest to `https://<your-app>/api/inngest`.
5. Configure the AI budgets, then turn on real Claude calls and email when you are ready.

Preview database changes with `supabase db push --dry-run` before applying them. Production migrations and other production changes need the project owner's approval.

## Project structure

```text
src/app/              Pages and API routes
src/components/       Shared interface components
src/lib/              Business logic: AI, proposals, PDF, email, jobs, files
supabase/migrations/  Database schema, permissions and functions
supabase/templates/   Sign-in email templates
tests/                Unit and integration tests
scripts/              Local setup, build and test scripts
docs/                 Specifications, setup guides and progress log
requirements/         Original Koya brief and templates
```

## Security and data rules

- Workspaces cannot see each other's data. The database enforces this with row-level security.
- Submitted versions cannot be edited, and an approval applies only to the exact version reviewed.
- Files and PDFs are private, and every download is permission-checked.
- Uploaded documents and AI output are treated as untrusted content, not instructions.
- AI text cannot change confirmed prices.
- AI spending is limited by workspace and project budgets.
- If the result of an email or AI request is unknown, it is not retried automatically. This avoids duplicate sends and charges.

To report a security problem, contact the project owner privately instead of opening a public issue.

## Current status and limitations

As of 2 January 2027, the app is live with all 47 database migrations applied. Real Claude generation, notification email and proposal email have all been used in production.

- Some required scenarios and edge cases still lack full production evidence. The [evidence matrix](docs/phase5-evidence-matrix.md) dates from 31 December 2026; the [progress log](docs/04-implementation-progress.md) has later results.
- There is no automated browser test suite. Browser checks so far were run separately.
- "Sent" means the email server accepted the message, not that the client received it.
- Scanned documents without readable text cannot be used. Upload a text-based version.
- Reloading a first draft before submission clears the chosen reviewer, so choose again.

## Troubleshooting

| Problem | What to do |
|---|---|
| PowerShell blocks `npm` | Use `npm.cmd`, as shown above. |
| The local script stops before starting | Check that Docker Desktop and the local Supabase stack are running. |
| No confirmation email locally | Look in Mailpit at <http://127.0.0.1:55434>. |
| Generation or PDF stays queued | Check that `npm.cmd run inngest:dev` is running. |
| No reviewer is listed | Add an active Owner or Sales Manager who has not worked on the proposal. |
| The draft is read-only | Another session may be editing it. Only the assigned owner can take over. |

## Further documentation

- [Product requirements](docs/01-product-requirements.html), [technical architecture](docs/02-technical-architecture.html) and [UI/UX design](docs/03-ui-ux-design.html)
- [Progress log and test evidence](docs/04-implementation-progress.md)
- Setup guides: [Phase 3, AI generation](docs/phase3-setup-and-validation.md), [Phase 4, review and PDF](docs/phase4-setup-and-validation.md) and [Phase 5, delivery](docs/phase5-setup-and-validation.md)
- [Original Koya brief](requirements/PRD.md)
- [Instructions for coding agents](AGENTS.md)
