# Proposal Platform

A multi-user workspace for turning verified discovery notes into structured proposals, controlled edits, independent approval, approved PDF export, and a central activity record.

The application follows the product, technical, and UI/UX baselines in `docs/01-product-requirements.html`, `docs/02-technical-architecture.html`, and `docs/03-ui-ux-design.html`. Original Koya inputs remain unchanged in `requirements/`.

## Current status

Phase 0 foundation is complete. Identity, tenant enforcement, proposal workflow, generation, approval, and PDF export are not implemented yet. No test results are claimed for these features. See [implementation progress](docs/04-implementation-progress.md).

Local and automated development defaults to `AI_PROVIDER=mock`. Synthetic mock results will be clearly marked in the app. Mock mode is not an automatic production fallback. No Anthropic API call is made by startup, health checks, CI, or routine development checks.

## Prerequisites

- Node.js 22 or newer
- npm 10 or newer
- A Supabase project and SMTP configuration will be needed for hosted identity/tenancy work (Phase 1). They are not required to inspect the current foundation scaffold.
- Inngest, Anthropic, and email provider configuration are not needed for Phase 0. Real Claude integration tests require Atim's explicit budget/model/call/token approval first. Email stays disabled until sender and delivery tests are verified.

## Local setup

```powershell
Copy-Item .env.example .env.local
npm.cmd ci
npm.cmd run dev
```

Open `http://localhost:3000`. `.env.local` is ignored by Git. Leave `AI_PROVIDER=mock` for local development. Do not put provider secrets in `NEXT_PUBLIC_*` variables.

## Checks

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run build
```

CI runs the same checks after `npm ci`. Unit, PostgreSQL/RLS integration, and Playwright tests will be added alongside the relevant phases; no test script is claimed before those suites exist.

## Database and integrations

Database migrations live in `supabase/migrations/`; local synthetic seed data, if added, will live in `supabase/seed.sql`. Phase 0 does not yet include an application schema or require a production database mutation. Use a local/isolated Supabase project for development and integration tests. Never apply migrations to production without owner authorization.

The intended stack is Next.js App Router, TypeScript, Tailwind, Zod, Supabase Auth/PostgreSQL/private Storage, a server-only Anthropic adapter, durable operations/outbox, server-rendered PDF, and optional verified email. See the architecture document for exact invariants and service boundaries.

## Deployment plan

Deployment is not configured or authorized. Once the identity/draft vertical path is ready, confirm hosting and Supabase project access, set HTTPS and auth callback allowlists, configure managed secrets, apply reviewed migrations to an isolated staging project, and test using separate synthetic accounts. Deploy only with Atim's authorization. The public link, provider readiness, and private-browser verification are still pending.

## Known limits

- Phase 0 only: the home page is a foundation screen, not a functioning proposal workflow.
- Supabase credentials, project, SMTP, job runner, Claude model access/budget, email sender, and hosting readiness have not been verified.
- No migrations, seeded user accounts, proposal records, PDF artifacts, real Claude sample, or live test evidence exist yet.
- The official project testing evidence/reflection form has not been supplied; the progress log currently maps evidence to the available specifications.
