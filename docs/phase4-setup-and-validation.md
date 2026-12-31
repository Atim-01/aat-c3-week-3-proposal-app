# Phase 4 setup and validation

Phase 4 adds independent proposal review, immutable submitted versions, explicit revisions, and private approved PDF exports. It reuses Phase 3 operations and the outbox. It does not send email or release a proposal to a client.

## Local environment

Use synthetic accounts and data. No real Claude request or external email is part of the Phase 4 workflow.

- App: `http://127.0.0.1:3001`
- Supabase API for the owner-local, non-reset build/dev stack: `http://127.0.0.1:55431`
- Local Inngest Dev Server: `http://127.0.0.1:8288`
- Provider: `AI_PROVIDER=mock`
- `APP_URL=http://127.0.0.1:3001`

Keep `.env.local` unchanged. The PowerShell build wrapper verifies project ID `proposal-platform-phase1-local` and the exact loopback API before obtaining local keys. It passes the verified local URL and keys as process-only values, uses mock mode, clears Anthropic/Inngest signing variables in the child process, and writes to `.next-phase4-validation`. It does not reset or mutate the owner-local database.

For a development session, apply migrations without reset only after checking `supabase status --output json` reports the intended local API. Start the app with `npm.cmd run dev:phase3:local` and the local worker dashboard with `npm.cmd run inngest:dev`. The local Inngest command targets the signed Next.js SDK endpoint on port 3001 and uses the local Dev Server on 8288. Production signature verification remains enabled outside explicit local development mode.

## New migrations

All Phase 4 migrations are additive and ordered after the 11 Phase 1–3 migrations.

| Version | File | SHA-256 |
| --- | --- | --- |
| 20261230230000 | `20261230230000_phase4_review_statuses.sql` | `E6028D7A55FBA2DB93445E130F21FBC78E363AAB3F3AB615117C6790A5F9A109` |
| 20261230231000 | `20261230231000_phase4_approval_snapshots.sql` | `A192813385620D9959E61FA4FF17C40D26EBFCB1028A9A21430CB6A2FF90FBB4` |
| 20261230232000 | `20261230232000_phase4_pdf_operation_schema.sql` | `A1EE84F5903C16FE5AD82B4BDF2170CF2AE59DEEDE477E9FE0EF4E7482C5078F` |
| 20261230233000 | `20261230233000_phase4_pdf_export_workflow.sql` | `0C6D26ABF30E7FF5D99F6182878D8D40A46B186C8362A89DF70449FDCEF121E3` |
| 20261230234000 | `20261230234000_phase4_candidate_and_history_guards.sql` | `549B649C9515C2A9A6669FAFAFA17150AC23AF8F15CF4D422961D43E18EB6645` |

`230000` adds proposal status enum values and commits that migration before later migrations reference them. `231000` adds the frozen snapshot, decision/assignment/revision records and guarded state transitions. `232000` extends the existing durable operation kind and adds artifact metadata. `233000` adds submit/review/revision, export, claim, reservation, settlement, download authorization and history RPCs. `234000` keeps the existing candidate acceptance fence, merges accepted section metadata safely, and bounds version-history output.

The existing Phase 1–3 migration bytes are checked by the disposable replay harness against the recorded baseline. The owner-reported hosted Phase 2 baseline is nine versions; Phase 3 and Phase 4 were not applied to hosted Supabase by this work.

## Data and security contract

