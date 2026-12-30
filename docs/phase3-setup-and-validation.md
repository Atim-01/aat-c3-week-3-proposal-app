# Phase 3 setup and validation

This runbook covers the mock-powered generation editor. Phase 3 does not include approval, PDF release, client delivery, deployment or real-Claude acceptance.

## Implementation outline

1. Add the generation operation, transactional outbox, candidate, proposal document, usage ledger and budget tables in two additive migrations. Preserve the Phase 2 organization/member → proposal → version → human editing lease → operation/outbox → budget lock order. Worker claims are separate from human leases.
2. Add guarded RPCs for initiation, operation claims, context loading, provider-start fencing, candidate settlement, section saves, candidate acceptance/discard, outbox dispatch and recovery. RLS exposes operation, candidate and usage rows only to users who can already read the related Phase 2 proposal.
3. Add typed mock and Anthropic adapters, strict versioned candidate validation, server-only Inngest functions and a small editor panel. Generation remains a separate candidate until a user accepts it.
4. Validate with deterministic unit tests and an isolated database replay. The separate real-Claude test remains blocked pending owner authorization for model, call count, token ceiling and spending cap.

## New database migrations

- `20261230220000_phase3_generation_operations.sql` — additive document column; exact-micro-dollar project/organization budgets; generation operations; outbox; candidates; usage ledger; restrictive grants and proposal-aware RLS; atomic generation request/idempotency/budget reservation.
- `20261230221000_phase3_generation_worker.sql` — worker claims; safe context load; pre-provider marker; result settlement; lease-fenced section save and acceptance; discard; budget configuration; bounded dispatch and claim reconciliation.

The Phase 1 and Phase 2 migration files are immutable. Apply locally with `supabase migration up` only after checking that the local API is exactly `http://127.0.0.1:55431`. Never add `--remote` here. A clean replay is performed in a separate project directory and uses unique project and port values.

## Local development

The owner’s `.env.local` is not edited or loaded by the Phase 3 launch script. From the repository root:

1. Confirm the local Supabase project is running and that CLI status reports `http://127.0.0.1:55431`.
2. Apply pending local migrations without a reset: `npm.cmd --cache .npm-cache exec --yes --package supabase@3.8.0 -- supabase migration up`.
3. Start the application: `npm.cmd run dev:phase3:local`.
4. Start Inngest Dev in another terminal: `npm.cmd run inngest:dev`.

For a production-mode Next build without loading hosted `.env.local` values, run `npm.cmd run build:phase3:local`. It verifies the exact local Supabase target and supplies local keys, mock mode and port-3001 APP_URL only to the build process, then restores the prior environment.

Expected URLs are app `http://127.0.0.1:3001`, Supabase API `http://127.0.0.1:55431`, Studio `http://127.0.0.1:55433`, Mailpit `http://127.0.0.1:55434`, and Inngest Dev `http://127.0.0.1:8288`. The app launcher checks the local target before it starts, sets process-only overrides, uses `AI_PROVIDER=mock`, and restores the caller’s environment when it exits. Keep all keys out of terminal transcripts and evidence files.

The Inngest CLI is pinned at `inngest-cli@1.60.0`; SDK is `inngest@4.28.1`. The SDK endpoint is `/api/inngest`, registered with official `serve` support and GET/POST/PUT handlers. Local mode is explicit (`INNGEST_DEV=1`); production mode requires `INNGEST_SIGNING_KEY`. Do not set local development mode in production. The dispatcher runs on a one-minute schedule, sends only `{ operationId }`, and records its receipt in the database. Worker claims and database uniqueness, not event deduplication alone, guard replays.

## Generation and candidate lifecycle

1. A verified assigned draft owner requests full generation or a single narrative-section regeneration with the current version, revision, owner epoch, lease token hash, fence, request key and editorial instruction.
2. The guarded request RPC checks active membership, owner, draft state, current version, revision and live lease. It rejects completely empty intake/evidence, rejects oversized context, computes a context fingerprint, enforces operation uniqueness/concurrency, reserves a configured budget atomically and inserts the operation plus outbox row in one transaction.
3. The dispatcher emits only the operation ID. The worker claims the operation in the database, rechecks membership, ownership, revision, context fingerprint and status, and retrieves authorized inputs inside the server. Before a provider request it persists `provider_started_at`.
4. Provider output is validated against `proposal-v1`, allowed section keys, source references, bounded text and required section count. Timeline, investment and terms are created by application logic. Invalid, refused, truncated, conflicting or malformed output cannot change the saved document.
5. The worker stores a separate candidate. It never applies it. After acquiring or retaining a valid lease, the owner may preview and compare it, then explicitly accept or discard it. Acceptance performs a fenced revision CAS. One-section acceptance merges only that section and retains all canonical and unrelated sections.
6. Expired claims before provider start may be safely requeued. A worker claim lost after provider start becomes `unknown`; no automatic provider retry is made because a billable call may have completed. Reconciliation releases only reservations known not to have reached the provider.

## Provider configuration and safeguards

- `AI_PROVIDER=mock` is the local/test default. The visible UI marks output synthetic. No mock usage is billed or reported as Claude usage.
- `AI_PROVIDER=anthropic` uses the official server-side SDK and `CLAUDE_MODEL_ID`, bounded input/output tokens and timeout, `maxRetries=0`, strict stop-reason validation and integer-micro-dollar estimates. Missing key/model/pricing configuration fails closed. Production errors never fall back to mock.
- The database kill switch, project cap, organization monthly cap, per-operation maximum, and organization/user concurrency limits are enforced before external provider work. Budget values are integer micro-dollars. Unknown provider outcomes keep a conservative unknown ledger reservation.
- Do not add real credentials to `.env.example`, browser bundles, logs, test data, docs or chat. No Claude request is allowed during development under this task; a separate owner approval is required before a capped real integration test.

