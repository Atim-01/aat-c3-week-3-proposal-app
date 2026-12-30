# Phase 3 hosted migration and provider validation

This is a controlled handoff. Phase 3 migrations are **not applied** to the hosted project. Do not run the apply script or enter its typed approval phrase until Atim has reviewed the local evidence and separately authorized hosted application.

## Reviewed target and migration set

- Project: `proposal-platform`
- Project ref: `aqzcckdcstatiqhqqdmp`
- Existing expected applied baseline: `20261229100000`, then `20261229140000` through `20261229210000` (nine versions total).
- Phase 3 pending set: `20261230220000_phase3_generation_operations.sql`, `20261230221000_phase3_generation_worker.sql`.
- The Phase 1 and Phase 2 files match the committed Phase 2 baseline. Phase 3 changes are additive: a JSON proposal document column; nullable audit linkage columns; budget rows/table and trigger; operation, outbox, candidate and usage tables; indexes, constraints, RLS and guarded RPCs. No proposal, client, version, source-file or audit record is deleted. The organization-budget table is seeded once for existing organizations.
- No new extension is introduced. `extensions.digest` relies on the existing Supabase `pgcrypto` installation from the Phase 1 baseline.

SHA-256 fingerprints are recorded in `docs/04-implementation-progress.md`. The apply script hard-codes those reviewed fingerprints and rejects any mismatch.

## Guarded application procedure (future owner authorization only)

After reviewing the fingerprints, migration SQL, clean replay, and read-only baseline, run from the repository root:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/apply-phase3-hosted.ps1
```

The script verifies the pinned Supabase CLI, project reference, all eleven migration fingerprints, remote history, and an exact dry-run pending set. It captures native stderr and checks native exit codes. It uses a masked database password prompt, a temporary process `SUPABASE_DB_PASSWORD`, and clears it in `finally`. It requires the typed phrase `APPLY PHASE3 220000-221000 TO aqzcckdcstatiqhqqdmp` only after the preflight succeeds. Do not provide that phrase unless the owner separately approves application.

If the script reports any history, fingerprint, target, parser or dry-run mismatch, stop. Preserve the terminal output, run the read-only catalog checks below, and do not retry a failed application blindly.

The deterministic parser regression is:

```powershell
npm.cmd run test:phase3:hosted-parser
```

It exercises the exact prior CLI format with backtick-wrapped versions and whitespace-only remote cells, the nine-version baseline and two-version Phase 3 pending list, a dry-run list, and the up-to-date response.

## Read-only catalog checks

After a separately approved migration application, run the statements in [`scripts/phase3-remote-verify.sql`](../scripts/phase3-remote-verify.sql) in the Supabase SQL Editor. They only read the migration ledger, catalog, function grants/settings, bucket metadata and Storage policies.

Expected findings:

1. Exactly eleven expected migration versions are recorded.
2. All six new Phase 3 tables exist and have RLS enabled. Budget and outbox tables have no direct authenticated mutations; operation, candidate and usage reads are proposal-aware.
3. The additive proposal document and nullable audit references exist.
4. Tenant composite foreign keys, request/idempotency uniqueness, one-active-operation uniqueness, claim indexes and unique candidate/usage references exist.
5. The 13 public Phase 3 RPCs are owned by `postgres`, use `SECURITY DEFINER` with an empty `search_path`, and have their intended split: five authenticated operations with internal checks, eight worker/project-control operations for `service_role`. Anonymous execution is false for every RPC. Private helper functions are not directly executable through the public API.
6. The Phase 2 `proposal-evidence` bucket remains private at 10 MiB with its four approved MIME types and the same three Storage policies. Phase 3 adds no Storage policy.

Keep query results as catalog evidence only. Do not paste rows containing client content or credentials into a report.

## Post-apply smoke checks (not performed by this handoff)

Only after migration approval and only with authorized synthetic accounts/data:

1. Confirm verified sign-in and an active workspace membership; confirm an unrelated tenant cannot read the synthetic proposal or its generation rows.
2. As the assigned draft owner, acquire a lease and create a generation request. Confirm only an operation ID is sent through Inngest, a candidate is stored separately, and saved proposal revision/content is unchanged before acceptance.
3. Accept once with the current owner epoch, fence and expected revision. Confirm one revision increment and candidate/usage/audit status. Replaying the same event must not create another provider operation or settlement.
4. Attempt an old lease/fence and a stale candidate; both must be denied while the newer saved draft remains intact.
5. Check private file metadata/download for the assigned owner and denial for another tenant/member. This is a focused smoke test, not a repetition of the owner's Phase 2 browser suite.

No email, client delivery, PDF release or Claude call is part of this hosted database smoke.

## Real Claude acceptance plan (requires separate owner approval)

The adapter reads these server-only environment names:

```text
AI_PROVIDER=anthropic
ANTHROPIC_API_KEY=<set only in the approved server secret store>
CLAUDE_MODEL_ID=claude-sonnet-5-6
CLAUDE_MAX_INPUT_TOKENS=12000
CLAUDE_MAX_OUTPUT_TOKENS=4000
CLAUDE_TIMEOUT_MS=45000
CLAUDE_INPUT_PRICE_MICROS_PER_MILLION=2000000
CLAUDE_OUTPUT_PRICE_MICROS_PER_MILLION=10000000
```

Never put the API key in chat, source control, `.env.local`, a client bundle, terminal history or evidence output. Use an owner-managed server secret store. Do not use the local launcher unchanged for a real-provider test: it intentionally forces `AI_PROVIDER=mock`. A separate reviewed process-level launch configuration must keep Supabase pointed at the isolated local API `http://127.0.0.1:55431`, the application at `http://127.0.0.1:3001`, and Inngest in local mode on port 8288. Never send these development events to Inngest Cloud.