- The proposal's existing `status` and current-version pointer remain the authoritative lifecycle. Review assignments, decisions, revision requests, PDF export details and artifact metadata use tenant-scoped composite foreign keys. Direct authenticated/anon writes to review and artifact tables are revoked; RLS is enabled on all Phase 4 tables.
- Submission is a guarded lease/fence/revision/owner-epoch RPC. It flushes no client payload: only saved database state is frozen. The database computes the snapshot and SHA-256. Submission, reviewer assignment, lease revocation, pending-operation staling, status change and audit are one transaction.
- Reviewer candidates must be active `owner` or `manager` members and cannot be the proposal creator, assigned draft owner, or a recorded material contributor. Admin and salesperson roles cannot approve by role alone. Only the assigned reviewer can decide. Owner/admin can reassign an undecided review to another eligible independent reviewer with a recorded reason.
- Approval decisions and reviewer assignment history are append-only. A submitted version's snapshot, hash, revision, document, source references and client snapshot are guarded against later edits. All protected reads recheck active membership and scoped proposal access.
- Canonical snapshot JSON is serialized in PostgreSQL with recursively sorted object keys (`COLLATE "C"`), stable array order and JSON-native value formatting before SHA-256. Review and artifact operations recompute the hash. The approved timestamp and reviewer display name come from immutable decision metadata and are rendered separately; approval does not mutate the frozen hash.
- Revision creation clones the frozen client snapshot, intake, canonical commercial values and accepted narrative into one new draft version. Proposal-level contributor lineage remains, so prior contributors cannot review the new version. Source content and object paths are not copied into a new version; frozen source digests remain a reattachment requirement. New edits and sources use the existing Phase 2/3 lease and file APIs.
- PDF export uses the existing `generation_operations` and `generation_dispatch_outbox`, with event `proposal/pdf-export.requested`. Inngest receives only an operation ID. The worker rechecks the current approved snapshot and requester, renders outside database locks, reserves deterministic immutable artifact metadata before upload, downloads and SHA-256 verifies stored bytes, and settles through a fenced RPC. A stale operation cannot grant fresh access. Unknown/unverified effects remain non-ready; retry is offered only when the database marks it eligible.
- The private `proposal-artifacts` bucket accepts only `application/pdf` up to 20 MiB. It has no client Storage read/write policy. Authenticated downloads stream through a no-store server route after membership, role, current-version, approval-hash and artifact-byte checks. A previously downloaded local copy cannot be recalled after later revocation or archival.
- Approved PDF export leaves business status `approved`. It is not an email send, delivery record or client release. Phase 5 must use the exact current approved artifact and frozen recipient/message intent if delivery is later authorized.

## Renderer

`src/lib/pdf/render-approved-proposal.ts` uses pinned `pdfkit@0.21.0` under its MIT license. It uses bundled Liberation Sans regular, bold and italic font files from the installed `pdfjs-dist` distribution, retaining `LICENSE_LIBERATION` (GPLv2 with the font embedding exception). The renderer uses no browser binary, remote font, URL fetch, model HTML or external service. Output carries renderer/template metadata and the approved snapshot SHA-256, distinct from the stored PDF-byte SHA-256.

The template is `proposal-template-v1`, in stable documented order. It renders frozen organization/client/salesperson/title/version data, the immutable approval date/reviewer, narrative sections, and application-formatted canonical investment. Investment narrative is omitted. Timeline/terms are the frozen canonical section text; source file names, private source text, internal gaps/warnings, prompts and audit data are not rendered. Long paragraphs paginate; plain strings are control-character cleaned. The parser unit tests inspect extracted page text and verify Unicode Latin text, canonical fixed/range/TBD presentation, and absence of internal/private data.

## Minimal workflow

1. A current assigned editor saves the draft and opens the submission panel. Readiness comes from the database; choose an independent active reviewer and explicitly confirm freezing the version.
2. The submitted proposal is read-only. The selected reviewer uses the workspace review queue and chooses approve, request changes, or reject. The latter two require a meaningful reason.
3. After changes requested/rejected, or after approval, the assigned owner can start one new revision. It starts at revision zero with fresh edit access; the previous frozen history and decisions remain read-only.
4. For an approved current version, request export. The operation status is separate from proposal status. Download becomes available only for a verified ready artifact. A retry appears only when the server marks the operation retryable.

The UI contains no send-email action. Review and download routes use same-origin checks for unsafe requests, verified session identity and database authorization. Artifact download responses use private/no-store headers and sanitized filenames.

## Automated commands and target safeguards

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run build:phase4:local
npm.cmd run test:phase3:unit
npm.cmd run test:phase4:unit
npm.cmd run test:phase2:recovery
npm.cmd run test:phase4:integration
git diff --check
```

`test:phase4:integration` is intentionally destructive only to the isolated disposable Supabase stack at project ID `proposal-platform-phase3-replay-20261230`, API `http://127.0.0.1:57141`. Before synthetic writes it checks `supabase/config.toml`, the running CLI status JSON, the exact loopback API, all 11 Phase 1–3 fingerprints, and exact migration contents. It never targets the owner's `127.0.0.1:55431` stack or hosted. It first replays 1–3, runs the Phase 1/2/3 regression suites against synthetic data, captures aggregate row counts, upgrades that populated DB through Phase 4 and verifies those counts, then clean-resets only the disposable project and replays all 16 migrations before Phase 4 integration tests. Test source creates unique synthetic accounts and does not send external mail or call Claude.

The integration test writes one synthetic approved PDF to the ignored `.tmp/phase4-approved-synthetic-<guid>.pdf` path. The unit test parses it with the installed `pdfjs-dist` legacy parser and checks extractable content; no external viewer is launched. The saved PDF is a synthetic validation artifact, not a client document.