## Test commands and evidence

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run build:phase3:local
npm.cmd run test:phase3:unit
npm.cmd run test:phase2:recovery
git diff --check
```

The clean migration replay and database integration runner use only `.tmp/phase3-clean-replay-20261230`, project ID `proposal-platform-phase3-replay-20261230`, and API port `57141`. The runner copies and fingerprint-checks the current eleven migration files, verifies the exact disposable project and loopback API before resetting, replays Phase 1, Phase 2 and Phase 3, checks local history, then runs synthetic integration assertions. It does not reset the owner stack at port 55431 or any other project.

```powershell
npm.cmd run test:phase3:integration
```

The runner captures native CLI output and checks native exit codes so normal informational stderr cannot terminate Windows PowerShell. Generated local keys remain in process memory and do not enter the terminal transcript. Do not run `supabase stop` from the repository root or terminate unrelated containers. The results table in `docs/04-implementation-progress.md` records checks actually run.
## Owner manual browser checks

Use only local synthetic accounts and data:

1. Open the app on port 3001, register/sign in, confirm the synthetic email through Mailpit, and create or open a draft that has non-empty needs, scope, objectives and services. Confirm the screen says **Mock generation (synthetic)**.
2. With the assigned owner holding the current lease, click full generation. Verify the operation moves from queued/running to candidate ready. Verify saved proposal sections and revision are unchanged before acceptance.
3. Preview and compare the candidate. Verify all ten stable sections appear; timeline says unconfirmed if its source is not confirmed; investment reflects only canonical commercial data; terms remain non-contractual; gaps are visible. Accept the candidate and verify exactly one revision increment.
4. Regenerate one narrative section. Accept it and compare before/after: only that narrative section and the revision change. Investment, timeline, terms and every unrelated narrative section must remain byte-for-byte the same.
5. Manually edit a narrative section, allow autosave, reload, and verify persistence. Open the same proposal in a second tab: it must be read-only without the lease. Take over from the active owner tab, then verify the old tab cannot save or accept a candidate.
6. While a candidate is pending, make an incompatible committed edit or reassign the draft in another authorized session. Candidate acceptance must report stale/conflict and must not overwrite the newer revision. Reacquire the same owner’s lease after lease expiry and confirm a candidate may be accepted only while base revision, context and owner epoch remain unchanged.
7. Use a second synthetic tenant and a same-workspace salesperson who does not own the proposal. Confirm neither can read the owner’s operation/candidate or initiate generation for it. Confirm the owner can still view and copy authorized unsaved work after lease loss, but not after membership/access revocation.
8. Optional local failure injection: stop Inngest Dev before dispatch, then restart it and wait for the outbox schedule; check recovery. Use `npm.cmd run dev:phase3:local -- -MockFixture timeout` only to verify `unknown` status and no automatic second provider call. Other fixtures are listed in `scripts/dev-phase3-local.ps1`.

## Known limits / pending evidence

- Mock results do not fulfill real-Claude acceptance evidence for T01/T04. No billable call was made.
- No hosted Phase 3 migration has been applied. The guarded script and read-only catalog SQL are prepared in `docs/phase3-hosted-validation.md`; owner review and separate approval are required.
- UI uses the existing functional editor and a compact Phase 3 panel; the owner’s separate approved HTML UI/UX prototype is not integrated.
- Formal approval, approved PDF, external email/client delivery, deployment, and Phase 4+ workflows are out of scope.
- The owner has reported seven successful manual browser tests. They are recorded in `docs/04-implementation-progress.md`. After finalization corrections, only targeted checks for clean takeover refresh, restored-to-saved no-op edits, stale-candidate labels, and human-readable canonical investment remain requested; the full seven-test sequence does not need to be repeated.

## Finalization corrections and targeted retest

- Lease acquisition and takeover now fetch and verify the latest authorized version before enabling writes. If retained unsaved work differs from the latest revision, the editor stays read-only and keeps copy/compare recovery available.
- Draft and section autosave compare against the last verified saved snapshot. A revert to identical content clears dirty state without a write. The guarded section RPC also returns the existing revision for a verified no-op after all membership, owner, version, revision and lease checks.
- Candidate state is derived from its base revision and current revision. A stale pending candidate explains the mismatch and offers only explicit discard. Accepted and discarded candidates expose no acceptance/discard action.
- Canonical investment text uses exact integer minor units for fixed, range and TBD pricing. Zero tax configuration is shown as unconfigured; tax mentions create a confirmation gap without a false amount conflict. True currency/amount mismatches remain conflicts.
- Anthropic input preflight now uses a conservative UTF-8 byte upper bound over system and user content with framing headroom before any request, avoiding a rough text-length token ratio.

Targeted owner retest only:

1. Save a synthetic edit in tab A, leave tab B on an older revision, explicitly take over in B, and confirm B loads the latest fields/revision before becoming editable; A is read-only.
2. In the active tab edit one field and restore its exact saved value before autosave; confirm no revision is created.
3. Leave a candidate pending at revision N, save an incompatible edit to N+1, and confirm it is labelled stale, explains the mismatch, cannot be accepted, and can be explicitly discarded.
4. Confirm fixed/range/TBD investment is human-readable and matches canonical amounts. For “USD 2,500 fixed project fee, excluding applicable taxes” with zero configured tax, expect no numeric pricing conflict and a tax-treatment confirmation gap.