**Proposed cap:** at most two requests total, one full proposal and one single-section regeneration, with input capped at 12,000 tokens and output at 4,000 tokens each. Configure both project and organization caps to at most 150,000 micro-dollars ($0.15), and each operation to at most 65,000 micro-dollars ($0.065); set organization and per-user active concurrency to 1. The project-level budget function is service-role-only; use a reviewed, server-side operational path. There is no public/browser budget configuration endpoint. Do not expose a service-role credential to the browser.

Anthropic currently lists Claude Sonnet 5.6 at $2 per million input tokens and $10 per million output tokens. With the stated maximum tokens, the conservative base-rate ceiling is `(12,000 × $2 + 4,000 × $10) / 1,000,000 = $0.064` per request, or $0.128 for two requests. The $0.15 cap leaves $0.022 headroom. This estimate assumes standard non-cached input/output pricing, no retries, no extra billed products and the current published rates. The application disables SDK retries and marks uncertain outcomes unknown rather than repeating them. Check current prices before any owner-authorized call. [Anthropic Sonnet pricing](https://www.anthropic.com/claude/sonnet) · [Anthropic API pricing announcement](https://www.anthropic.com/news/claude-sonnet-5).

After separate approval, use only harmless synthetic intake, never client data. Verify the provider label, returned model ID, nonzero actual provider token usage, terminal operation state, candidate schema/source validation, ledger settlement, and exact canonical investment section. Then regenerate one narrative section and confirm no unrelated section or commercial fact changed. Do not proceed to the second request if the first is unknown, its ledger is unsettled, a cap is unavailable, or output validation fails. Remove the key from the process after the test and return the application to mock mode. These tests were not run here.

## Inngest production boundary

Local worker delivery is owner-reported as successful. Production still requires owner-managed event and signing secrets, production `INNGEST_DEV` unset/false, endpoint registration/synchronization for the deployed `/api/inngest`, confirmation that the SDK signature is verified, and one separately authorized synthetic end-to-end production event. None of those cloud/deployment actions occurred here. Do not configure local development events with production event keys.
