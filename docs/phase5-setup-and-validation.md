# Phase 5 setup and validation

## Scope and status

Phase 5 adds a release record to the existing Phase 4 proposal state machine, binds optional email delivery to the immutable approved recipient/message/PDF snapshot, and exposes a small operations view. It does not add approval rules, change the existing interface design, send mail to a real recipient, call Claude, or integrate the separate approved UI reference.

The mandatory local email path is synthetic. The `MockProposalEmailProvider` verifies the attachment bytes and returns a synthetic provider acceptance without network access. There is no configured live email adapter. A provider acceptance means the provider accepted a request; it is not proof of delivery or that a person read the proposal. Export and download leave a proposal `approved`.

## Local environment

The isolated test project is `proposal-platform-phase5-replay-20261231`:

| Service | Local target |
| --- | --- |
| Supabase API | `http://127.0.0.1:57341` |
| PostgreSQL | `127.0.0.1:57342` |
| Next.js browser app | `http://localhost:3002` |
| Inngest Dev Server | `http://127.0.0.1:8289` |

The test wrapper checks the dedicated project config, CLI status API and database URLs, Docker project label, repository migration list, and all 16 existing Phase 1–4 fingerprints before it resets or runs synthetic writes. It stages only the six Phase 5 migrations into the dedicated replay project. All Supabase CLI database operations run with that project as the working directory. It refuses to use an occupied app/event port. Local keys and mock-mode variables are process-only. The scripts do not open, copy, or edit `.env.local`; Next.js may auto-load that file when its CLI starts, and the wrapper sets the app's supported variables in the process environment first. No values from `.env.local` were inspected or printed.

The optional Gate A reset initially had a working-directory defect: it ran after `Pop-Location`. That path is now corrected and performs fresh CLI API/database URL and Docker project-label checks while inside the dedicated replay directory immediately before reset. The other Phase 5 reset paths already run inside that replay directory with exact-target checks. See the database incident and current read-only evidence in `docs/04-implementation-progress.md`.

For app development, run:

```powershell
npm.cmd run dev:phase5:local
```

In another terminal:

```powershell
npm.cmd run inngest:dev:phase5
```

Both are local-only. Keep `AI_PROVIDER=mock`, `INNGEST_DEV=1`, `EMAIL_ENABLED=false`, and `PHASE5_EMAIL_PROVIDER=mock`. Do not set a production signing key to a browser-visible variable. Do not point the app at the owner stack on ports `55431/55432` for disposable replay or fault injection.

## Durable intent and state behavior

The six additive migrations add the `released` proposal state, draft delivery preferences, tenant-scoped delivery operations, transactional delivery outbox, append-only delivery events, guarded RPCs and an operations summary. Existing Phase 1–4 migrations are not changed. Delivery tables enable RLS and revoke direct table grants from `PUBLIC`, `anon`, `authenticated`, and `service_role`; access is through guarded RPCs. The event history is append-only.

Before submission, the assigned proposal owner can save `export_only` or a confirmed recipient and bounded plain-text message with the existing human lease, fence, owner epoch and expected revision. The preference is included in the immutable Phase 4 approval snapshot. A recipient or message change after submission requires a new proposal version and independent approval.

For email, the authenticated API verifies origin/session and asks the service-only intent RPC to verify current active membership, role/assignment, exact current approved version, snapshot hash, ready artifact metadata and frozen recipient/message. It persists an idempotent operation and outbox row together. The Inngest event contains only `operationId`. The worker rechecks state and authorization, downloads the private approved PDF, verifies `%PDF-`, exact byte size and SHA-256, persists the provider-start marker, then calls the mock adapter. It does not hold a database transaction across provider execution.

