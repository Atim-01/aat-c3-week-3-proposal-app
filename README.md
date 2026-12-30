# Proposal Platform

A multi-user workspace for verified client intake and secure proposal drafts. Client records and drafts are tenant-scoped; one assigned owner edits each current version through a database-enforced lease and revision check.

The product follows `docs/01-product-requirements.html`, `docs/02-technical-architecture.html`, and `docs/03-ui-ux-design.html`. Original Koya inputs remain unchanged in `requirements/`.

## Current status

Phases 0 and 1 are complete. Phase 2 client management, proposal intake, autosave, lock fencing, reassignment, private-file routes, and commercial validation are implemented. Phase 2 migrations are applied only to the isolated local database. The hosted preflight found seven Phase 2 migrations pending on `proposal-platform` (`aqzcckdcstatiqhqqdmp`); no Phase 2 hosted migration has been applied. Phase 3 generation, approval, PDF export, and delivery are out of scope here. See [implementation progress](docs/04-implementation-progress.md).

Development and automated suites use `AI_PROVIDER=mock`. No Anthropic request is made by app startup, health checks, CI, or these tests. Real Claude generation is not implemented in Phase 2.

## Prerequisites

- Node.js 22 or newer and npm 10 or newer.
- Docker Desktop for the isolated local Supabase project.
- Hosted Supabase and custom SMTP are configured by the owner. Hosted Phase 2 application requires a separately reviewed dry-run and explicit approval.
- No Claude, Inngest, or email-delivery configuration is required for Phase 2.

## Local setup

```powershell
Copy-Item .env.example .env.local
npm.cmd ci
npm.cmd --cache .npm-cache exec --yes --package supabase@3.8.0 -- supabase start
npm.cmd run dev
```

Open `http://localhost:3000`. `.env.local` is ignored by Git. Keep `AI_PROVIDER=mock`. For app authentication, set the local API URL and publishable key in the process environment using the local Supabase status output; do not copy local secret keys into app configuration.

## Validation

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run build
npm.cmd run test:phase1
npm.cmd run test:phase2
```

Phase 2 migrations are additive and can be applied locally without resetting Phase 1 records:

```powershell
npm.cmd --cache .npm-cache exec --yes --package supabase@3.8.0 -- supabase migration up
```

The integration scripts capture local URL/key values in process-only environment variables and do not print or save them. Local email confirmation is captured by Mailpit. This project uses ports 55430–55436, separate from existing Postgres, Redis, and Azurite services. Never use `--remote` for local development or tests.

## Database, files, and hosted boundary

Version-controlled migrations are in `supabase/migrations/`. Phase 1 and Phase 2 SQL are applied to the isolated local database. The Phase 2 migration history and `supabase db push --dry-run` were checked against the exact hosted project. Stop after that dry run until Atim explicitly approves application. Never apply hosted migrations without that approval.

Private supporting files are limited to PDF, DOCX, TXT, or Markdown, 10 MB per file and five per draft. Uploads use a reserved tenant path, server validation and lease/fence-bound Storage policies. In this environment, the isolated local Supabase Storage service/schema is unavailable, so object upload/download/removal and Storage-policy runtime checks are not verified yet.

## Deployment and remaining limits

Deployment is neither configured nor authorized. Before any public deployment, implement durable application-level rate limits for repeated workspace, invitation, client, proposal, and upload requests; verify private Storage in local/staging; and complete manual browser checks. Do not deploy without Atim's authorization.

The Phase 2 automated suite covers real local PostgreSQL/RLS and independent session races E15–E22 plus persisted recovery E24. E23 depends on Phase 3 generation and was not run. Browser-based recovery of unsaved in-memory edits and the Storage object lifecycle still need manual/runtime validation. The official project testing evidence/reflection form has not been supplied.
