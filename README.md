# Proposal Platform

Multi-user proposal workspaces built on Next.js, Supabase Auth/PostgreSQL/private Storage, and Inngest. Phase 0, Phase 1 and Phase 2 are complete. Phase 3 adds durable AI generation, structured candidates and lease-fenced editing. Approval, PDF release and client delivery remain later phases.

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

Phase 4 adds independent review, immutable submitted versions, explicit revision creation, and a server-rendered private PDF artifact. The compact review and export controls use the existing interface. The PDF uses PDFKit 0.21.0 with the bundled Liberation Sans fonts; it is generated from the frozen snapshot and canonical pricing. Export does not send email or release a proposal to a client.

Use `npm.cmd run build:phase4:local` for the optimized build with process-only settings after it verifies the owner-local Supabase target. `npm.cmd run test:phase4:unit` runs deterministic PDF validation. `npm.cmd run test:phase4:integration` uses only the dedicated disposable Supabase project `proposal-platform-phase3-replay-20261230` at `127.0.0.1:57141`; it verifies that identity before any writes and resets only that disposable stack. It performs Phase 1–4 replay and synthetic regression checks. Never point that destructive test command at the owner stack or a hosted project.

See [the Phase 4 setup and validation runbook](docs/phase4-setup-and-validation.md) for the local approval flow, artifact recovery, migration fingerprints, and actual test evidence. Hosted Phase 3 and Phase 4 migrations still require separate review and owner approval.

## Validation commands

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run build:phase3:local
npm.cmd run test:phase3:unit
npm.cmd run test:phase4:unit
npm.cmd run test:phase2:recovery
git diff --check
```

Phase 3 migration replay and authenticated integration tests use a separate disposable local Supabase project with a unique project ID and port range. They do not reset the existing owner local project. Actual completed and blocked checks are recorded in the progress log and runbook.