| Operation outcome | Channel state | Proposal state | Recovery |
| --- | --- | --- | --- |
| Intent committed | `queued` | `approved` | Outbox dispatcher/reconciler may redispatch the ID-only event. |
| Mock provider accepted | `accepted` | `released` | Idempotent replay returns the same operation. `accepted` is not `delivered`. |
| Definitive pre-effect rejection | `failed` | `approved` | Explicit authorized retry only when database state proves no provider effect. |
| Timeout, uncertain result, or accepted receipt not durably settled | `unknown` | `approved` | Automatic retry is disabled. Owner/admin/manager must resolve with explicit evidence. |
| Authorized human resolution says accepted | `accepted` | `released` | Append-only resolution/audit event stores the bounded provider reference. |
| Authorized human resolution says no effect | `failed`, retryable | `approved` | An authorized user may explicitly create the next attempt. |
| Confirmed external delivery record | `external_recorded` | `released` | Append-only record states what the user reported; it is not independent proof of receipt. |

An unresolved `queued`, `sending`, or `unknown` operation blocks revision, reassignment, archive and another release effect for that exact current version. Starting a new version after a completed release preserves its history; its old approval and PDF do not authorize the new draft. Download still requires current membership and the current exact approved/released artifact.

## HTTP and RPC surface

| Route | Purpose |
| --- | --- |
| `POST /api/organizations/{orgId}/proposals/{proposalId}/delivery` | Explicitly confirm and create an email intent for the frozen exact approved artifact. |
| `PUT /api/organizations/{orgId}/proposals/{proposalId}/delivery` | Record reported external delivery of the exact approved artifact. |
| `POST /api/organizations/{orgId}/proposals/{proposalId}/delivery/retry` | Explicitly retry only an operation resolved as definite no-effect. |
| `POST /api/organizations/{orgId}/proposals/{proposalId}/delivery/resolve` | Owner/admin/manager resolves an unknown outcome with bounded reason and evidence. |
| `PUT /api/organizations/{orgId}/proposals/{proposalId}/delivery-preferences` | Lease/fence/revision-guarded draft-only recipient/message preference. |

User-facing preview/history/operations RPCs recheck the current identity and active membership. Internal claim/settlement/reconciliation and email-intent creation are service-role-only. Browser roles cannot directly read or mutate delivery operations, the outbox or event table. The signed Inngest SDK handler remains the existing `/api/inngest` endpoint; local dev mode is used only for loopback tests. Production signing behavior was not exercised in this local run.

## Roles and spending/observability

Owners, admins and managers can release eligible organization proposals; sales representatives can release only the current proposal assigned to them. Former creators do not keep release access after reassignment. This does not grant administrators proposal-approval rights and does not change Phase 4 independent-review checks. Current membership is rechecked on every protected action.

The operations page shows bounded organization/project generation budget and usage totals, provider mode, delivery state counts, sanitized error references and audit action counts. It does not show recipient addresses, message bodies, private object paths, raw audit metadata or credentials. Existing database integer-micro-USD accounting remains authoritative. Mock usage is synthetic and never a real Claude charge.

There is no real email configuration, verified sender, webhook, live provider key, real provider delivery status, real recipient allowlist or billing limit in this implementation. Live email remains disabled in `.env.example` and at runtime. Supabase Auth SMTP is separate and is not used as a proposal delivery provider.

## Validation commands

```powershell
npm.cmd run test:phase5:unit
npm.cmd run test:phase5:integration
npm.cmd run build:phase5:local
npm.cmd run lint
npm.cmd run typecheck
git diff --check
```

`test:phase5:integration` requires the named disposable local Supabase stack and Docker Desktop. It verifies target identity before writes, copies the exact 22 migrations (checking the prior 16 hashes), and uses only the dedicated stack, a mock provider, local Inngest and synthetic accounts. It must fail closed if the app or Inngest ports are already occupied. The current observed command results, failures and evidence are in `docs/04-implementation-progress.md` and `docs/phase5-evidence-matrix.md`; results are not inferred from the script's intended behavior.

Manual browser review remains for the owner after integration of the approved HTML reference. Include email/export-only preference freeze and mismatch, external record, synthetic accepted status wording, failed/unknown resolution, safe retry, revision after release, private file access after revocation, and all Phase 3 focused retests. Do not represent a synthetic message as sent to a client.
