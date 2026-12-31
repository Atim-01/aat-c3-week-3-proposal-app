# Phase 5 evidence matrix

Date: 2026-12-31
Branch/worktree: local `main`, uncommitted
Provider mode: mock only
Database: dedicated local Phase 5 replay project for Phase 5 integration; the separate owner-local project is currently empty per read-only checks recorded in [`04-implementation-progress.md`](04-implementation-progress.md).

## Result meanings

- **Passed locally** means the synthetic, isolated automated check recorded below passed. It is not deployed or live-provider evidence.
- **Partial** means the mock/local subset passed but one or more mandatory real, cross-key, browser, provider, or failure-boundary assertions remain unverified.
- **Not run** means no result is claimed.
- Synthetic mock email acceptance is not real email delivery. Mock Claude generation is not real-Claude evidence.

## Mandatory Koya scenarios

| ID | Scenario | Actual evidence | Result and remaining gate |
| --- | --- | --- | --- |
| T01 | Normal generation | Phase 3 mock integration generated a full structured candidate from synthetic intake; candidate acceptance, deterministic commercial facts and usage accounting were checked. Phase 5 did not make a Claude call. | **Partial — local mock passed.** Mandatory real-Claude model/usage evidence is not run and requires separate approval. |
| T02 | Missing information | Empty intake was rejected; partial/unknown synthetic context produced visible gaps; malformed or incomplete output did not replace committed content. | **Passed locally with mock.** No real model behavior is claimed. |
| T03 | Supporting material | Phase 2/3 integration covered private synthetic upload, extraction lifecycle, authorized use, cross-tenant denial and cleanup. PDF source/content remained tenant-scoped. | **Passed for local synthetic file/RLS paths.** Adversarial real-document/model behavior and every file-type edge are not covered here. |
| T04 | Regenerate one section | Mock section regeneration and explicit acceptance passed; unrelated proposal sections and canonical pricing were preserved. | **Partial — local mock passed.** Mandatory real-Claude section-quality evidence is not run. |
| T05 | Human approval | Phase 4 integration checked independent reviewer eligibility, denied roles/self-review, exact current version, immutable hash, stale version denial and private approved-PDF download. | **Passed locally in the recorded integration run.** No hosted or browser sign-off. |
| T06 | Final delivery and logging | Phase 5 local mock acceptance released the exact approved version, idempotent replay returned the same operation, external delivery recording/replay passed, and synthetic history/audit/status was checked. | **Partial.** Real email, verified sender, provider delivery receipt and recipient receipt were not run/configured. |
| T07 | Failure handling | Phase 4 PDF upload-before-settlement interruption, digest-checked reuse, settlement failure/recovery, corrupt/missing-object denial; Phase 5 unknown email outcome did not auto-retry and required manager resolution; safe explicit retry and audit/history paths passed. | **Partial.** No live provider outcome or production logging-failure test. The Gate A reset wrapper was corrected after its previous run; no reset was run to exercise that guard. |

## Extended cases E01–E24

| ID | Assertion area | Actual local evidence | Result / limitation |
| --- | --- | --- | --- |
| E01 | Duplicate generate/export/send and idempotency | Generation replay and Phase 5 same-request delivery replay were exercised; same operation was returned without a second mock effect. | **Partial.** Cross-key simultaneous email-intent race is not separately evidenced in the recorded run. |
| E02 | Tenant/API/storage isolation and role escalation | Phase 1–5 integration checked cross-tenant resource denial, RLS/direct-write restrictions, proposal ownership and private artifact routes. | **Passed locally.** No hosted check. |
| E03 | Self/contributor approval, stale hash, revision | Phase 4 independent-review, immutable snapshot/hash and stale-version checks passed. Revision preserved old approval/history and required a fresh current version. | **Passed locally.** |
| E04 | Injection, unsupported prices, recipient tampering | Structured-output validation rejected unsupported claims/invalid fixtures; application-owned price and frozen recipient checks were exercised. | **Partial.** No real Claude call or live provider payload test. |
| E05 | Provider accepted then DB failure / send timeout | PDF upload/settlement failure and recovery passed; email unknown outcome was retained with automatic retry disabled. | **Partial.** Provider-accepted then settlement-crash for email was not exercised against a real provider. |
| E06 | Deactivation, role changes, invitation replay, session expiry, last owner | Phase 1 auth/tenancy/invitation/role suite and Phase 2 membership-revocation checks passed. | **Passed locally.** |
| E07 | Discount, tax, range, currency and TBD | Deterministic commercial snapshot, range/TBD/tax rendering, price-preservation and PDF canonical-value checks passed. | **Passed locally.** |
| E08 | 429, timeout, malformed result and cap exhaustion | Mock failure fixtures, malformed output, unknown outcome, generation kill switch, exhausted budget and concurrency reservation checks passed. | **Partial.** No real 429/timeout/usage settlement evidence. |
| E09 | Parallel edits and approval/submit race | Lease/revision compare-and-swap, takeover fencing and one-winner approval/replay checks passed in local integration. | **Passed locally.** |
| E10 | Oversize/unsupported/corrupt/duplicate upload | Private upload/download/removal and extraction/tenant guards passed; missing/corrupt approved artifact was denied. | **Partial.** Not every oversized/scanned/duplicate upload fixture was rerun for Phase 5. |
| E11 | Refresh/network/database interruption | Phase 2 recovery suite and previously recorded owner offline/recovery checks covered committed revision recovery; Gate A exercised PDF settlement interruption. | **Partial.** No new browser reconnection run in Phase 5. |
| E12 | Context limits, regeneration and template changes | Input/output validation, request/context fingerprint, section regeneration and stale-context checks passed in mock tests. | **Partial.** No stress test at maximum context or separate live template-change browser run. |
| E13 | Long labels, Unicode, mobile and timezone | Synthetic Unicode/long multi-page PDF parsing and pagination tests passed. | **Partial.** No responsive/mobile or timezone browser validation. |
| E14 | History, archive, ownership continuity and rollback | Archive/reassignment, immutable approval/release lineage and history checks passed. | **Partial.** No general rollback/recovery drill beyond the named fault paths. |
| E15 | Concurrent editor acquisition | Authenticated local lease race produced one valid current grant and denied other sessions. | **Passed locally.** |
| E16 | Same-owner takeover and fencing | Explicit takeover, new fence and prior-tab stale-write denial passed. | **Passed locally.** |
| E17 | Forged/replayed/cross-tenant lease credentials and direct writes | RLS, guarded RPC and cross-tenant/direct-write checks passed. | **Passed locally.** |
| E18 | Reassignment during save/generation | Ownership epoch and reassignment race/audit checks denied stale ownership. | **Passed locally.** |
| E19 | Submit/archive vs save/candidate race | Archive/save and freeze/stale-candidate checks passed with current revision protection. | **Passed locally.** |
| E20 | Session expiry, revocation and lost permission | Membership revocation denied later protected actions and access; synthetic account revocation checks passed. | **Passed locally.** |
| E21 | Lease expiry, connection loss and idle | Server-clock expiration, fresh lease requirement and saved-revision recovery checks passed; prior owner offline recovery is historical manual evidence. | **Passed for automated local subset.** Phase 5 browser behavior not rerun. |
| E22 | Delayed/reordered heartbeat or release | Fencing, stale lease operation denial and idempotent release/takeover checks passed. | **Passed locally.** |
| E23 | Generation finishes after lease expiry | Separate candidate remained reviewable; stale lease could not mutate the draft; reacquisition/acceptance remained revision/context/owner-epoch guarded. | **Passed locally with mock.** |
| E24 | Unsaved changes, refresh, reconnect and workspace switch | Phase 2 recovery automation and prior owner offline recovery validation covered committed recovery and stale-write prevention. | **Passed for recorded local subset.** No new Phase 5 browser run. |

