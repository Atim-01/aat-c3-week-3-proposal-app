# Proposal Platform

A multi-user workspace for turning verified discovery notes into structured proposals, controlled edits, independent approval, approved PDF export, and a central activity record.

The application follows the product, technical, and UI/UX baselines in `docs/01-product-requirements.html`, `docs/02-technical-architecture.html`, and `docs/03-ui-ux-design.html`. Original Koya inputs remain unchanged in `requirements/`.

## Current status

Phase 0 is complete. Phase 1 identity and tenancy are implemented and validated against the isolated local Supabase project. Proposal workflow, generation, approval, and PDF export remain for later phases. No migrations have been applied to hosted Supabase. See [implementation progress](docs/04-implementation-progress.md).

Local and automated development defaults to `AI_PROVIDER=mock`. Synthetic mock results will be clearly marked in the app. Mock mode is not an automatic production fallback. No Anthropic API call is made by startup, health checks, CI, or routine development checks.

## Prerequisites

- Node.js 22 or newer
- npm 10 or newer
- Docker Desktop for the isolated Phase 1 Supabase stack (local integration tests)
- Hosted Supabase and custom SMTP are configured by the owner; hosted migration and real delivery checks remain pending explicit hosted migration approval.
- Inngest, Anthropic, and email provider configuration are not needed for Phase 0. Real Claude integration tests require Atim's explicit budget/model/call/token approval first. Email stays disabled until sender and delivery tests are verified.

## Local setup

```powershell
Copy-Item .env.example .env.local
npm.cmd ci
npm.cmd run dev
```

Open `http://localhost:3000`. `.env.local` is ignored by Git. Leave `AI_PROVIDER=mock` for local development. Do not put provider secrets in `NEXT_PUBLIC_*` variables. For app auth flows, set the local API URL and publishable key from local Supabase status in your process environment; do not copy local secret keys into app configuration.

## Checks

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run build
```

CI runs lint, typecheck, and build after `npm ci`. Phase 1 integration tests use independent verified synthetic users against local Supabase:

```powershell
npm.cmd --cache .npm-cache exec --yes --package supabase@3.8.0 -- supabase start
npm.cmd --cache .npm-cache exec --yes --package supabase@3.8.0 -- supabase db reset
npm.cmd run test:phase1
```

The script captures local status values in process-only environment variables and does not print or save them. Local confirmation mail is captured by Mailpit. The project uses ports 55430–55436, separate from the existing Postgres, Redis, and Azurite services. Never use `--remote` for these commands.

## Database and integrations

Database migrations live in `supabase/migrations/`. The Phase 1 identity/tenancy migration has been applied only to the isolated local stack. It is prepared but not applied to hosted Supabase; hosted migration requires Atim's explicit approval. Use local/isolated Supabase for development and integration tests. Never apply migrations to hosted environments without owner authorization.

The intended stack is Next.js App Router, TypeScript, Tailwind, Zod, Supabase Auth/PostgreSQL/private Storage, a server-only Anthropic adapter, durable operations/outbox, server-rendered PDF, and optional verified email. See the architecture document for exact invariants and service boundaries.

## Deployment plan

Deployment is not configured or authorized. Once the identity/draft vertical path is ready, confirm hosting and Supabase project access, set HTTPS and auth callback allowlists, configure managed secrets, apply reviewed migrations to an isolated staging project, and test using separate synthetic accounts. Deploy only with Atim's authorization. The public link, provider readiness, and private-browser verification are still pending.

## Known limits

- Phase 1 includes auth and workspace access; proposal workflow is not implemented yet.
- Hosted registration, confirmation delivery, recovery delivery, and hosted invitation flow have not been tested. Gmail SMTP was configured by the owner, but hosted checks wait for migration approval.
- Local synthetic test accounts and data are disposable. No real client data, proposal records, PDF artifacts, or real Claude sample exist.
- The official project testing evidence/reflection form has not been supplied; the progress log currently maps evidence to the available specifications.