## Manual browser review (owner, after local automated evidence)

Use the local mock mode and two separate synthetic accounts in one synthetic workspace. Complete a draft through the existing editor, submit it to a different eligible manager/owner, and confirm the salesperson sees a read-only frozen view. Review once with approve and once with changes requested on separate synthetic proposals. Verify feedback/history, then start a revision and confirm the earlier version remains unchanged. Approve the current revision, export and download its PDF, and confirm the business status stays Approved. Confirm no email action is present. Try a stale old URL and confirm it cannot mutate or download a historical version. These checks do not require real Claude or hosted services.

## Hosted preparation and deferred evidence

Before any future hosted apply, first query actual remote migration history read-only and compare the project ref and exact pending versions. Expected pending Phase 3/4 versions, if hosted remains on the known Phase 2 baseline, are `20261230220000`, `20261230221000`, and the five versions listed above. The history must be verified live; this expectation is not authorization. Review every new SHA-256, use a fresh dry run, and obtain the owner's explicit approval before applying. Then run read-only catalog checks for RLS/grants/search paths/bucket policies and controlled synthetic authenticated review/export/download tests. No hosted query or change is claimed by this runbook.

Still pending: hosted Phase 3/4 migration review and validation, real Claude acceptance, production Inngest signature/event validation, and owner browser review. Mock tests do not satisfy real Claude evidence. No email delivery, release workflow or Phase 5 work is implemented.

## Recorded local validation (2026-12-31)

| Command | Result | Evidence |
| --- | --- | --- |
| `npm.cmd run lint` | Passed | ESLint; `.next-phase4-validation` is ignored by lint and Git. |
| `npm.cmd run typecheck` | Passed | `tsc --noEmit`. |
| `npm.cmd run build:phase4:local` | Passed | Next.js 16.5.2 optimized build and route generation. The wrapper verified `proposal-platform-phase1-local` at `http://127.0.0.1:55431` and used process-only mock configuration. `.env.local` was unchanged. |
| `npm.cmd run test:phase3:unit` | Passed, 14/14 | Mock generation, schema/fault cases, context/commercial validation and idempotent candidate behavior. |
| `npm.cmd run test:phase4:unit` | Passed, 4/4 | Deterministic PDF bytes, canonical prices/tax text, long and Unicode text, invalid snapshots, and text extraction through `pdfjs-dist`. |
| `npm.cmd run test:phase2:recovery` | Passed, 9/9 | Autosave recovery, lease takeover/conflict, authorization loss and invitation origin regressions. |
| `npm.cmd run test:phase4:integration` | Passed | The script verified disposable project `proposal-platform-phase3-replay-20261230` at `http://127.0.0.1:57141`, verified the 11 Phase 1-3 fingerprints, ran the Phase 1/2/3 suites, upgraded a populated Phase 3 database without changing aggregate counts, reset only that disposable project, then replayed all 16 migrations with none pending and ran the Phase 4 synthetic integration. Afterward the exact project ID and API were checked again and only that disposable stack was stopped. |
| `git diff --check` | Passed | No whitespace errors. |
| Changed-file credential-pattern scan | Passed | Scanned changed files for common Anthropic, Supabase secret, private-key and JWT patterns. Private environment files and ignored `.tmp` artifacts were excluded; no matches. |

The successful Phase 4 integration checked database readiness and assigned independent reviewers, submission freezing, candidate/operation staling, direct-write denial, snapshot hash equality, concurrent single-winner decision and idempotent/conflicting replay, role and tenant denials, revision history, reassignment, export idempotency, retryable failure and explicit retry, outbox replay, private Storage, artifact and PDF byte hash, authorized download audit, bucket constraints and bounded history. The PDF persisted for owner inspection is `.tmp/phase4-approved-synthetic-308a40dfe76a4b4a8d9a15cf30044c37.pdf` (36,460 bytes; synthetic only). It was parsed by `pdfjs-dist`; no external desktop viewer was launched.

The tested claims are local mock/RPC/database results. This harness did not inject a crash or database failure between PDF upload and settlement, corrupt or delete a stored artifact, or exercise the live Next.js HTTP download/revocation path. Browser review, hosted history/catalog checks and migration application, real Claude, Inngest production-signature/event validation, and deployment remain not run. The core local automated suites passed, but this evidence does not mark the full Phase 4 acceptance matrix complete. Those limits do not imply a hosted migration is ready to apply without a separate live history/dry-run review and explicit owner approval.