## Executed validation ledger

| Command/check | Recorded result | Qualification |
| --- | --- | --- |
| `npm.cmd run test:phase5:integration` | **Passed in the recorded run** | Included populated Phase 4→5 upgrade, preservation snapshot, clean replay of all 22 Phase 1–5 migrations and synthetic authenticated regression tests. Not rerun after the later Gate A reset-wrapper correction. |
| `npm.cmd run test:phase5:unit` | **Passed, 6/6** | Mock delivery/state unit tests. |
| `npm.cmd run test:phase4:unit` | **Passed, 6/6 in focused rerun** | Includes frozen email recipient/message exclusion, exact two-page footer pagination, footer coordinates, balanced PDF graphics state, embedded-font markers and Unicode map. |
| `npm.cmd run test:phase3:unit` | **Passed, 14/14** | Mock generation/provider/schema suite. |
| `npm.cmd run test:phase2:recovery` | **Passed, 9/9** | Existing recovery/auth regression suite. |
| `npm.cmd run test:phase3:hosted-parser` | **Passed** | Parser regression from exact Supabase Markdown table fixture; no hosted request. |
| `npm.cmd run lint` | **Passed** | Recorded final Phase 5 source run. |
| `npm.cmd run typecheck` | **Passed** | Recorded final Phase 5 source run. |
| `npm.cmd run build:phase5:local` | **Passed** | Local mock configuration and isolated build output; no provider call. |
| PowerShell syntax and static guard check of the three Phase 5 reset scripts | **Passed after reset-wrapper changes** | Every reset is enclosed by the replay-root location guard and preceded by fresh target checks; no database command was invoked. |
| `npm.cmd run test:phase5:reset-safety` | **Passed** | Six mocked target/status/config cases. The reset callback was reached once only for the matching disposable target and was never connected to Supabase or Docker. |
| Fresh synthetic PDF: `.tmp/phase5-approved-synthetic-footer-fixed-7c55fe179ede46478b7989587cf9ad46.pdf` | **Passed: 2 pages** | Deterministic unit fixture, 29,850 bytes; file SHA-256 `909988d33e092fda4457467e760c9e9e8db6a701602cc1b0ee0a726716759f26`. The displayed 64-`b` snapshot marker is synthetic fixture data. PDF.js confirmed both correct footer labels at bottom-band y=31.663, balanced graphics state, extractable proposal/commercial text and embedded TrueType/Unicode font data. Chrome visually rendered both pages with readable text and footers. |
| `git diff --check` | **Passed after final doc/script edits** | Only Git's expected LF-to-CRLF notices were emitted. |
| Untracked-file whitespace scan | **Passed, 26 paths** | Checked newly added files not included by `git diff --check`. |

## Artifact and release gates

Earlier immutable synthetic PDF (unchanged): `.tmp/phase5-approved-synthetic-53c88143814e43cd86042fd9709dbf50.pdf` (36,506 bytes; SHA-256 `351221787ecfe5cdca56199b4b5f074c0d1a9a1abdfd3619988df10ecf6383e7`). It remains the historical HTTP artifact with the six-page footer defect. The fresh corrected synthetic PDF and actual two-page/visual validation are recorded in the ledger above and `docs/04-implementation-progress.md`.

Not run: live/deployed T01/T04 Claude evidence; real email delivery or webhook; production Inngest signature validation; hosted migrations/catalog/smoke; browser/responsive/accessibility review of the separate approved UI; official submission sheet, reflection, Loom or deployed link. These are not represented as passed.

The local owner database incident and reset-wrapper correction are detailed in `docs/04-implementation-progress.md`. No restoration/reset/write was performed during the read-only investigation. All changes remain uncommitted.
