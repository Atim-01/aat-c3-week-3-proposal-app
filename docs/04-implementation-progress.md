# Implementation progress

Owner: Atim Edubio · Working branch: `main` · Provider in local/test: mock · Updated: 2027-01-02 · Phase 0–2 complete; Phase 3 locally implemented, with hosted and real-provider gates pending

## Plan mapped to the specifications

1. **Phase 0 — Foundation:** scaffold the specified Next.js/TypeScript/Tailwind modular monolith; pin dependencies and lockfile; add safe environment placeholders, migration/test/CI layout, setup/deployment documentation, and record provider readiness. Map: Architecture §§1, 14–18; PRD §§9–14; UI/UX §§2–3, 18.
2. **Phase 1 — Identity & tenancy:** implement Supabase email auth, organizations, invitations, membership/roles, RLS, safe workspace shell. Gate: independent synthetic users; tenant, invitation, role, and last-owner negative tests.
3. **Phase 2 — Core draft:** implement tenant clients/proposals, exact intake/commercial validation, lease + fencing + revision CAS, reassignment, files and recovery. Gate: real DB concurrency/security E15–E20 and recovery E21–E24 evidence.
4. **Phase 3 — AI editor:** add durable operation/outbox, deterministic mock and server-only Claude adapters, structured schema, budget, candidate review/acceptance. Gate: mock/fault/idempotency and section-isolation evidence; real integration remains pending owner budget approval.
5. **Phase 4 — Approval & PDF:** freeze/hash versions, enforce independent review, render/export only approved exact snapshots, audit. Gate: direct denial, stale/self-approval and PDF/hash evidence.
6. **Phase 5 — Delivery & operations:** implement audit/history/recovery and optional verified email behind a disabled flag. Gate: safe export and duplicate/unknown delivery evidence.
7. **Phase 6 — Hardening & release:** accessibility/security/E2E, T01–T07 evidence, one-pager, reflection and walkthrough; deploy only with owner authorization.

## Phase 0 — Foundation

**Implemented:** baseline Next.js App Router scaffold, TypeScript, Tailwind CSS 4, Zod, Supabase SSR dependencies; mock provider default displayed on the local home screen; `.env.example`; npm scripts; CI workflow; initial architecture and readiness record.

**Changed files:** `package.json`, `package-lock.json`, `tsconfig.json`, `next.config.ts`, `postcss.config.mjs`, `eslint.config.mjs`, `.env.example`, `.gitignore`, `.github/workflows/ci.yml`, `src/app/*`, `supabase/migrations/README.md`, `tests/README.md`, `tests/{unit,integration,e2e}/README.md`, `README.md`.

**Commands and evidence:**

| Check | Result | Provider | Evidence |
| --- | --- | --- | --- |
| Repository/requirements inspection | Passed | Not applicable | Read root instructions, Koya PRD and assets, and all three v1.1 HTML specs as readable text. No nested AGENTS.md. Initial Git status clean. |
| Node runtime | Passed: Node v22.22.0 | Not applicable | Local environment. |
| `npm.cmd --version` | Passed: 10.9.4 | Not applicable | PowerShell npm shim is execution-policy blocked; `.cmd` entrypoint works. |
| Lockfile generation | Passed | Not applicable | `npm.cmd --cache .npm-cache install --package-lock-only --ignore-scripts --no-audit --no-fund --prefer-offline --fetch-timeout=15000 --fetch-retries=0`; 463 lock entries, zero missing package versions. `.npm-cache/` is ignored. |
| `npm ci` | Passed (manual) | Not applicable | Atim manually completed `npm ci` successfully. `npm.cmd --cache .npm-cache ls --depth=0` then confirmed all pinned direct packages, including Next 16.5.2, React 19.3.1, Supabase SSR 0.12.7, Zod 4.6.7, ESLint 9.39.2, and TypeScript 5.9.3. |
| Lockfile integrity | Passed | Not applicable | `package-lock.json`: lockfile v3, 463 entries, zero missing package versions. `git check-ignore .npm-cache` confirmed the workspace cache is ignored. |
| `npm.cmd --cache .npm-cache run lint` | Passed after fix | Mock configured | First run exposed legacy `FlatCompat` circular-config failure; Next 16 flat config was switched to direct `eslint-config-next/core-web-vitals` and `eslint-config-next/typescript` imports. A subsequent lint run found and fixed a raw internal `<a>`; final lint exited 0. |
| `npm.cmd --cache .npm-cache run typecheck` | Passed | Mock configured | `tsc --noEmit` exited 0 before and after the build. |
| `npm.cmd --cache .npm-cache run build` | Passed | Mock configured | Next.js 16.5.2 optimized production build compiled, typechecked, generated static routes `/` and `/_not-found`, and finalized successfully. Next changed `jsx` to `react-jsx`; the updated config then passed a separate typecheck. |
| Production startup smoke | Passed | Mock configured | Ran `npm.cmd --cache .npm-cache run start -- --hostname 127.0.0.1`; `Invoke-WebRequest http://127.0.0.1:3000` returned HTTP 200 and the response contained the Proposal Platform title, “Mock Claude” marker, and “Foundation setup” state. Server was stopped after the check. |
| `git diff --check` | Passed | Not applicable | No whitespace errors. Git reported expected LF-to-CRLF normalization notices for `.gitignore` and `README.md`. |

**Provider and service readiness:** no Supabase CLI or Vercel CLI was found. Supabase project URL/publishable key, server secret, Anthropic key, Inngest keys, Resend key and deployment credentials are absent. No credential values were read or printed. Claude mode is explicitly configured as `mock`; no Anthropic request has been made. Supabase/Auth SMTP, hosting, job-runner and optional email account setup remain unverified.

**Decisions:** use npm as the single package manager; use current Next.js App Router, Supabase Auth/PostgreSQL/private Storage, server-side provider interfaces and a durable worker boundary as specified. Do not create paid services or deploy during Phase 0. Keep email disabled. Do not use a mock as production Claude fallback.

**Historical dependency troubleshooting — resolved:** early overlapping install attempts caused `ENOTEMPTY` and left a partial `node_modules`; the first generated lockfile had optional-platform entries without versions and npm failed with `Invalid Version:`. The partial generated tree and lockfile were discarded, and a clean lockfile was regenerated. One serialized `npm ci` attempt timed out fetching the Next.js tarball. Atim later completed `npm ci` manually; the installed tree was confirmed with `npm ls --depth=0`, and the final validation checks below passed. This is historical evidence, not a current blocker.

**Credential and cache handling:** only `.env.example` is a repository environment file and it contains placeholders. `.env.local`, `.env`, `node_modules/`, and `.npm-cache/` are Git-ignored. Cache contents and credential files are not part of the changes to be committed. No secret values were read or printed.

**Phase 0 gate:** complete. Manual `npm ci`, final lint, typecheck, optimized build, and local production HTTP 200 smoke test all passed. The working product name remains “Proposal Platform.” The official testing and reflection form has not been supplied.

**Phase 1 next step at its completion boundary:** Phase 2 remained unstarted at that time. Phase 2 work and current evidence are recorded below.

## Phase 1 — Identity, authentication and tenant foundations

**Implemented:** Supabase SSR cookie client and session refresh proxy; registration with email confirmation, login, logout, recovery request and password update; safe callback redirects; verified-account guards; organization creation and workspace switching; team list, role/status management, invitation creation/revocation/acceptance, and explicit ownership transfer. The invitation token is random, returned once, stored only as a SHA-256 hash, bound to the invited account's verified email, expires after seven days, and is single-use. Database functions enforce actor identity, verified email, role, active organization state and membership. RLS protects profiles, organizations, memberships, settings and audit reads; direct tenant/invitation mutations are revoked. Owner deactivation and generic owner promotion are blocked. Admins do not receive approval authority from this phase's UI or schema.

**Changed files:** `src/lib/supabase/{server,response}.ts`, `src/lib/db/database.types.ts`, `src/lib/auth/authorization.ts`, `src/lib/validation/auth.ts`, `proxy.ts`, auth/API and workspace routes/components under `src/app/`, `supabase/config.toml`, `supabase/templates/`, `supabase/migrations/20261229100000_phase1_identity_tenancy.sql`, `tests/integration/phase1-identity.mjs`, `scripts/test-phase1.ps1`, `package.json`, `README.md`, and this log.

**Migration boundary:** `supabase db reset` applied the migration to the isolated local Supabase project `proposal-platform-phase1-local` on ports 55430–55436. At that point no hosted migration or hosted account/email request had been made. Local email used Mailpit. Hosted approval and validation were completed later in this record. Local email uses Mailpit. Local Supabase CLI v3.8.0 images were pulled and the local stack remains running for review/testing. The pre-existing `proactive-*` containers stayed running and unchanged.

**Commands and actual results:**

| Check | Result | Evidence |
| --- | --- | --- |
| `npm.cmd run lint` | Passed, zero warnings | ESLint completed successfully after removing an unused import and changing the team load effect to avoid synchronous effect updates. |
| `npm.cmd run typecheck` | Passed | `tsc --noEmit` exited 0. |
| `npm.cmd run build` | Passed | Next.js 16.5.2 production build generated 18 routes. First build found `useSearchParams()` needed a Suspense boundary on `/accept-invitation`; fixed and rerun successfully. |
| Local production smoke | Passed | `npm.cmd run start -- --hostname 127.0.0.1`; `Invoke-WebRequest` returned HTTP 200 for `/`, `/login`, `/register`, `/forgot-password`, `/reset-password`, `/verify`, and `/accept-invitation`; server stopped after smoke. |
| Local Supabase CLI startup/config | Passed after config fix | `npm.cmd --cache .npm-cache exec --yes --package supabase@3.8.0 -- supabase start`; initial attempt identified the v3 `local_smtp` key change, then startup completed. CLI warnings about a deprecated email key and unsupported password-character key were resolved by removing the unused local config entries. |
| Local migration application | Passed after correction | Local `supabase db reset` applied `20261229100000_phase1_identity_tenancy.sql`. It was repeated locally after fixing owner-promotion protection. Hosted database unchanged. |
| `npm.cmd run test:phase1` | Passed on final migration | Three independent verified synthetic accounts created through signup and local Mailpit confirmation; separate orgs, tenant visibility, direct table write, guarded team RPC, exact-email invitation binding, invitation replay/revocation, salesperson invite denial, member deactivation, owner elevation and last-owner protection asserted. No service/secret key used by the test. |
| Direct-RPC/RLS assertions | Passed | Unrelated tenant was invisible; direct org INSERT failed; cross-tenant team listing failed; mismatched verified email, invitation replay and revoked invitation acceptance failed; deactivated account immediately lost org visibility; salesperson invite, last-owner deactivation and generic owner assignment failed. |
| Hosted auth/email/logout | Passed | Five confirmations; browser-based recovery reset; logout redirected to login; protected workspace denied after logout; new-password sign-in restored the existing owner workspace. |
| T01–T07 | Not run | End-to-end proposal requirements are outside Phase 1; T01/T04 also require the separately approved, capped real-Claude test. |
| Phase 2/E15–E24 | Not run at the Phase 1 boundary | Phase 2 implementation and current results are recorded below. |

**Resolved test findings:** the first local integration run found generic role update still allowed an owner to assign the owner role. The migration now blocks all `p_new_role = 'owner'` changes and requires `transfer_ownership`. Invitation lifecycle operations now lock the organization before invitation rows to keep a consistent transaction lock order. The database-level invitation email validator was tightened. The local database was reset and the final full suite passed. The initial harness also retained the pre-confirmation Supabase client instead of the signed-in one; the harness now returns and tests the authenticated session. These fixes were validated by the passing rerun.

**Security/operational limits:** invitation emails are not sent by the application yet; team admins receive a one-time link to share, and SMTP is not used for app invitations. Hosted Gmail SMTP delivered five confirmation emails and two recovery emails; recovery, logout and new-password sign-in passed in the controlled owner session. Auth endpoints use Supabase Auth and never read `SUPABASE_SECRET_KEY`; the app browser bundle receives only the publishable key. The local CLI start printed local generated keys in its startup output; these belong only to the isolated local project, not `.env.local` or hosted Supabase. Do not copy them into files or commit them. `.env.local`, `.npm-cache/`, and generated local test data remain ignored/disposable.

**Phase 1 gate: passed.** Local and hosted authentication, email confirmation, password recovery, RLS isolation, invitation security, role management, last-owner protection, logout, protected-route denial after logout, and new-password sign-in to the existing owner workspace were validated. No deploy, commit, push, billable Claude call, or Phase 2 work was performed.

## Hosted Supabase validation and outcomes

The current Phase 1 SQL was reviewed for destructive operations, RLS coverage, explicit grants, security-definer safety, tenant isolation, role escalation, invitation replay/revocation and last-owner behavior. No `DROP`, `TRUNCATE`, destructive replacement, or broad row deletion was found. The migration creates the Phase 1 tables/functions/policies/triggers and backfills the new `profiles` table from Auth users. It changes default privileges for future objects in `public`; it does not revoke privileges on unrelated existing tables.

Review refinements added: auth-user profile backfill and email-change sync, explicit membership enum type grants, no execute grant to authenticated for `private.current_role`/`private.current_verified_user_id`, duplicate active-member invite denial, no-op membership-update denial, organization-first invitation locking. `is_active_member`, `can_manage_org`, and `can_read_profile` remain executable by authenticated because RLS policies call them; `private` is not among exposed Data API schemas. Local privilege query verified anon denial for checked RPCs and intended authenticated grants. `npm.cmd run test:phase1` passed after the current migration reset.

**Target check:** `supabase projects list --output json` confirmed the exact project name/ref `proposal-platform` / `aqzcckdcstatiqhqqdmp`, region `eu-west-1`, status `ACTIVE_HEALTHY`. The configured URL host was separately compared in memory and matched the ref. No URL/key/password values were printed.

**Non-mutating remote checks:** after CLI authentication, `supabase link --project-ref aqzcckdcstatiqhqqdmp` was run without `--skip-pooler`, so the CLI used its default pooler path and local link metadata was written. The CLI initialized its temporary login-role mechanism; no database password was needed or entered. `supabase migration list --remote=aqzcckdcstatiqhqqdmp` passed and showed local `20261229100000` absent remotely. `supabase db push --remote=aqzcckdcstatiqhqqdmp --dry-run` passed with `dryRun: true` and listed only `20261229100000_phase1_identity_tenancy.sql`. It did not apply SQL. An earlier dry-run attempt before linking hit IPv6; the pooler path resolved that. Supabase's current [session pooler docs](https://supabase.com/docs/guides/database/connecting-to-postgres) describe session mode on port 5432; CLI dry-run/list behavior is in the [CLI reference](https://supabase.com/docs/reference/cli/introduction) and [migration list reference](https://supabase.com/docs/reference/cli/supabase-migration-list).

**Remaining review limit:** application-level durable rate limits are not implemented for workspace creation or invitation RPCs. Auth provider limits remain active, and invitation email delivery is not implemented. Review rate-limit policy before public signup/invitation delivery. Full migration procedure and hosted controlled-account plan are in `docs/05-phase1-hosted-validation.md`.

**Hosted migration:** Atim explicitly approved `20261229100000_phase1_identity_tenancy.sql`. The pre-apply migration history and dry-run showed that exact file as the sole pending migration. `supabase db push --remote=aqzcckdcstatiqhqqdmp --yes` then reported one migration applied, no seeds/roles. A follow-up migration list shows `20261229100000` locally and remotely. No other migration was applied.

**Hosted catalog verification:** `scripts/phase1-remote-audit.sql` ran through `supabase db query --remote=aqzcckdcstatiqhqqdmp --read-only --file ...`. All six tables exist with RLS enabled; five expected SELECT policies exist; invitations have zero policies/direct grants; anon has no read/write grants; authenticated has only the expected SELECT table grants and guarded public RPC executes; trigger function/current role/current verified user helpers are not client-executable; policy helpers remain authenticated-executable; both Auth triggers are enabled; enum USAGE is denied to anon and granted to authenticated. Full output summary is in `docs/05-phase1-hosted-validation.md`.

**Hosted user/email validation:** one controlled inbox was used. Five independent synthetic aliases (owner/admin/manager/salesperson/outsider, run `202612291240-bfd2d9`) were confirmed from the controlled inbox; hosted sign-in succeeded for all five. The hosted tenant/role suite passed separate-organization visibility, direct org insert/update denial, foreign team RPC denial, valid invite/one-use/replay checks, manager/salesperson denial, admin owner escalation denial, last-owner protection, wrong-email invite denial, revoked invite denial, and membership deactivation/reactivation. The run left two synthetic organizations and memberships for review. Random test passwords were generated/held only in RAM and not retained.

One owner-alias password-recovery request was sent through `/api/auth/recover` using a non-browser HTTP client. It returned HTTP 202 and Gmail delivered the message. Because that client did not retain the SSR PKCE verifier cookie, the callback could not exchange the recovery code. The callback previously ignored that error and redirected to the form, where the protected password endpoint correctly reported `A verified recovery session is required.`

**Recovery correction and current result:** `src/app/auth/callback/route.ts` now checks `exchangeCodeForSession`, verifies the resulting user with `getUser`, requires confirmed email, and routes missing/failed codes to an explicit invalid/expired-link message. `src/app/reset-password/page.tsx` tells the user to start and open recovery in the same browser. The password endpoint's verified-user requirement is unchanged. The supplied hosted template uses `{{ .ConfirmationURL }}`, and the request redirect remains `/auth/callback?next=/reset-password`; the hosted dashboard template could not be independently read using the available CLI, so only the supplied content is known. Local lint, typecheck, production build and route smoke checks passed. The no-code callback returned HTTP 307 to `/reset-password?error=invalid-link`; the reset page returned HTTP 200. Browser automation was unavailable; Atim later reported the fresh recovery email arrived, reset succeeded, and the authenticated owner workspace opened. No password or link is requested in chat.

**Tooling note:** the initial catalog-query call had a CLI argument-order error and hit the local target with malformed SQL; it ran read-only and made no changes. The corrected command used `--remote`, `--read-only`, and a SQL file, and returned the hosted catalog results above.

## Test evidence map

| Test group | Status | Notes |
| --- | --- | --- |
| T01–T07 | Not run | Phase 2 does not include generation, review, PDF or delivery. T03 file handling is implemented but object-store use is blocked. T01/T04 also require owner-approved capped real Claude evidence. |
| E01–E07 | Not run | Phase 2 UI scenario evidence has not been captured. |
| E08–E14 | Not run | Phase 2 UI, file and recovery edge scenarios have not been captured. |
| E15–E20 | Passed at Phase 2 checkpoint; not rerun in this continuation | `test:phase2` previously passed against local PostgreSQL with separate authenticated users/sessions. Continuation read-only catalog audit passed the RLS/grant checks again; see the continuation record below. |
| E21–E22 | Passed at Phase 2 checkpoint; not rerun in this continuation | Lease expiry/idle and delayed stale grant checks passed in the checkpoint suite. |
| E23 | Not run | Depends on Phase 3 generation candidates. |
| E24 | Passed at Phase 2 checkpoint; not rerun in this continuation | Persisted revision recovery after simulated reconnect passed. Browser recovery of unsaved in-memory text remains unverified. |

**Logout diagnosis/fix and actual result:** the native Sign out form submits an empty URL-encoded `POST`, but the shared auth route attempted JSON parsing before dispatching the `logout` action. It now checks the same-origin `Origin`, handles logout before JSON parsing, calls `supabase.auth.signOut()`, and returns a no-store `303` to `/login` only on success. Cross-origin requests return `403`; missing-Origin requests are denied. Local lint, typecheck, build and HTTP smoke checks passed. Atim manually confirmed the authenticated session was cleared, `/workspaces` was denied after logout, and the new password restored access to the existing owner workspace. Phase 1 is complete and this work stops before Phase 2.

## Phase 2 checkpoint — Core proposal draft management

Checkpoint date: 2026-12-29. Phase 2 is implemented locally and its database/session concurrency suite passes. This checkpoint is for continuation in a new Codex session. No Phase 3 work, hosted migration application, deployment, commit, or push has occurred.

### Implemented in the working tree

- Added tenant-scoped `clients`, `proposals`, `proposal_versions`, `proposal_contributors`, `draft_edit_leases`, and `supporting_files` tables, composite tenant foreign keys, indexes, checks, RLS, restricted direct writes, and guarded RPCs.
- Added a client directory with create, edit, archive, search-free list, and owner/manager/creator permissions. Salespeople can read and reuse only clients they created or that belong to proposals they own. Direct RPCs enforce that same scope.
- Added proposal list/status filtering and title search, new proposal intake, the 11 Koya reference fields, draft view/edit, autosave, and an editable commercial record. Database RPCs enforce the full intake shape, field lengths, email/date formats, supported commercial kinds, line-item bounds, range order, and server-verified fixed totals calculated with exact minor-unit arithmetic.
- Added one lease per current proposal version. Lease acquisition serializes on the proposal row; TTL is 120 seconds; the UI heartbeats every 30 seconds while visible and active, and stops after five idle minutes. Same-owner tab takeover is explicit. Fences, owner epochs, lock-token hashes, current owner/status, active membership, expiry, and expected revision are checked for saves.
- Added owner/admin reassignment with reason and audit event. It advances the owner epoch and revokes the previous lease in the same transaction. Member deactivation advances the epoch and revokes leases. Archive is a guarded state change that revokes the active lease; business rows are not hard-deleted.
- Added server-validated PDF/DOCX/TXT/Markdown upload routes (10 MB per object; five per version), bounded text extraction (25 PDF pages / 256 KiB output), private bucket configuration and RLS policies, authorized download, and lease-fenced removal/cleanup. Upload paths are generated server-side. The local Storage service is currently unavailable, so this code and its migration policies have not passed live object-store tests.
- Updated the local Supabase config, database types, README, test scripts, and `tests/integration/phase2-core.mjs` plus the read-only SQL privilege audit.

### Migrations and hosted boundary

Phase 2 migrations are additive and were applied to the existing local database with `supabase migration up`; the database was not reset, preserving Phase 1 records. Local migration versions are `20261229140000`, `20261229150000`, `20261229160000`, `20261229170000`, `20261229180000`, `20261229190000`, and `20261229200000`.

The read-only remote migration list verified `proposal-platform` / `aqzcckdcstatiqhqqdmp`, with Phase 1 migration `20261229100000` present remotely and all seven Phase 2 migrations pending. The requested remote dry-run was attempted against that exact ref and failed before SQL preview with `DbConfigConnectTempRoleError` / PostgreSQL `28P01` (temporary `cli_login_postgres` password authentication failed through the session pooler). This is an unresolved preflight blocker, not an applied migration. No Phase 2 SQL was sent to the hosted database.

### Actual validation results

| Check | Result | Evidence / limits |
| --- | --- | --- |
| `npm.cmd install --save-exact mammoth@1.13.1 pdfjs-dist@6.5.438 --ignore-scripts --no-audit --no-fund --cache .npm-cache` | Passed after controlled retry | The sandboxed network attempt first failed with `EACCES`; the approved retry installed the pinned packages and updated `package.json` / `package-lock.json`. No credentials were used. |
| Local migration application | Passed | Seven additive migrations applied to local Supabase without resetting data. Local Storage schema/service was absent; migrations conditionally skip Storage system policies when that schema is unavailable. |
| `npm.cmd run test:phase2` | Passed | Four independent synthetic verified local users, separate organizations, one owner signed in through two independent Supabase sessions. E15: simultaneous lease acquire, exactly one winner. E16/E22: takeover fence and stale save/heartbeat/release denial. E17: direct table writes, cross-tenant IDs/RPCs, malformed intake/client, invalid upload metadata denied. E18: save/reassignment race, owner epoch and audit. E19: save/archive race leaves archived state and revokes lease. E20: deactivation invalidates editor. E21: idle renewal denied and expired 120-second lease cannot renew; fresh fence after reacquire. E24: committed revision is recovered after simulated reconnect. The run took the full 120-second expiry interval. File object operations were explicitly blocked because local Storage is unavailable. |
| `npm.cmd run test:phase1` | Passed | Local confirmation, workspace isolation, direct-write denial, role/invitation guards, replay/revocation, deactivation and last-owner protection passed after Phase 2 migrations. |
| `tests/integration/phase2-security-audit.sql` via local `supabase db query` | Passed with one unavailable component | RLS enabled on all six Phase 2 tables; direct authenticated writes denied; lease table hidden; all 14 checked RPC execute grants correct; unfenced legacy file-delete RPC not executable; role helper available. `storage_policies_present=false` because `storage.objects` does not exist locally. |
| `npm.cmd run lint` | Passed, zero warnings | ESLint completed successfully on the current implementation. |
| `npm.cmd run typecheck` | Passed | `tsc --noEmit` exited 0. |
| `npm.cmd run build` | Passed | Next.js 16.5.2 optimized production build compiled and generated the client, proposal, edit, upload, and download routes. |
| Local production HTTP smoke for Phase 2 routes | Not run | Build succeeded, but the authenticated app/API browser journey was not smoke-tested after this phase. |
| Manual browser / unsaved in-memory recovery | Not run | E24 database checkpoint is covered; clipboard recovery after an actual browser/network interruption still needs manual validation. |
| PDF/DOCX/TXT/Markdown private object upload/download/removal and Storage RLS | Blocked | `supabase/config.toml` enables Storage and defines the private bucket, but local Supabase did not leave a Storage service running and `storage.objects` is absent. No hosted Storage test was attempted. |
| Hosted `supabase db push --dry-run` | Blocked | Temporary CLI login role failed session-pooler password authentication (`28P01`). No SQL was applied. |
| E23 | Not run | Delayed generation/candidate acceptance belongs to Phase 3. |
| `git diff --check` | Passed | No whitespace errors; Git emitted only the repository's existing LF-to-CRLF normalization notices for changed text files. |

### Bugs and decisions recorded

- The first E19 assertion incorrectly treated an archive-first rejection as a test failure. The test was corrected to accept either valid serial order, then the final E15–E22/E24 suite passed.
- The Phase 2 DB audit initially used multiple SQL commands, which the CLI rejected because it prepares one statement. It was rewritten as one read-only SELECT; the catalog audit then passed for available schemas.
- A local Storage startup attempt did not leave a container or schema running. The implementation does not fabricate `storage` system tables; actual object tests remain blocked until the isolated Storage service is usable.
- Application-level durable rate limits for repeated workspace, invitation, client, proposal, and upload creation remain a pre-public-deployment blocker. Existing Supabase Auth limits do not cover these application operations.
- Claude mode remains mock; no billable Claude API call has been made. Existing Phase 1 hosted data and behavior were not modified. Unrelated `proactive-*` Docker services remained running in the last container-status check.

### Exact next steps for the next Codex session

1. Inspect `git status --short`, the Phase 2 migration diffs, and this checkpoint. Preserve all uncommitted work; do not reset, commit, or push.
2. Resolve the hosted dry-run credential failure without putting a password in chat or a project file. If Atim chooses to provide it locally, use a masked PowerShell `Read-Host -AsSecureString` prompt, set `SUPABASE_DB_PASSWORD` only for the `supabase db push --remote=aqzcckdcstatiqhqqdmp --dry-run` process, then clear it. Do not apply migrations; report the exact preview and wait for explicit approval.
3. Diagnose the isolated local Supabase Storage startup/configuration without stopping or changing unrelated containers. Once `storage.objects` exists locally, apply/check the policies in a fresh isolated state only if needed and run synthetic upload, cross-tenant download, invalid-file, failed-extraction, cleanup, lease takeover, and removal tests.
4. Run an authenticated local browser smoke of client create/edit/archive, proposal create/search/filter, autosave, two-tab takeover, read-only views, reassignment, archive, private download/removal, logout, and recovery of committed vs. unsaved text. Ask Atim for manual participation only for a browser interaction that cannot be exercised locally by the test harness.
5. Run final lint, typecheck, integration/security suites, production build, HTTP smoke, and `git diff --check`; fix failures and replace this checkpoint's Not run/Blocked rows with actual outcomes.
6. Keep rate limiting tracked as a deployment blocker. Stop at the Phase 2 boundary. Do not start Phase 3, deploy, apply hosted migrations, commit, or push without the separate instructions/approval required for those actions.

## Phase 2 continuation record

Continuation date: 2026-12-29. Scope was Storage runtime/RLS, non-mutating hosted preflight, authenticated browser smoke, recovery evidence and reconciliation. No Phase 3, hosted migration application, deployment, commit or push was performed.

| Check | Result | Evidence / limit |
| --- | --- | --- |
| Local Storage image/runtime | Blocked | The first attempted image tag omitted the configured `-node-26.15.1` suffix and was not the configured version. A pull of the exact configured tag `public.ecr.aws/supabase/storage-api:v1.112.1-node-26.15.1` failed because Docker DNS could not resolve `public.ecr.aws`. `supabase start` still reports Storage stopped; no Storage container or `storage.objects` exists. No system schema was fabricated and no unrelated containers were stopped. |
| Local Phase 2 RLS catalog audit | Passed with Storage unavailable | Ran the existing read-only SQL via `docker exec ... psql` against isolated local Postgres. Result was `t|t|t|t|t|t|f`: all six Phase 2 RLS checks, direct-write denial, lease privacy, 14 guarded RPC grants, legacy delete denial and role helper passed; `storage_policies_present=false`. Therefore `proposal_evidence_select`, `proposal_evidence_insert` and `proposal_evidence_delete` are not installed/verified locally yet. |
| Phase 2 integration rerun | Passed | After resolving Docker API access for the local CLI, `npm.cmd run test:phase2` verified the local API target was `http://127.0.0.1:55431` before any writes. E15–E22 and E24 passed against local PostgreSQL. Object-store tests remain blocked because local Storage and `storage.objects` are unavailable. E23 remains Phase 3. |
| Lint / typecheck | Passed | `npm.cmd run lint` exited 0 with no warnings; `npm.cmd run typecheck` exited 0 during this continuation. |
| Production build / Phase 1 suite | Not rerun | Prior checkpoint results remain historical results; no fresh result is claimed. |
| Accidental hosted synthetic signup (read-only check) | Found, unconfirmed; retained | A read-only Supabase Auth admin list query, restricted to the exact configured project ref, found the synthetic test address created at 2026-12-29 16:42:34Z with `email_confirmed_at = null` and no identity providers. It was not deleted. |
| Authenticated browser smoke | Blocked by browser bridge timeout | A dedicated local app was launched at `http://127.0.0.1:3001` with the local API URL and publishable key passed only to that process; no hosted `.env.local` was copied. The browser automation bridge timed out before returning a page snapshot, so no local signup or authenticated UI scenario is claimed. |
| Hosted migration preflight | Blocked | The prior non-mutating dry-run remains blocked by the temporary CLI login role password failure (`28P01`). No Phase 2 migration was applied. A locally masked DB-password entry is required to retry the exact-project dry-run; no password was requested or copied to chat or a project file. |
| `git diff --check` | Passed | No whitespace errors; Git emitted only existing LF-to-CRLF normalization notices. |

### Continuation actions / unresolved items

- The exact Storage image download failed at DNS resolution. The skipped policy blocks in the existing migrations are conditional on `storage.objects`; because that relation is still absent, there is no local policy runtime to install against. Do not mark file lifecycle or Storage RLS passed. A controlled hosted Storage validation plan needs owner approval before any hosted mutation.
- `scripts/test-phase2.ps1` uses the cached pinned CLI and hard-stops unless its parsed API URL is HTTP localhost/127.0.0.1 on port 55431, before running synthetic tests. The fresh integration rerun passed for PostgreSQL-backed scenarios.
- The hosted signup is confirmed present and unconfirmed by a read-only exact-user query; it remains in place. Its delivery status is unknown.
- Authenticated browser autosave, concurrent UI session, and unsaved in-memory recovery remain unverified because the browser bridge timed out before page inspection. The local app itself is isolated from hosted configuration.
- Hosted migration application remains prohibited without explicit approval. The dry-run remains blocked by `28P01`; an owner-entered masked password has not yet been available in this session. No Phase 2 migration was applied.

### Phase 2 continuation corrections

The entries above describe the state before the final local Storage recovery and browser attempt. The following outcomes supersede those rows where they differ.

| Check | Current result | Evidence / limit |
| --- | --- | --- |
| Exact local Storage runtime | Passed startup | The configured image `public.ecr.aws/supabase/storage-api:v1.112.1-node-26.15.1` pulled successfully on retry. Storage logs show vector migrations, queue startup and `Server listening` / `Started Successfully`. The earlier connection-refused health probe preceded service startup. No unrelated containers were touched. |
| Local Storage policy migration | Passed locally; corrected | Added `20261229210000_phase2_install_storage_policies.sql`; applied only to the verified local project. Runtime testing found that the initial policy directly queried the intentionally hidden lease table and failed with `permission denied for table draft_edit_leases`. Replaced that check with `private.storage_draft_lease_valid(...)`, a `SECURITY DEFINER` predicate with empty search path, authenticated-only execute, verified identity/membership, current proposal version/owner epoch, lease fence and expiry checks. Removal testing then showed Storage’s remove path needed to read an object in `removing` state; the select policy now allows that state only to the created-by user with the same current lease predicate. Read-only audit confirms the lease table remains hidden and all three policies exist. |
| Storage object lifecycle | Passed | Fresh `npm.cmd run test:phase2` against verified local API `127.0.0.1:55431` exercised real authenticated object upload and download, cross-tenant download denial, failed-extraction download denial, lease-fenced cleanup, stale-lease removal denial, takeover and final removal. The synthetic suite exited 0. |
| Local target preflight | Passed | `scripts/test-phase2.ps1` parsed `supabase status --output json` and verified HTTP localhost port `55431` before launching synthetic tests. It hard-stops for any other target. |
| Phase 2 integration rerun | Passed | Fresh `npm.cmd run test:phase2` exited 0 after verifying local API `127.0.0.1:55431`: E15 two-session race, E16/E22 takeover/stale operations, E17 cross-tenant/direct-write/upload metadata validation plus the Storage lifecycle cases above, E18 reassignment race/audit, E19 archive-save race, E20 membership revocation, E21 idle/expiry, and E24 persisted recovery checkpoint. E23 not run (Phase 3). |
| Lint | Passed | Fresh `npm.cmd run lint` exited 0 after removing the temporary `.tmp/phase2-local-app` copy, avoiding generated-tree contamination. |
| Typecheck | Passed | Fresh `npm.cmd run typecheck` exited 0. |
| Production build | Passed | Fresh `npm.cmd run build` exited 0 on Next.js 16.5.2; the optimized build generated 12/12 static pages and the client, proposal, lease and file API routes. |
| Authenticated browser testing | Blocked by browser origin mismatch | A Computer Use snapshot after Chrome was restored showed the existing window at `http://localhost:3000/register`, with a prefilled synthetic form in a `Working…` state. Port 3000 is the pre-existing repository app and was not the isolated local port 3001 process. No browser input or submit was made during this pass. I stopped at that origin; no new authenticated local browser session, autosave, concurrent UI editing or unsaved in-memory recovery result is claimed. The earlier exact-project read-only Auth check already recorded the hosted synthetic account as unconfirmed and retained. |
| Hosted accidental signup | Found, retained | Read-only exact-project Auth query found the recorded synthetic user unconfirmed, with no identities. No deletion or other hosted write was performed. |
| Hosted migration preflight | Passed (owner-reported refreshed dry-run) | Atim reports the refreshed masked-password `supabase db push --remote=aqzcckdcstatiqhqqdmp --dry-run` succeeded after the migration `20261229210000` correction and listed exactly the eight Phase 2 versions `20261229140000` through `20261229210000` as pending. No hosted migration was applied. |
| Review of all eight Phase 2 migrations | Passed static review with a preflight condition | Reviewed `20261229140000`–`20261229210000` for privilege boundaries, tenant keys/RLS, security-definer functions, search paths, policy replacement order and PostgreSQL/Supabase schema dependencies. No table/type drops, truncation or unrelated data deletion found; intended data deletion is limited to guarded supporting-file metadata after its private object is removed. Security-definer routines use empty search paths and narrow grants; lease rows remain inaccessible directly. Hosted compatibility assumes the Phase 1 schema and Supabase `storage` schema. Migration 210 strictly fails if Storage tables are absent and upserts only bucket `proposal-evidence`, forcing it private with a 10 MiB limit and the documented MIME list. A read-only hosted check of that bucket’s preexisting metadata was unavailable; confirm/accept that targeted normalization before applying hosted migrations. |
| `git diff --check` | Passed | Rerun after final evidence edit exited 0; only existing LF-to-CRLF normalization notices were printed. No hosted, deployment, staging, commit or push action occurred. |

**Controlled hosted Storage option if local object runtime remains unavailable:** request owner approval for a short, explicitly scoped test against the hosted project's existing private bucket only after the migration dry-run is reviewed. Use two already-approved synthetic verified users in a designated test organization, a unique disposable object prefix, a small synthetic text fixture, and explicit upload/read/cross-tenant-denial/delete assertions; capture only policy names, status codes and synthetic IDs. Do not create or alter hosted policies/buckets or apply migrations under this plan without a separate explicit approval. Remove only the test object after recording results if approved. No hosted Storage test has been run or authorized yet.

**Current Phase 2/hosted migration readiness:** local PostgreSQL concurrency and authenticated Storage object assertions pass, and the eight migration files have no identified destructive DDL. Atim reports the refreshed hosted dry-run passed against the current migration contents with all eight expected versions pending. The read-only hosted bucket metadata check and manual authenticated browser validation remain outstanding. Do not treat Phase 2 as accepted or apply hosted migrations until those checks are completed and recorded.

**Read-only hosted bucket check update:** A masked password entry was provided for the exact-project, read-only query, but the CLI did not return metadata before the process was interrupted. No bucket settings or object count were obtained; the temporary password variable was scoped to the stopped process. Hosted migration approval still requires reviewing the preexisting `proposal-evidence` bucket state.

**Manual registration origin fix:** The isolated Next.js server normalized `request.url` to `http://localhost:3001` while the browser’s `Origin` and `Host` were `http://127.0.0.1:3001`. The old CSRF comparison therefore rejected a valid same-origin registration request. Origin validation now compares against the request Host with the request protocol, and registration/recovery/callback URLs use that same derived origin. A local-target preflight verified API `http://127.0.0.1:55431` before app restart. Same-origin invalid registration data reached Zod and returned 400; a cross-origin probe remained 403; callback redirect resolved to `http://127.0.0.1:3001`; register page and Mailpit returned 200. No account was created by these probes. Manual valid registration remains for owner browser testing.

**Phase 2 mutation origin follow-up:** Manual client creation exposed a separate stale `sameOrigin()` helper in proposal services, still comparing raw `Origin` to Next’s normalized `request.url`. Client, proposal, editor/save, lease and file mutations all used it. Shared origin validation now prefers the configured `APP_URL`, requires an Origin header for browser mutations, and is reused by those Phase 2 endpoints. The isolated app process is configured with `APP_URL=http://127.0.0.1:3001`; local Supabase config was not changed. Awaiting origin-only route probes and Atim’s authenticated retest.

**Phase 2 mutation origin result:** After restarting only the app process and re-verifying local API `http://127.0.0.1:55431`, origin-only probes reached authentication on client create/update/archive, proposal create/save, lease acquire/heartbeat/release, and file upload/removal (401 without an auth cookie). Each corresponding cross-origin probe returned 403; a missing-Origin client mutation also returned 403. The register page returned 200. These probes sent no authenticated credentials and performed no client, proposal, lease or file writes. They verify the guard behavior, not authenticated mutation success; Atim’s existing local workspace and client-save retest remain the end-to-end check. This supersedes the prior host-fallback description: the configured `APP_URL` is now the canonical expected origin.

**Offline autosave recovery follow-up (2026-12-30):** Atim manually reports that registration, workspace/client creation, proposal creation, autosave/pricing, two-tab lock/takeover and stale-tab read-only behavior passed; the prior offline draft recovery did not show status/actions and a refresh lost unsaved text. The editor now shows explicit saved/unsaved/saving/uncertain/conflict states, observes browser connectivity, bounds save and lease requests, pauses writes while lease status is uncertain, and provides an explicit lease verification/retry action. Retrying first verifies the same token/fence/owner epoch, then reads the current version/revision. It resends only when the expected revision still matches; if a newer revision equals the local payload it confirms the earlier save without a duplicate write, and if it differs it offers copy and explicit load-latest actions without overwriting. Confirmed lease loss now retains unsaved text while the current user remains the assigned active member and draft access is verified; confirmed membership, assignment or draft access loss clears scoped content. A newer revision is surfaced for manual comparison without automatic overwrite. `npm.cmd run typecheck` and focused ESLint on the editor passed. The updated source was synced into the isolated server, still targeting local API `127.0.0.1:55431` with `APP_URL=http://127.0.0.1:3001`; register route returned HTTP 200. Authenticated offline/reconnection recovery remains pending Atim’s manual retest; no Phase 3 work was started.

**Final Phase 2 invitation and recovery corrections (2026-12-30):** Invitation creation now builds `inviteUrl` with the validated configured `APP_URL` via `src/lib/app-origin.ts`, retaining the exact configured host and port. It validates the final path stays on that origin before creating the invitation; generated 32-byte tokens remain single-use, SHA-256 hashed at rest, and POST still requires the existing same-origin guard. The acceptance endpoint and CSRF checks were not weakened. Recovery now distinguishes lease loss from authorization loss: on a confirmed expired/replaced lease it checks the authenticated proposal endpoint, retains unsaved in-memory text for the still-assigned active member, and keeps editing paused. After explicit resume/takeover, it checks current membership/owner/status/version and latest revision before re-enabling edits. Matching latest data is recognized without duplicate save; an unchanged revision permits the existing CAS retry; a newer differing revision is held as a conflict. Copy remains available for retained unsaved text. Confirmed unauthorized membership, assignment or draft access clears scoped in-memory content. No draft content or lease token is written to localStorage.

| Check | Result | Evidence / limit |
| --- | --- | --- |
| `npm.cmd run test:phase2:recovery` | Passed: 9 deterministic checks | Covered pending-save connection loss, valid reconnect retry, expired lease retention, takeover retention/conflict, revision conflict, membership revocation clearing, local and production invitation origins including port, and unsafe cross-origin URL rejection. |
| Focused ESLint | Passed | `eslint` on editor, invitation route, origin/recovery helpers and regression test exited 0. |
| `npm.cmd run typecheck` | Passed | `tsc --noEmit` exited 0 after the recovery changes. |
| Local app retest preflight | Passed | Updated only the four relevant source files in the isolated app copy; `http://127.0.0.1:3001/register` returned HTTP 200. The running app remains configured to local Supabase and `APP_URL=http://127.0.0.1:3001`. |
| `npm.cmd run test:phase2` | Blocked before test writes | The script's pinned Supabase CLI status preflight failed because Docker pipe access was denied (`npipe:////./pipe/docker_engine`). No synthetic test writes occurred. The test script includes invitation acceptance replay denial; that DB assertion could not be rerun in this pass. |
| `npm.cmd run build` | Passed | Next.js 16.5.2 optimized build compiled, typechecked and generated all 12 static pages and current app/API routes. |

The user's successful manual invitation acceptance and correct salesperson role are acknowledged. The new deterministic URL checks cover `http://127.0.0.1:3001` and an HTTPS production origin with port; Atim subsequently confirmed invitation acceptance and offline recovery passed in the authenticated browser retest. The hosted migration dry run remains the owner-reported success with exactly eight Phase 2 migrations pending; none were applied. At that checkpoint, Phase 2 remained open pending manual recovery/invitation retest and a runnable local database integration rerun; those items passed in the later final update below, leaving hosted migration approval as the next gated decision. No commit, push, deploy or Phase 3 work was performed.
The retained-draft resume action requests a fresh lease without implicitly taking over another tab; takeover still requires the separate explicit confirmation. This preserves the documented lease handoff warning.

### Final Phase 2 manual validation and hosted readiness update (2026-12-30)

Atim reports successful authenticated browser checks on the isolated local app for client editing and archiving; proposal search/filtering; supporting document upload, download and removal; invitation acceptance with the invited salesperson role; ownership reassignment; proposal archiving; stale-editor write denial; and offline draft recovery. These are owner-observed manual passes. The earlier manual passes for client/proposal creation, pricing persistence, autosave, two-tab lock and explicit takeover also remain recorded. No failure was reported in these scenarios.

| Final check | Actual result | Evidence / limit |
| --- | --- | --- |
| `npm.cmd run test:phase2:recovery` | Passed: 9/9 | Deterministic regression cases passed for connection loss during pending save, safe valid-lease retry, expired lease retention, takeover/conflict, membership revocation clearing, local/production invitation URL origin and port, and cross-origin URL rejection. |
| `npm.cmd run lint` | Passed after ignore correction | Excluded ignored generated `.tmp/`, `tmp/` and `.temp/` artifacts; project source/test lint exited 0. |
| `npm.cmd run typecheck` | Passed | `tsc --noEmit` exited 0 after final editor updates. |
| `npm.cmd run build` | Passed | Final Next.js optimized production build compiled, typechecked and generated 12/12 static pages and current application/API routes. |
| `npm.cmd run test:phase2` | Passed on authorized local stack | Final authorized run verified local API `127.0.0.1:55431` before synthetic writes and passed E15–E22, E24, invitation acceptance replay and Storage lifecycle/security assertions. E23 was intentionally not run (Phase 3). |
| Hosted Storage metadata preflight | Passed, no rows | Atim reports the read-only exact-project query returned no bucket metadata rows. `proposal-evidence` does not exist and there is no existing bucket configuration or object data for the migration to change. No hosted write was made. |
| Hosted migration dry run | Passed (owner-reported) | Refreshed non-mutating dry run listed all eight migrations `20261229140000` through `20261229210000` pending. No hosted migrations have been applied. |

**UI/UX gaps for the dedicated refinement stage:** the manual results establish workflow functionality, not visual/accessibility completion. Record these as refinement/verification items: responsive layouts at narrow mobile and tablet sizes; keyboard-only navigation, visible focus and screen-reader announcements for save/lease/recovery status; compare presentation for retained unsaved fields versus latest committed values (current safe path is copy or explicit load); and a consistent pass over loading, empty, denied, conflict and recovery states across clients, proposals, invitations and file operations. No specific visual defect was reported in Atim's manual pass; these are not yet evidenced as tested.

**Hosted migration readiness:** ready to present for Atim's explicit approval. The dry run lists exactly the eight expected Phase 2 migrations; read-only Storage preflight found no existing `proposal-evidence` bucket or rows, so migration `20261229210000` will create the intended private bucket configuration rather than normalize existing data. The final authorized local database/storage integration rerun passed after target verification. Apply remains strictly gated on explicit approval. No deployment, commit, push or Phase 3 work occurred.

**Final command results:** After aligning ESLint global ignores with the existing `.gitignore` entries for `.tmp/`, `tmp/` and `.temp/`, final `npm.cmd run lint` exited 0 against project source and tests. The preceding run had incorrectly traversed generated `phase2-manual-browser-dist` output and produced 1,014 generated-artifact errors; no source lint errors remained after excluding generated temporary output. `npm.cmd run typecheck` and final optimized `npm.cmd run build` passed. `npm.cmd run test:phase2:recovery` passed all nine cases. The final authorized `npm.cmd run test:phase2` rerun passed after the sandboxed attempt was blocked by Docker status access.

**Manual evidence supersession:** Atim's latest report supersedes earlier browser-blocked/pending rows in this document. The listed Phase 2 authenticated browser scenarios all passed, including file lifecycle, invitation acceptance, owner reassignment, archive and stale-editor denial, and offline recovery. Hosted bucket preflight now supersedes the earlier unavailable query: it returned no rows, and `proposal-evidence` does not exist. No hosted migration was applied.

**Authorized final local integration rerun (2026-12-30):** The initial sandboxed invocation failed before writes because Docker status was inaccessible. With authorized access to the isolated Docker stack, `npm.cmd run test:phase2` passed (exit 0). Its preflight parsed the pinned CLI status and confirmed the synthetic-write target was local API `127.0.0.1:55431`; integration assertions then passed E15 two-session lease race, E16/E22 takeover fencing and stale operations, E17 cross-tenant/direct-write/upload validation, E18 reassignment race/audit, E19 archive-save race, E20 membership revocation, E21 expiry/inactivity, E24 persisted recovery, and Storage upload/download/cross-tenant denial/failed-extraction denial/lease-fenced cleanup/takeover/removal. The invitation acceptance replay assertion also passed as part of setup. E23 was intentionally not run because it is Phase 3. No hosted target was used and no hosted migration was applied.

**Migration immutability check:** No Phase 2 migration file was edited after the successful hosted dry run reported by Atim. Current SHA-256 fingerprints (recorded for review) are:

| Migration | SHA-256 |
| --- | --- |
| `20261229140000_phase2_core_drafts.sql` | `E49BB197FC6F816F499AF1891F602C82F4E9477BE17C5ECED393099AF3E48F09` |
| `20261229150000_phase2_file_lifecycle.sql` | `C1F4034C1DBED70D2A7F9B351EF2E2BCF9D83655D731A3ADCDD63DF396FF2870` |
| `20261229160000_phase2_lock_safe_files.sql` | `AA9B5E8428A6C83726191A8B4231215027E96FAA0EE85765DF7E76A2A3771C1B` |
| `20261229170000_phase2_storage_fence_guards.sql` | `8F36744E30323CAF7EFB96B5A238C2FFA9E3352F552DA4F468FEA1A6FEBB0468` |
| `20261229180000_phase2_payload_validation.sql` | `DB95F504FDAD7099BDAF78150F2B9ABE009794E0276189A15BA7BBAD5FE4AF36` |
| `20261229190000_phase2_client_management.sql` | `0C3232256D561F1226C7AE2C707741517E3DA51C4527E2AAACC7F072F5116BFB` |
| `20261229200000_phase2_salesperson_client_scope.sql` | `9C1FAF84C3C9420F09C9EDBD25D462A0B4184E2C8E6EE8BDE1BD83263DB1F8C0` |
| `20261229210000_phase2_install_storage_policies.sql` | `F68C4596776271EDF2A6681020EE97ED20BB96457686DAAEF644516288D03428` |

This successful authorized rerun supersedes the immediately preceding blocked final integration result. Current hosted migration readiness remains: all eight reviewed files unchanged since the owner-reported successful dry run, all eight listed as pending, and read-only Storage metadata confirmed no existing bucket/data. Ready for explicit hosted migration approval only.

**Hosted application handoff (2026-12-30):** Current project identity was confirmed read-only by Supabase CLI as `proposal-platform (aqzcckdcstatiqhqqdmp) · production`. All eight current migration SHA-256 fingerprints match the values recorded after the successful hosted dry run; none of the migration files were edited since that dry run. A fresh CLI migration-list request could not authenticate because this environment has no Supabase account access token. No hosted migration was applied. Prepared `scripts/apply-phase2-hosted.ps1`: it checks the pinned CLI version and all eight exact hashes, prompts with a masked database-password input, runs a fresh dry-run against only the fixed project ref, stops unless the pending version set is exactly the approved eight, then applies with vault updates skipped and prints migration history plus a post-apply dry-run. PowerShell parser validation passed. Run it manually in the repository's Kiro terminal; do not paste the database password into chat. Post-application schema/RLS/Storage and synthetic-account hosted validation remain pending until the script output is available.

**Hosted apply script correction (2026-12-30):** Windows PowerShell 5.1 can promote native stderr output to `NativeCommandError` under `ErrorActionPreference=Stop`. `scripts/apply-phase2-hosted.ps1` now temporarily captures native stdout/stderr with `ErrorActionPreference=Continue`, reads `$LASTEXITCODE` immediately, and restores the prior preference. The masked prompt now sets temporary `SUPABASE_DB_PASSWORD`; CLI arguments no longer contain the password. The variable is removed in `finally`, and the SecureString unmanaged buffer is zero-freed. Pre-apply history listing and the exact eight-version dry-run gate remain before `db push`; fingerprints and `--skip-vault` remain enforced. PowerShell parser check passed, and a native-command probe confirmed stderr was captured while exit code 7 was preserved. Official Supabase CLI documentation confirms `SUPABASE_DB_PASSWORD` is supported for database commands.

A fresh `migration list --remote=aqzcckdcstatiqhqqdmp` in this agent environment remains blocked by missing `SUPABASE_ACCESS_TOKEN`; no history change can be asserted from this invocation. The previous script failed on the dry-run capture line, before its apply command, so it did not apply migrations. The corrected script is ready for the owner-run masked preflight. No hosted changes have been made in this pass.

### Hosted 150000 duplicate-function failure: diagnosis and recovery (2026-12-30)

**Root cause:** `20261229140000_phase2_core_drafts.sql` defines `public.delete_supporting_file(uuid,uuid)`. `20261229150000_phase2_file_lifecycle.sql` later used plain `CREATE FUNCTION` for that exact name and argument signature. PostgreSQL rejects the second definition with SQLSTATE 42723. The second body intentionally changes lifecycle authorization to permit owner or manager cleanup after object removal, so the smallest safe correction is `CREATE OR REPLACE FUNCTION` in 150000. The already-applied 140000 file is preserved. Later 160000 introduces the separate eight-argument lease-fenced overload and revokes authenticated execution on the two-argument legacy overload; 170000 replaces the fenced overload. No authorization, RLS, fencing or Storage policy was weakened.

**Rollback/partial state:** The hosted database could not be queried from this environment because no Supabase access token or entered DB password is available, so actual remote history/function state is not claimed as observed. Supabase CLI migration files run transactionally by default unless explicitly marked to disable transactions; none of these eight files has that directive. Thus the expected result of 150000's failure is rollback of that whole migration, including its initial `CREATE OR REPLACE finalize_supporting_file`, and no 150000 history row. The separate 140000 migration should remain applied. Dashboard queries in `tests/integration/hosted-phase2-readonly-diagnostic.sql` inspect the actual version rows, function body/owner/ACL/security config, the first 150000 replacement's possible presence, schema markers, RLS, bucket and policy state without writes. If 150000 is absent and the finalize function is still the 140000 definition, the hosted failure rolled back fully; if the 150000 finalize body appears without a history row, partial effects occurred and must be reviewed before any retry. No `migration repair` is proposed.

**Why the earlier local integration suite passed:** `scripts/test-phase2.ps1` only validates local Supabase status and launches `tests/integration/phase2-core.mjs`; it does not replay migrations. It exercised a database whose Phase 2 schema had already been installed, so it could pass without discovering that the current migration source chain fails on a clean apply. The new disposable clean replay caught the source-chain error before correction.

**Correction and local validation:** Changed only 150000 from `CREATE FUNCTION` to `CREATE OR REPLACE FUNCTION`, with a comment that 140000 already introduced the signature. Corrected-file SHA-256 is `4BAFDDA57426A6C524058B27C831A4C0A2DFC67337671CBC530D518B7E64C46B`. A separate temporary Supabase project on ports 56730–56737 was reset and replayed from the Phase 1 migration through all eight Phase 2 migrations; all nine applied successfully. Read-only migration history listed all nine. The existing Phase 2 security audit returned true for all six RLS tables, direct-write denial, guarded RPC grants, hidden lease table, legacy unfenced delete denial, helper grant and all three Storage policies. Catalog checks showed both delete overloads owned by postgres, `SECURITY DEFINER`, empty search path; the two-argument overload is not executable by authenticated or anon, while the eight-argument fenced overload is executable by authenticated and denied to anon. The bucket was private, 10 MiB, with the four expected MIME types. The disposable stack was stopped after validation; the existing local stack and hosted project were not changed.

**Updated hosted application gate:** `scripts/apply-phase2-hosted.ps1` now verifies all eight fingerprints (including the corrected 150000 fingerprint), requires actual remote history to show 140000 applied and exactly 150000–210000 pending, performs a fresh dry-run with the exact seven-version pending set, and requires the explicit typed phrase `APPLY 150000-210000` before applying. It uses the masked prompt and temporary `SUPABASE_DB_PASSWORD`, handles native stderr with the real exit code, clears the environment variable, skips Vault updates, then verifies post-apply history and no remaining dry-run migrations. Its PowerShell syntax check passed. No hosted application was attempted after the failure.

**Hosted partial-application report supersedes earlier pre-application status:** Atim now reports `20261229140000` applied and `20261229150000` failing at duplicate `delete_supporting_file`. Earlier entries saying no Phase 2 hosted migrations had been applied described the state before this attempt. Since 140000 includes a guarded upsert for `proposal-evidence`, the bucket may now exist; the prior empty-bucket result was pre-application only. This agent still has not queried hosted history/catalog, so the read-only dashboard diagnostic is required to confirm the exact post-failure state before retrying.

**Dashboard observations supplied by Atim (2026-12-30):** Hosted migration history shows only `20261229100000` and `20261229140000` applied. The reported existing `public.delete_supporting_file(uuid,uuid)` is owned by postgres, `SECURITY DEFINER`, has an empty search path, and grants execute to postgres and authenticated. This matches the 140000 baseline before later 160000 revokes authenticated access to the legacy overload. It also confirms the legacy function remains present in the current hosted baseline; keep Phase 2 file operations unavailable until the remaining reviewed migrations are applied and verified.

These results show no 150000 migration-history row. At that checkpoint the definition/policy comparison was pending; Atim supplied both query results later, and those findings are recorded in the section below. No hosted action was performed by this agent.

Current file verification: 140000 remains SHA-256 `E49BB197FC6F816F499AF1891F602C82F4E9477BE17C5ECED393099AF3E48F09`, matching its recorded pre-attempt fingerprint. Corrected 150000 changes only the duplicate function declaration from `CREATE FUNCTION` to `CREATE OR REPLACE FUNCTION`, with an explanatory comment, and hashes to `4BAFDDA57426A6C524058B27C831A4C0A2DFC67337671CBC530D518B7E64C46B`. Its fingerprint differs from the prior successful dry-run version and must be displayed/approved during a fresh dry-run before application. The guarded application script expects 140000 applied and exactly 150000–210000 pending, checks all eight current file fingerprints, and requires explicit typed owner authorization.

**Supabase migration-history parser regression (2026-12-30):** Atim's captured Windows PowerShell output uses a Markdown table (not JSON): version values are backtick-wrapped and pending remote cells are a backtick-wrapped blank. Added `scripts/lib/parse-supabase-migration-history.ps1`, wired it into the guarded hosted script, and added `tests/unit/phase2-migration-history.ps1` with the exact supplied table. It verifies the CLI target, reads `20261229100000` and `20261229140000` as applied, and reads exactly `20261229150000`–`20261229210000` as pending. Unit test and PowerShell syntax checks pass. The guarded script still checks the eight fingerprints, actual history, exact fresh dry-run set, masked environment password cleanup, and the typed approval phrase. No hosted action was run. The function metadata supplied earlier matches the 140000 baseline; no actual `finalize_supporting_file` or `proposal_evidence_delete` result rows were present in the latest pasted terminal output, so those comparisons remain dependent on the dashboard query output.

**Hosted 150000 rollback confirmation (2026-12-30):** Atim's read-only SQL Editor results show `finalize_supporting_file(uuid,uuid,text,text,text)` still has the 140000 body: the `p_state='ready' AND storage.objects exists` branch, followed by the `elsif p_state='ready'` unavailable error. Its postgres ownership, SECURITY DEFINER mode, empty search path and postgres/authenticated ACL also match 140000. The `proposal_evidence_delete` policy is exactly the 140000 qualification: path matches the object, creator and proposal owner are the current authenticated user, proposal status is draft, and membership is active. Combined with the confirmed migration history containing only 100000 and 140000, the original two-argument delete function still matching 140000, no 150000 row, and Supabase CLI's per-migration transaction behavior, this establishes that the failed 150000 migration left no partial changes. 140000 remains byte-for-byte unchanged at SHA-256 `E49BB197FC6F816F499AF1891F602C82F4E9477BE17C5ECED393099AF3E48F09`. No hosted migrations were applied by this agent; remaining seven are still subject to fresh guarded dry-run and explicit approval.

**Hosted 150000 rollback confirmation (2026-12-30):** Atim's read-only SQL Editor results show `finalize_supporting_file(uuid,uuid,text,text,text)` still has the 140000 body: the `p_state='ready' AND storage.objects exists` branch, followed by the `elsif p_state='ready'` unavailable error. Its postgres ownership, SECURITY DEFINER mode, empty search path and postgres/authenticated ACL also match 140000. The `proposal_evidence_delete` policy is exactly the 140000 qualification: path matches the object, creator and proposal owner are the current authenticated user, proposal status is draft, and membership is active. Combined with the confirmed migration history containing only 100000 and 140000, the original two-argument delete function still matching 140000, no 150000 row, and Supabase CLI's per-migration transaction behavior, this establishes that the failed 150000 migration left no partial changes. 140000 remains byte-for-byte unchanged at SHA-256 `E49BB197FC6F816F499AF1891F602C82F4E9477BE17C5ECED393099AF3E48F09`. No hosted migrations were applied by this agent; remaining seven are still subject to fresh guarded dry-run and explicit approval.
### Hosted migration application reported complete; final validation handoff (2026-12-30)

Atim reported that the authorized Phase 2 migration run completed against `proposal-platform` (`aqzcckdcstatiqhqqdmp`): all nine local and remote migration versions match (Phase 1 `20261229100000` plus Phase 2 `20261229140000` through `20261229210000`), and the final dry run returned `Remote database is up to date.` This is owner-reported CLI evidence; it was not independently retrieved by this session. No hosted query or authenticated hosted request was executed here.

Current local SHA-256 fingerprints, checked during this pass, are:

| Migration | SHA-256 |
| --- | --- |
| `20261229100000_phase1_identity_tenancy.sql` | `48E9FCC2143DC9DD4D647B4C4153EBBBD7D7EDC90D57516EEB7609118133BC2A` |
| `20261229140000_phase2_core_drafts.sql` | `E49BB197FC6F816F499AF1891F602C82F4E9477BE17C5ECED393099AF3E48F09` |
| `20261229150000_phase2_file_lifecycle.sql` | `4BAFDDA57426A6C524058B27C831A4C0A2DFC67337671CBC530D518B7E64C46B` |
| `20261229160000_phase2_lock_safe_files.sql` | `AA9B5E8428A6C83726191A8B4231215027E96FAA0EE85765DF7E76A2A3771C1B` |
| `20261229170000_phase2_storage_fence_guards.sql` | `8F36744E30323CAF7EFB96B5A238C2FFA9E3352F552DA4F468FEA1A6FEBB0468` |
| `20261229180000_phase2_payload_validation.sql` | `DB95F504FDAD7099BDAF78150F2B9ABE009794E0276189A15BA7BBAD5FE4AF36` |
| `20261229190000_phase2_client_management.sql` | `0C3232256D561F1226C7AE2C707741517E3DA51C4527E2AAACC7F072F5116BFB` |
| `20261229200000_phase2_salesperson_client_scope.sql` | `9C1FAF84C3C9420F09C9EDBD25D462A0B4184E2C8E6EE8BDE1BD83263DB1F8C0` |
| `20261229210000_phase2_install_storage_policies.sql` | `F68C4596776271EDF2A6681020EE97ED20BB96457686DAAEF644516288D03428` |

The previous reports of only `100000`/`140000` being applied and the `150000` rollback describe the earlier failed attempt; they are superseded by Atim's successful application report above. The correction in `150000` remains the reviewed `CREATE OR REPLACE` change. No migration file was changed in this final validation pass.

| Final hosted check | Result | Evidence / limit |
| --- | --- | --- |
| Hosted migration application and final dry run | Passed, owner-reported | Atim reports all nine versions match and the final dry run says the remote database is up to date. |
| Hosted catalog checks | Passed, owner-reported | Atim ran all 11 read-only SQL Editor queries; detailed results and the single expectation correction are recorded in the next section. This session did not independently connect to hosted PostgreSQL. |
| Hosted authenticated smoke (tenancy, proposal, autosave, lease, private file, Phase 1 auth) | Passed, owner-reported | Atim subsequently confirmed hosted functional smoke completion using authorized synthetic accounts. See the final hosted smoke results below. |
| `npm.cmd run lint` | Passed | Fresh final local run exited 0. |
| `npm.cmd run typecheck` | Passed | Fresh final `tsc --noEmit` exited 0. |
| `npm.cmd run build` | Passed | Fresh Next.js 16.5.2 optimized production build compiled, completed TypeScript, generated all 12 static pages and finalized the route manifest. |
| `git diff --check` | Passed after progress-log whitespace fix | No whitespace errors. Git reports only expected LF-to-CRLF normalization notices for tracked text files. |
| Local integration rerun | Not repeated in this final pass | The successful isolated integration and Storage runtime results recorded earlier remain the latest actual run; the final task did not repeat the full local suite. |

The read-only query set checks exact migration history, the six Phase 2 RLS tables and key columns, guarded RPC privilege/search-path metadata (including denial of the legacy two-argument delete overload), private lease-table grants, Phase 2 policies, bucket configuration, all three Storage policies, and Phase 1 table/RPC state. The runbook specifies a short authenticated smoke using existing synthetic accounts in separate tenants. These are preparation artifacts, not claims that hosted validation passed.

No hosted mutation, real-user change, email delivery, Claude request, deployment, commit or push was performed in this final pass. Hosted catalog evidence is now owner-reported as passed; authenticated hosted smoke evidence and owner review remain pending.

### Hosted catalog validation and lease-table RLS expectation (2026-12-30)

Atim reports all 11 hosted read-only catalog queries completed against `proposal-platform` (`aqzcckdcstatiqhqqdmp`). Reported results: all nine migration versions match; all six Phase 2 tables have RLS enabled; all 17 expected Phase 2 columns exist; all 15 Phase 2 RPCs exist with expected grants, `SECURITY DEFINER` and empty search paths; the legacy two-argument delete overload is denied to `authenticated` and `anon`; Phase 2 tenant-scoped SELECT policies exist; `proposal-evidence` is private with a 10 MiB limit and the four approved MIME types; and all three expected Storage policies exist, including lease-fenced insert and delete. All six Phase 1 tables have RLS enabled, and the Phase 1 policies and nine RPCs are present with expected permissions. These are owner-reported query results; no credentials or hosted database session were available to independently rerun them in this session.

**Lease-table discrepancy resolved as a validation documentation error, not a security defect.** The hosted result for `draft_edit_leases` is: `authenticated_can_select=false`, `anon_can_select=false`, `rls_enabled=true`, `force_rls=false`. This matches the intended schema and migration chain:

- The approved architecture describes lease state as private, requires the persistent lease row to be exposed only through guarded DTOs, and prohibits direct table access. It does not require `FORCE ROW LEVEL SECURITY`.
- Migration `20261229140000` enables RLS on `draft_edit_leases`, revokes table privileges from `public`, `anon`, and `authenticated`, and intentionally creates no direct lease-table policy. It does not issue `FORCE ROW LEVEL SECURITY`.
- The lease and draft mutation RPCs are `SECURITY DEFINER` functions with an empty `search_path`. Their guarded operations require direct access to the private lease rows while checking actor verification, active membership, proposal ownership/current version, client instance, hashed token, fence, owner epoch, expiry, and revision as appropriate.
- With RLS enabled, no client policy, and direct SELECT privilege revoked, `authenticated` and `anon` cannot read lease rows. Keeping `FORCE RLS` off preserves the trusted function-owner execution boundary for these RPCs. Forcing RLS could make owner-context functions subject to row policies and block their lease access; it is neither stated in the architecture nor implemented in the reviewed migrations.
- The clean local replay previously passed the lease concurrency, takeover/fencing, stale operation, reassignment, archive, expiry, and membership-revocation integration assertions. Its catalog audit confirmed RLS enabled and lease-table direct access hidden. This supports the intended boundary, though the local audit did not separately assert `relforcerowsecurity=false`.

The diagnostic SQL comment that expected `force_rls=true` was incorrect. `tests/integration/hosted-phase2-readonly-diagnostic.sql` now correctly expects `RLS=true` and `FORCE RLS=false` for this table, and explains why. The owner summary supplied with the 11 results did not include `draft_edit_leases` or its RPC owners, so query 5a also returns that ownership metadata read-only for explicit confirmation. The migrations do not change ownership; they create the table and functions in the trusted migration execution context. No database security setting or migration was changed.

Atim subsequently reported completion of authenticated hosted functional smoke checks; see the final Phase 2 completion section below. No Phase 3 work, hosted mutation, commit, push, deployment, email delivery, or Claude request was performed by this agent.

### Phase 2 hosted functional smoke and completion (2026-12-30)

Atim reports the hosted functional smoke suite completed successfully against `proposal-platform` (`aqzcckdcstatiqhqqdmp`) using authorized synthetic accounts and data. Results recorded from the owner report:

| Validation | Result | Recorded evidence |
| --- | --- | --- |
| Lease table and guarded RPC ownership | Passed, owner-reported | The read-only ownership query was run and reported as matching the expected trusted database-owner boundary for `draft_edit_leases` and its guarded RPCs. The owner report did not include the exact role-name rows. |
| Authentication | Passed, owner-reported | Synthetic hosted account sign-in and authenticated workspace access succeeded. |
| Workspace / tenant isolation | Passed, owner-reported | Users were confined to their authorized workspace; cross-workspace proposal access was denied. |
| Proposal persistence | Passed, owner-reported | A synthetic proposal was created, saved, and remained available after reopening. |
| Editing lease enforcement | Passed, owner-reported | The active editor could persist changes; a competing session was prevented from writing while it did not hold the lease. |
| Private supporting-file lifecycle | Passed, owner-reported | Synthetic supporting file upload, authorized access/download, and removal completed through the private lifecycle. Cross-workspace access remained denied. |
| Hosted catalog validation | Passed, owner-reported | All 11 catalog checks passed as recorded above, including migration history, Phase 1/2 RLS and RPC permissions, bucket restrictions, and Storage policies. The `force_rls=false` lease-table result matches the intended security boundary. |

**Phase 2 status at this checkpoint: Complete.** Local integration, Storage runtime, browser, and recovery results are recorded in the earlier continuation sections; hosted migration, catalog, and functional smoke completion are owner-reported above. Phase 2 is closed at this boundary. No further functional changes were made for this completion record. Phase 2.5 and Phase 3 were unstarted at this checkpoint; the later Phase 3 work is recorded below. No hosted changes, commit, push, or deployment were performed by this agent in this turn.

## Phase 3 — AI proposal generation and editor (2026-12-30)

**Implementation plan:** adapt the committed Phase 2 schema without editing its applied migrations; add durable, tenant-scoped operations/outbox/candidates/document/usage/budget records and guarded RPCs; add the pinned Inngest worker/dispatcher and typed mock/Anthropic adapters; expose a compact candidate workflow in the existing editor; then replay migrations and test on disposable local Supabase before handing the local mock flow to the owner. Approval, PDF release, client delivery, deploy and Phase 4 remain out of scope.

### Baseline decisions and schema differences

- Phase 2 stores intake and commercial values as validated JSON on mutable `proposal_versions`, with a revision counter, a current-version pointer and a separate `draft_edit_leases` row. It has no generation operation, outbox, candidate, structured document, AI usage or budget records. Phase 3 adds these as new tables/columns and leaves Phase 1/2 migrations untouched.
- Phase 3 persists generated narrative as a separate candidate. Acceptance and manual section saves use the existing proposal/version/lease lock order and revision CAS. Internal worker claims are separate from human edit leases. Events carry only an operation UUID; no prompt, source text, lease token, or credentials are included.
- The implemented Phase 2 intake does not provide a separate authoritative “confirmed timeline” or approved organization terms record. Consequently timeline output is labeled unconfirmed when no confirmed source exists, investment comes only from existing canonical commercial JSON, and terms remain explicitly non-contractual unless such approved source data is available. AI output cannot set canonical price, currency, timeline confirmation, or terms.
- Operation/candidate RLS follows existing Phase 2 proposal read visibility; same-organization membership alone is insufficient to read another owner’s private generation data. Database budgets use integer micro-dollars, and mock usage is labeled synthetic.

### Changes

- Added `supabase/migrations/20261230220000_phase3_generation_operations.sql` and `supabase/migrations/20261230221000_phase3_generation_worker.sql`. The first adds the structured proposal document, durable operations, outbox, candidates, usage ledger, exact budget records, restrictive grants/RLS, idempotent request creation and transactional budget reservation. The second adds worker/outbox claims and recovery, state transitions, provider outcome settlement, candidate lifecycle, lease-fenced section save/accept, and budget configuration. No earlier migration file changed.
- Added typed, server-only schema/context/provider modules with deterministic mock and failure fixtures plus a real Anthropic Messages adapter. No Claude API call was made. Production does not silently fall back to mock; the adapter disables SDK retries, applies a timeout/token bounds, validates stop reason/shape and requires explicit model/key/pricing configuration.
- Added the Inngest 4.28.1 SDK and 1.60.0 CLI, signed App Router SDK endpoint, database-backed operation worker, outbox dispatch and scheduled reconciliation. Development mode is process-scoped and explicitly local. No Inngest Cloud event was sent.
- Added generation initiation, candidate read/accept/discard and manual section save endpoints, plus a minimal existing-editor panel for status, mock-mode identification, preview, compare, gaps, accept/discard and single-section regeneration.
- Added verified local-only launch/build/test PowerShell wrappers, `.env.example` placeholders, README commands and [the Phase 3 setup and validation runbook](phase3-setup-and-validation.md). Existing `.env.local` was not edited. Test credentials were process-scoped and no credential values are recorded in this document.

### Migration and automated evidence

| Check | Result | Evidence / limits |
| --- | --- | --- |
| Clean local migration replay | Passed | Disposable project ID `proposal-platform-phase3-replay-20261230`, API `127.0.0.1:57141`; clean replay applied all 11 versions: Phase 1 `20261229100000`, Phase 2 `20261229140000`–`20261229210000`, and Phase 3 `20261230220000`, `20261230221000`. No owner stack reset. |
| Root owner-local migration history | Not rerun after the final worker-guard correction | The owner stack was preserved and not reset. Earlier history evidence predates the revised 221000 fingerprint; the final eleven-version replay was verified on the named disposable stack. |
| `npm.cmd run test:phase3:unit` | Passed, 14 tests | Provider/schema, deterministic fault fixtures, commercial formatting and conflict classification, conservative input bound, no-op snapshot, and stale-candidate presentation; mock only. |
| Clean migration replay + `npm.cmd run test:phase3:integration` | Passed | Disposable local Supabase project `proposal-platform-phase3-replay-20261230`, API `127.0.0.1:57141`; all eleven Phase 1, Phase 2, and Phase 3 migrations replayed from clean state. Synthetic accounts/data only. Covered full and section mock candidates, explicit acceptance, preservation, manual save CAS, duplicate request reuse, outbox retry and worker replay, proposal-aware RLS/direct-write denial, unauthorized initiation, stale lease/fence, reassignment/archive, E23 expiry/reacquire, membership revocation before and after provider start, unknown provider outcome no-retry, empty intake, kill switch, exhausted budget, user concurrency, and simultaneous project/org reservation race (exactly one of two concurrent reservations won). The owner’s root local database was not reset. |
| `npm.cmd run test:phase1` | Passed | Existing local synthetic auth/tenancy/invitation/role/RLS suite ran against the root local stack after the additive migrations. |
| `npm.cmd run test:phase2` | Passed | Existing Phase 2 lease, revision, authorization, client and private file lifecycle integration suite ran against the root local stack after the additive migrations. |
| `npm.cmd run test:phase2:recovery` | Passed | 9 existing deterministic recovery cases. |
| `npm.cmd run lint` | Passed | ESLint. |
| `npm.cmd run typecheck` | Passed | `tsc --noEmit`. |
| `npm.cmd run build:phase3:local` | Passed | Next.js 16.5.2 optimized production build, type validation and route generation (including `/api/inngest`); process-level local Supabase and mock values only. |
| `git diff --check` | Passed | No whitespace errors. Expected LF-to-CRLF notices only. |
| Hosted Phase 3 migration/apply | Not run | No hosted query or migration occurred. Owner review of new fingerprints and clean replay is required before any separate hosted approval. |
| Real Claude request | Not run by policy | Mock evidence is not mandatory real-Claude acceptance evidence for T01/T04. Separate owner approval and a capped plan are still required. |

Two issues were found by the isolated replay and corrected before the final clean replay: an undeclared worker `v_project`/`v_budget` row variable, and audit resource UUID values passed to text columns without explicit casts. A subsequent database run exposed an ambiguous `operation_id` output reference in worker finish logic; that was qualified. The integration run then found that the test’s expired-lease timestamps violated the existing lease constraint; the test now shifts acquisition/renewal times consistently. Finally, the concurrent reservation case initially left a fixture concurrency limit at 2; the test now restores limit 1 before its later user-limit assertion. All corrected SQL was replayed cleanly before the final passing integration run.

### Manual owner validation and remaining limits

Use the manual browser sequence in `docs/phase3-setup-and-validation.md` with local synthetic accounts, the verified root local stack, `npm.cmd run dev:phase3:local` and `npm.cmd run inngest:dev`. The exact app/API/APP_URL targets are port 3001/55431. At the time of this checkpoint, port 3001 was already occupied by existing Node processes; this agent did not inspect their process command lines, terminate them, or connect a browser to them. Manual authenticated browser acceptance therefore remains **Not run** until the owner frees the port and starts the isolated launcher.

Actual Inngest HTTP signature validation was not exercised against a production signing key; no signing secret was requested or displayed. Browser HTTP workflow and live event delivery were not exercised in this run. Real Claude remains untested and unapproved. UI refinement is intentionally deferred to the owner’s separate approved prototype. The local mock/database workflow is ready for owner review, but the full Phase 3 gate is not represented as owner-accepted complete until manual browser checks and any required real-Claude evidence are reviewed. No Phase 3 hosted migration, commit, push, deployment, external email, Claude call, approval/PDF/delivery feature, or Phase 4 work was performed.

**Recommended commit message:** `feat: add durable mock proposal generation and candidate editor`

### Phase 3 finalization record (2026-12-30)

This record supersedes earlier Phase 3 checkpoint text where it says the owner's browser workflow was not run. Seven Phase 3 browser tests below are owner-reported actual results. No additional browser scenarios are claimed. Small finalization corrections were made after those tests; only the targeted retest at the end remains requested.

#### Owner-reported manual browser evidence

Environment: app `http://127.0.0.1:3001`, local Supabase API `http://127.0.0.1:55431`, Inngest dashboard `http://127.0.0.1:8288`, provider `mock`. Synthetic workspace `Acme Sales — Phase 2 Test`, client `Horizon Retail Ltd`, proposal `Inventory and Sales Reporting Automation`.

| Test | Result | Actual evidence |
| --- | --- | --- |
| 1. Full proposal generation | Passed, owner-reported | Inngest ran the worker; ten stable sections appeared in a separate pending candidate; saved content was unchanged before acceptance; sources, gaps and warnings displayed. Candidate based on revision 14; operation ref `3fc85944`, candidate ref `515da668`; UI identified synthetic mock output. |
| 2. Full candidate acceptance | Passed, owner-reported | Owner accepted candidate; revision advanced 14 to 15; generated content persisted after refresh. |
| 3. Section regeneration | Passed, owner-reported | Executive summary regenerated, reviewed and accepted; observed comparison preserved other content. Intermediate revision increases happened during raw-interface interaction; exact cause was not independently established. |
| 4. Manual section editing | Passed, owner-reported | Manual generated-content edit saved and survived page refresh. |
| 5. Stale candidate protection | Passed, owner-reported | After a newer human edit, earlier executive-summary candidate could not be accepted; newer text remained. |
| 6. Lease takeover | Passed, owner-reported | Tab B explicitly took over; Tab A lost write and candidate-acceptance access; Tab B could accept the valid candidate. |
| 7. Unauthorized same-workspace access | Passed, owner-reported | Daniel Test (Sales Rep) could not see the restricted proposal in the active list; his separately assigned archived proposal remained visible; direct URL returned 404 and exposed no restricted content. |

These owner results do not independently evidence cross-tenant SQL/RLS bypass, lease expiry, membership revocation, concurrent budget reservation, provider timeout recovery, or Inngest signature validation; those are separate automated or not-run items below.

#### Corrections made during finalization

- Removed a stale server-rendered revision from the page heading; live editor revision remains the displayed revision source.
- After acquiring/taking over a lease, the editor now verifies current authorization, assignment, version, owner epoch and latest committed revision before making inputs editable. Clean stale tabs load latest values first; differing retained dirty content remains blocked for manual recovery/compare.
- Autosave compares normalized intake and commercial data against the last verified committed snapshot. Reverting to saved content does not issue a write. `save_proposal_section` performs membership, assignment, version, revision, and lease checks before its no-op return, so an unchanged/empty missing section creates no revision, contributor record or save audit.
- Candidate presentation marks pending candidates stale when `base_revision !== live revision`, gives the reason, removes acceptance, and leaves explicit discard available. Accepted/discarded candidates have no actions.
- Investment content now renders readable exact minor-unit fixed/range/TBD values. It never renders the internal commercial JSON. Zero configured tax remains explicitly unconfirmed; an excluding-tax note produces a tax gap without a false numerical conflict. Real mismatch warnings remain.
- The Claude input preflight now bounds UTF-8 bytes across system and user content plus framing headroom, before any provider call; SDK retries remain disabled. This avoids using a rough character/3 token estimate for the input ceiling.

#### Migration fingerprints and review

The nine committed Phase 1/2 migration files remain unchanged relative to commit `7f5ba7c77ee6ca43bdbab275e098728f4546f19c`. Review fingerprints:

| Version | File | SHA-256 |
| --- | --- | --- |
| 20261229100000 | `20261229100000_phase1_identity_tenancy.sql` | `48e9fcc2143dc9dd4d647b4c4153ebbbd7d7edc90d57516eeb7609118133bc2a` |
| 20261229140000 | `20261229140000_phase2_core_drafts.sql` | `e49bb197fc6f816f499af1891f602c82f4e9477be17c5eced393099af3e48f09` |
| 20261229150000 | `20261229150000_phase2_file_lifecycle.sql` | `4bafdda57426a6c524058b27c831a4c0a2dfc67337671cbc530d518b7e64c46b` |
| 20261229160000 | `20261229160000_phase2_lock_safe_files.sql` | `aa9b5e8428a6c83726191a8b4231215027e96faa0ee85765df7e76a2a3771c1b` |
| 20261229170000 | `20261229170000_phase2_storage_fence_guards.sql` | `8f36744e30323caf7efb96b5a238c2ffa9e3352f552da4f468fea1a6febb0468` |
| 20261229180000 | `20261229180000_phase2_payload_validation.sql` | `db95f504fdad7099bdaf78150f2b9abe009794e0276189a15ba7bbad5fe4af36` |
| 20261229190000 | `20261229190000_phase2_client_management.sql` | `0c3232256d561f1226c7ae2c707741517e3da51c4527e2aaacc7f072f5116bfb` |
| 20261229200000 | `20261229200000_phase2_salesperson_client_scope.sql` | `9c1faf84c3c9420f09c9edbd25d462a0b4184e2c8e6ee8bde1bd83263db1f8c0` |
| 20261229210000 | `20261229210000_phase2_install_storage_policies.sql` | `f68c4596776271edf2a6681020ee97ed20bb96457686daaef644516288d03428` |
| 20261230220000 | `20261230220000_phase3_generation_operations.sql` | `9770863675a5bc7c7db3524317a7396897257e2100869b8c7670cd509ca15eb5` |
| 20261230221000 | `20261230221000_phase3_generation_worker.sql` | `bd9b955049a41bbcbc66e52a16dad3699c106995d68db9af226dc9da8af71339` |

Static review: Phase 3 is additive; it adds the version document column and nullable audit links, creates budget/operation/outbox/candidate/usage tables, and creates indexes, tenant-scoped composite FKs, RLS and guarded RPCs. It does not drop or rewrite existing proposal, client, file or audit business data. A budget configuration row is seeded per existing org. The database relies on the already-present `pgcrypto` extension (`extensions.digest`); it adds no extension. The existing lock sequence remains org/membership → proposal → version → human lease (where the user mutation needs it) → operation → budget. Human leases and worker claim IDs/expiry remain separate. All public Phase 3 RPCs have empty `search_path` in their definitions; internal worker/project settings RPCs are intended for service role, while request/edit/accept/discard/org-budget controls are granted to authenticated and perform authorization checks. Table RLS is enabled; no `FORCE RLS` change is added.

A guarded hosted script is prepared at `scripts/apply-phase3-hosted.ps1`. It verifies the exact project ref, all eleven hashes, nine applied baseline versions, exactly `20261230220000` and `20261230221000` pending, a fresh dry run, actual native exit codes, and a final history/dry-run after an owner-authorized apply. It handles CLI tables with backticks and blank remote cells and the pinned CLI's local JSON history. The exact parser test is `npm.cmd run test:phase3:hosted-parser`. No hosted apply occurred.

Read-only catalog SQL is in `scripts/phase3-remote-verify.sql`. Hosted Phase 3 history/catalog/dry-run status: **Not run in this finalization session**; no hosted credential/session was used. The owner's prior hosted Phase 2 status is still the nine-version baseline supplied above, but the new Phase 3 hosted history is unverified until the guarded script runs with authorized connectivity. No real hosted objects were queried or modified.

#### Automated evidence and current status

| Check | Result | Notes |
| --- | --- | --- |
| `npm.cmd run test:phase3:unit` | Passed, 14 tests | Final provider/schema, deterministic fault fixtures, commercial formatting/conflict classification, byte-bound input ceiling, no-op snapshot and stale-candidate tests; mock only. |
| `npm.cmd run test:phase3:hosted-parser` | Passed | Exact Markdown/backtick + blank-cell captured history, expected Phase 2 and Phase 3 pending sets, dry-run and up-to-date text, plus local pinned CLI JSON format. No network. |
| Clean migration replay + Phase 3 DB integration | Passed | The named disposable target `proposal-platform-phase3-replay-20261230`, API `127.0.0.1:57141`, replayed all eleven current migrations from clean state and passed the focused synthetic integration suite. The owner’s root local database was not reset. |
| Phase 1/2 and Phase 2 recovery suites | Passed | `test-phase1.ps1` and `test-phase2.ps1` ran with local target verification; the Phase 2 E15–E22/E24 and file lifecycle suite passed. `npm.cmd run test:phase2:recovery` passed 9/9. The owner database was not reset. |
| ESLint, typecheck, production build, `git diff --check` | Passed after final fixes | Build used local-only process settings and isolated `.next-phase3-validation`; owner app at port 3001 remained undisturbed. |
| Real Claude | Not run | No key read or requested, no model call. Separate owner approval required. |
| Hosted migration and post-migration validation | Not run | No hosted changes. See `docs/phase3-hosted-validation.md`. |
| Production Inngest signature / deployed event | Not run | Local worker execution is owner-reported; production key, sync and deployment remain pending. |

The clean replay harness exposed two Windows/pinned-CLI details: normal CLI stderr must be captured without throwing in PowerShell, and local `migration list` emits JSON rather than the hosted Markdown table. Both formats have parser regressions. The final run replayed all eleven current migrations and passed the integration suite, including the new pre-provider revocation regression.

#### Remaining gates and focused retest

The owner’s manual 7-test evidence is recorded, and the entire sequence does not need repetition. Target only: (1) stale tab takeover refreshes the latest authorized revision before inputs enable; (2) restore-to-identical saved field/section content does not create a revision; (3) old candidate becomes visibly stale after a newer revision; and (4) canonical fixed/range/TBD investment text and tax gap display. See [`docs/phase3-setup-and-validation.md`](phase3-setup-and-validation.md).

Deferred UI refinement belongs to the owner’s separately approved prototype. Real-Claude T01/T04 acceptance, hosted Phase 3 apply/catalog/smoke, and production Inngest signature/event remain pending; Phase 3 is therefore **not marked fully complete**, and Phase 4 was not started.

**Recommended commit message:** `feat: add durable mock proposal generation and candidate editor`
Final security review found that membership, ownership, revision and context were checked at worker claim/context load, but not repeated in the last RPC before an external provider request. Migration `20261230221000` now rechecks organization state, active membership, draft owner/epoch/version/revision and the context fingerprint under the established organization/member → proposal → version → operation lock order immediately before recording `provider_started_at`. On mismatch it marks the operation stale, releases a pre-provider reservation, writes a sanitized audit event, and returns false. The clean disposable integration regression revokes membership after context load but before this marker and verifies stale state with no provider-start timestamp. No new migration version was added; the reviewed 221000 fingerprint above reflects this correction. The root owner database was not repaired or reset.

## Phase 4 - independent approval and immutable PDF (2026-12-31)

**Status: local implementation complete; core automated validation passed; full acceptance remains pending the specific fault-injection and HTTP/runtime evidence listed below.** Owner browser review is deferred to the approved prototype. Hosted migration/application, deployed Inngest signature evidence, and real Claude acceptance remain not run. Phase 5 and delivery were not started.

### Implemented

- Added five ordered, additive migrations for review statuses and immutable snapshots, reviewer/decision/revision history, the shared durable PDF export operation, guarded export/artifact RPCs, private bucket configuration, bounded history, and generation-candidate lifecycle guards. The prior 11 Phase 1-3 migration files were checked against their established SHA-256 baseline by the disposable replay guard and were unchanged.
- Submission freezes database-saved content only. Database readiness, current lease/fence/revision/owner epoch, membership, client/contact, canonical commercial data, sources and independent reviewer eligibility are checked transactionally. The canonical frozen envelope is serialized and hashed in PostgreSQL; reviewers cannot decide their own or contributed versions. Decisions are append-only and one concurrent reviewer wins. Revision creates a new current draft while retaining prior snapshot, decision and contribution lineage.
- Reused the Phase 3 operation/outbox/claim infrastructure for `proposal/pdf-export.requested`; event payloads carry only the operation ID. Export and download each recheck current approval/version/access. PDF bytes are reserved, uploaded privately without overwrite, fetched and digest-checked before ready settlement. A controlled retryable renderer failure and explicit one-time retry were exercised. Export keeps business status approved and is not delivery.
- Added a server-only PDFKit renderer with pinned `pdfkit@0.21.0`, bundled Liberation Sans and its license, a deterministic `proposal-template-v1`, canonical fixed/range/TBD pricing and separate snapshot/PDF-byte hashes. Added minimal existing-workflow submission, review, history/revision, export and download controls without replacing the interface design.
- Revision cloning retains the frozen client snapshot, accepted narrative, commercial facts and proposal contributor lineage. Source paths/content are intentionally not cloned into a new version; frozen source evidence must be reattached to the new draft. This avoids extending existing path-bound file authorization to another version.

### Migration fingerprints

| Version | File | SHA-256 |
| --- | --- | --- |
| 20261230230000 | `20261230230000_phase4_review_statuses.sql` | `E6028D7A55FBA2DB93445E130F21FBC78E363AAB3F3AB615117C6790A5F9A109` |
| 20261230231000 | `20261230231000_phase4_approval_snapshots.sql` | `A192813385620D9959E61FA4FF17C40D26EBFCB1028A9A21430CB6A2FF90FBB4` |
| 20261230232000 | `20261230232000_phase4_pdf_operation_schema.sql` | `A1EE84F5903C16FE5AD82B4BDF2170CF2AE59DEEDE477E9FE0EF4E7482C5078F` |
| 20261230233000 | `20261230233000_phase4_pdf_export_workflow.sql` | `0C6D26ABF30E7FF5D99F6182878D8D40A46B186C8362A89DF70449FDCEF121E3` |
| 20261230234000 | `20261230234000_phase4_candidate_and_history_guards.sql` | `549B649C9515C2A9A6669FAFAFA17150AC23AF8F15CF4D422961D43E18EB6645` |

The final claim RPC uses explicit table qualifiers because its `RETURNS TABLE` output fields overlap table column names. It is granted only to `service_role`; this correction is in new migration `232000` and was replayed from clean state. The remaining setup, route, schema, worker and security details are in [`phase4-setup-and-validation.md`](phase4-setup-and-validation.md).

### Actual validation evidence

| Command/check | Result | Evidence and limits |
| --- | --- | --- |
| `npm.cmd run test:phase4:integration` | **Passed** | Verified disposable Supabase project `proposal-platform-phase3-replay-20261230`, API `http://127.0.0.1:57141`. First replayed 11 Phase 1-3 migrations and ran the existing Phase 1/2/3 synthetic suites. Phase 2 E15-E22/E24 and private file lifecycle passed; Phase 3 generation, lease expiry, budgets and candidate suite passed. Aggregate populated Phase 3 row counts were unchanged after upgrade. The harness then reset only that exact disposable project, replayed all 16 Phase 1-4 versions with none pending, and passed Phase 4 synthetic approval/PDF assertions: readiness, independent reviewer and denied-role checks, stale work on freeze, immutable hash/direct-write denial, one-winner decision race and replay, revision lineage, reviewer reassignment, cross-tenant denial, PDF idempotency, controlled retry/outbox replay, private artifact/hash verification, authorized download audit, bucket restrictions and history. No owner stack or hosted project was reset or queried. |
| `npm.cmd run test:phase4:unit` | **Passed, 4/4** | `pdfjs-dist` parsed generated bytes; deterministic output, canonical pricing and truthful tax text, Unicode/long pagination, exclusion of internal data, and malformed frozen input checks passed. No desktop PDF viewer was launched. |
| `npm.cmd run test:phase3:unit` | **Passed, 14/14** | Generation/provider/schema/regression suite; synthetic mock only. |
| `npm.cmd run test:phase2:recovery` | **Passed, 9/9** | Recovery, takeover, revision conflict, membership-revocation and invitation-origin tests. |
| `npm.cmd run lint` | **Passed** | ESLint; generated `.next-phase4-validation` output is excluded. |
| `npm.cmd run typecheck` | **Passed** | `tsc --noEmit`. |
| `npm.cmd run build:phase4:local` | **Passed** | Next.js 16.5.2 optimized build and route generation, including review, submission, revision, PDF, and Inngest routes. Script verified `proposal-platform-phase1-local` at `127.0.0.1:55431`, used process-only mock/local settings and isolated `.next-phase4-validation`; `.env.local` was not changed. |
| `git diff --check` | **Passed** | No whitespace errors; only Git's expected LF-to-CRLF notices. |

After the successful run, the disposable stack was stopped only after rechecking project ID `proposal-platform-phase3-replay-20261230` and API `127.0.0.1:57141`. The cleanup path is now in the test wrapper and its PowerShell syntax was validated. The isolated production build directory was removed after the build; the requested synthetic sample was kept.

The integration run also saved a synthetic 36,460-byte PDF at `.tmp/phase4-approved-synthetic-308a40dfe76a4b4a8d9a15cf30044c37.pdf` (ignored). Unit tests parsed generated PDFs with the local `pdfjs-dist` parser; integration compared uploaded/downloaded bytes with the persisted PDF SHA-256, distinct from the frozen snapshot hash. The sample contains synthetic data only. A changed-file scan for common Anthropic/Supabase secrets, JWTs and private-key blocks found no matches; private environment files and ignored `.tmp` artifacts were excluded.

### Pending evidence and boundaries

- No Phase 4 authenticated browser run was made. The owner has deferred UI review until the approved standalone prototype is integrated. The local manual workflow is documented in the runbook.
- No hosted migration history/catalog queries, migrations, storage writes or hosted smoke requests were run. Hosted Phase 3 is also still pending; future hosted work must verify and review Phase 3 plus Phase 4 fingerprints and the exact pending set, in order, before separately approved application.
- No real Claude call, external email, Inngest Cloud event, production Inngest signature verification or deployment was performed. PDF parser validation ran locally; an external PDF viewer was not launched.
- The automated suite exercises a retryable renderer failure and explicit retry, but does not inject a process crash or database failure in the upload-to-settlement window, corrupt a stored artifact, or exercise live Next.js HTTP download and revocation behavior. These remain focused test/review items, alongside browser and hosted checks; passing local RPC integration is not evidence for those external runtime paths.
- Initial verification surfaced and corrected the ambiguous SQL reference in the claim RPC and two harness working-directory assertions. The final clean-replay and integration result above is from the corrected code, not those failing attempts.

For Phase 5, any future delivery intent must bind to this exact current approved artifact and frozen recipient/message snapshot, create a durable one-time send intent, and reconcile unknown outcomes. Export remains distinct from delivery. No Phase 5 implementation was started.

All Phase 4 changes remain unstaged and uncommitted for owner review. No hosted migration, stage, commit, push, deploy, real Claude request or email send was performed.

**Recommended commit message:** `feat(phase4): implement independent approval and immutable PDF export`

## Phase 5 — local delivery and operations (2026-12-31)

### Gate A — Phase 4 PDF worker and HTTP gaps closed first

**Status: Worker and HTTP assertions passed on the dedicated Phase 5 runtime; the original reset-isolation claim below is corrected.** The separate project `proposal-platform-phase5-replay-20261231` was verified by Supabase CLI at API `http://127.0.0.1:57341`, database port `57342`, and its Docker project label before test writes. The production-like Next.js server used `http://127.0.0.1:3002`, process-only local credentials, mock AI and no live email. `.env.local` was not edited or inspected.

The corrected PDF worker path is exercised through `runClaimedProposalPdfExport`, the same server-only implementation called by the Inngest worker. A controlled injected interruption occurred after a real private Storage upload and byte verification but before ready settlement. The test observed a running operation, reserved artifact and actual object bytes with the expected byte size and SHA-256. After expiring the old database claim in the disposable database, a fresh fenced claim verified and reused that same deterministic object. It created one ready artifact and one ready audit entry; the stale claim could not change the result. A separate synthetic operation installed a temporary local PostgreSQL trigger at the upload/settlement boundary. The ready transaction rolled back, the worker recorded a retryable `unknown`, and explicit retry reused the existing digest-verified bytes to settle exactly one ready artifact. The temporary trigger was dropped in `finally`.

The real Next.js download route returned a parseable PDF whose actual HTTP bytes matched the saved artifact digest, with `application/pdf`, sanitized attachment disposition, `private, no-store`, and `nosniff` headers. Anonymous/invalid sessions, wrong proposal, cross-tenant workspace, deactivated membership, stale version, missing object and corrupt object were denied without PDF bytes or private artifact metadata. Missing/corrupt/denied requests produced no successful-download audit event. The downloaded PDF parser confirmed all frozen narrative sections and canonical TBD pricing and excluded internal gap/warning text. Existing approval, revision and submitted-version history remained intact.

Command: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/test-phase5-gate-a.ps1 -ResetDatabase`. The worker and HTTP assertions passed against the process-configured disposable API. **The reset-isolation statement in the original Gate A note was incorrect:** the script had verified the disposable project, then popped back to the caller's working directory before invoking `supabase db reset`. When launched from the repository root, that reset selected the root project config. This is a credible cause of the local database incident described in the correction below. Do not treat this Gate A invocation as proof that the owner database was untouched or as clean-replay evidence. Private artifact table reads in tests use read-only local SQL because those internal tables intentionally deny direct REST reads, including service-role REST access; no production grants were widened.

Gate A does not establish hosted, deployed, live provider, or owner browser acceptance. The reference UI remains untouched. Phase 5 implementation continues below this gate.

### Phase 5 closeout and current evidence (2026-12-31)

**Status: local Phase 5 implementation and the previously recorded mock integration run are ready for owner review, with the database incident and outstanding gates below.** No hosted migration, deployment, live Claude request, real email or Inngest Cloud event occurred. The approved UI reference was not changed or integrated.

#### Implemented

- Added six additive migrations from `20261231230000` through `20261231235000`. They add the `released` lifecycle state, frozen delivery preferences, tenant-scoped delivery intents/outbox/events, service-only claim/settlement/recovery RPCs and a sanitized operations summary. The Phase 1–4 migration files were fingerprint-checked unchanged during the disposable upgrade/replay.
- External delivery recording binds an authorized report to the exact current approved version, artifact, digest and bounded reason/date/note. It records what the user says they shared; it is not independent proof of recipient receipt. Email intents require current membership/role and the exact frozen approval, use idempotency and an ID-only Inngest event, and run through the existing durable worker/outbox.
- The only email adapter is local synthetic mock. Its acceptance is explicitly distinct from delivery or reading. Uncertain outcomes do not auto-retry; an authorized resolution is required. Revision, reassignment/archive and additional release effects remain blocked while an external outcome is unresolved.
- Private approved PDF bytes are checked against stored size and SHA-256 before the mock transport. The operations view omits recipient/body, object paths, raw audit metadata and credentials. Database authorization remains in guarded RPCs and current-membership checks.
- Updated the runbook and added an evidence matrix at [`phase5-evidence-matrix.md`](phase5-evidence-matrix.md). The full local setup and manual review checklist remain in [`phase5-setup-and-validation.md`](phase5-setup-and-validation.md); hosted/live gates remain in [`phase5-hosted-and-release-validation.md`](phase5-hosted-and-release-validation.md).

#### Phase 5 migration fingerprints

| Version | File | SHA-256 |
| --- | --- | --- |
| 20261231230000 | `20261231230000_phase5_release_status.sql` | `123d7ef13d2da721ed5ddf6afcafab839f69023dd97893b08b9d98cc590ee830` |
| 20261231231000 | `20261231231000_phase5_delivery_schema.sql` | `d9a3694a6a7dabe0286278721baefd72d6fc24dd27a1a4424080e5ee49f08454` |
| 20261231232000 | `20261231232000_phase5_release_guards_and_email_snapshot.sql` | `af4466e79e1fea728c69e4c5d2cde910f2442334fc91c78f8f74e753d5e91cc0` |
| 20261231233000 | `20261231233000_phase5_release_and_email_intents.sql` | `83d9df0bc9ba01c1469edb6e07f69cbcc4ec98d86d78fac3e64ed92e9d7d2b87` |
| 20261231234000 | `20261231234000_phase5_delivery_worker_and_recovery.sql` | `56590459458b9664c8aa822cabffc400d7b5a198f043fa1ba624a7a92dedabbc` |
| 20261231235000 | `20261231235000_phase5_operations_overview.sql` | `6148769aef8f8250ea872cd95e53be667bdb2c4b95661f4e84472ff4034b0dda` |

#### Actual validation results

| Check | Result | Scope and limits |
| --- | --- | --- |
| Populated Phase 4 → Phase 5 upgrade and exact preservation | **Passed in the recorded disposable run** | Phase 5 added to the dedicated local project. The snapshot check preserved 23 Phase 1–4 table counts, two frozen snapshot hashes and one ready PDF artifact. |
| Clean Phase 1–5 migration replay | **Passed in the recorded disposable run** | Exactly 22 ordered migrations applied; no pending versions. The disposable target was `proposal-platform-phase5-replay-20261231`, API `127.0.0.1:57341`, DB `127.0.0.1:57342`. This is the main integration harness result, not the Gate A reset invocation. |
| `npm.cmd run test:phase5:integration` | **Passed in the recorded run** | Auth/tenancy, Phase 2 lease/storage, Phase 3 mock generation/budgets/candidate replay, Phase 4 approval/PDF/download and Phase 5 email mock/external record/idempotency/unknown-resolution flows. The aggregate command was not rerun after the later Gate A reset-script safety-only edit. |
| `npm.cmd run test:phase5:unit` | **Passed, 6/6** | Delivery states, preview/confirmation and synthetic provider behavior. |
| `npm.cmd run test:phase4:unit` | **Passed, 6/6 in focused rerun** | Includes frozen email-snapshot exclusion, exact two-page pagination, footer placement, graphics-state balance and embedded-font/Unicode-map regression. |
| `npm.cmd run test:phase3:unit` | **Passed, 14/14** | Mock generation/schema/failure regression suite. |
| `npm.cmd run test:phase2:recovery` | **Passed, 9/9** | Existing recovery and authorization unit regression suite. |
| Supabase migration-history parser regression | **Passed** | Exact Markdown/backtick/blank-cell fixture from the prior hosted dry-run issue. |
| `npm.cmd run lint` / `npm.cmd run typecheck` | **Passed** | Recorded final Phase 5 source validation. |
| `npm.cmd run build:phase5:local` | **Passed** | Next.js 16.5.2 optimized production build and route generation using the isolated local process configuration. |
| `git diff --check` | **Passed after final documentation/script corrections** | Only Git's expected LF-to-CRLF notices were printed. |
| Reset-wrapper parser and static guard check | **Passed after the corrections** | PowerShell parser accepted all three Phase 5 reset scripts; static inspection found every reset enclosed by replay-root `Push-Location`/`Pop-Location` and preceded by fresh API/database URL and Docker project-label verification. No reset was run. |
| `npm.cmd run test:phase5:reset-safety` | **Passed** | Six mocked cases; the mock reset callback ran only for the matching disposable target, and no database command was executed. |
| PDF visual rendering | **Passed for the fresh synthetic sample** | Chrome rendered both pages with legible text and bottom-positioned hash/page-number footers. Poppler tools were unavailable and were not rerun. |
| Real Claude, live email, production Inngest signature, hosted validation, owner browser suite | **Not run** | No credentials were read or requested, and no external side effects were attempted. |

#### Earlier immutable PDF and corrected sample

The earlier immutable approved PDF from the recorded HTTP test remains at `.tmp/phase5-approved-synthetic-53c88143814e43cd86042fd9709dbf50.pdf` (36,506 bytes; SHA-256 `351221787ecfe5cdca56199b4b5f074c0d1a9a1abdfd3619988df10ecf6383e7`) and was not modified. The corrected fresh synthetic sample is `.tmp/phase5-approved-synthetic-footer-fixed-7c55fe179ede46478b7989587cf9ad46.pdf` (29,850 bytes; SHA-256 `909988d33e092fda4457467e760c9e9e8db6a701602cc1b0ee0a726716759f26`): exactly two pages, both footer labels at PDF.js y=31.663, balanced operator stacks, extractable sections and USD 250.00 commercial text, embedded TrueType font and Unicode map. Chrome visually rendered both pages legibly. See the Phase 5 PDF follow-up below for the defect and fix.

#### Local database reset investigation (read-only)

The root Supabase config identifies `proposal-platform-phase1-local`, with API port `55431` and PostgreSQL port `55432`. A read-only Docker inventory identified its database container as `supabase_db_proposal-platform-phase1-local`; the separate Phase 5 container is `supabase_db_proposal-platform-phase5-replay-20261231` on port `57342`. Read-only SQL against the named owner-local container returned:

- `supabase_migrations.schema_migrations` is missing.
- There are no tables in the `public` schema.
- `auth.users` and `auth.identities` each contain zero rows.
- `storage.buckets` and `storage.objects` each contain zero rows.

The disposable Phase 5 container still has `supabase_migrations.schema_migrations` and the Phase 1–5 application tables. Earlier progress records show that the owner-local stack had previously been used successfully for Phase 1/2 synthetic tests. The present empty catalog is consistent with a reset and indicates that the old local synthetic application/auth/storage state is no longer present. Without a captured before-state or database backup, this read-only evidence cannot prove precisely what rows existed immediately before the incident or conclusively attribute the current state to one command. No restoration, reset, migration, or other database write was attempted in this investigation.

The script defect is now identified: `scripts/test-phase5-gate-a.ps1` checked the dedicated target while inside `.tmp/phase5-local-replay-20261231`, then executed its optional `supabase db reset` after `Pop-Location`. When invoked from the repository root, the CLI selected the repository's `proposal-platform-phase1-local` config. The reset call is now inside `Push-Location $replayRoot`, with fresh CLI API/database URL checks and a fresh Docker project-label check immediately before it. `test-phase5-disposable.ps1` and `test-phase5-upgrade.ps1` also place reset calls inside that exact replay directory; fresh API/database URL and Docker project-label checks now precede each reset. All three reset scripts passed PowerShell syntax parsing and a static guard check showing every reset call is enclosed by the replay-root `Push-Location`/`Pop-Location`. No database reset was run to test the guard; the complete integration suite was not restarted per owner instruction.

#### Remaining defects and release boundaries

- The owner-local Supabase database is currently empty by the read-only evidence above. Restoring or rebuilding it needs owner direction; this handoff made no changes to it.
- The earlier synthetic PDF was visually confirmed by the owner but exposed a pagination/footer defect. A renderer fix and fresh synthetic PDF validation are recorded in the PDF follow-up below; the earlier immutable artifact was left unchanged.
- The approved frontend reference was not integrated and no browser review was run. This work did not implement the approved UI.
- No live email adapter, verified sender, recipient allowlist, webhook or provider status exists. Mock acceptance must never be shown as a real message sent. A separate owner-approved provider integration is required.
- No hosted migration, hosted database query, deployed smoke check or production Inngest signature validation was performed. Phase 3's real-Claude acceptance evidence also remains pending separate approval.
- The full integration suite passed before the final Gate A wrapper safety correction; that wrapper was syntax-checked and reviewed statically, not exercised with a reset. No Phase 5 database changes followed the recorded integration run.

**Recommended commit message:** `feat(phase5): add secure release delivery and operations recovery`

All Phase 5 changes remain unstaged and uncommitted for owner review. No push, deploy, hosted migration, frontend implementation or Phase 6 work was performed.

## Phase 5 PDF pagination and reset-guard follow-up (2026-12-31)

The prior immutable synthetic PDF had six physical pages: two content pages followed by four footer-only pages. PDF.js operator inspection also found unmatched restore operators on the detached page-number pages, consistent with Poppler's reported “Restoring state when no valid states to pop”. The cause was fixed-position footer text still using PDFKit's line wrapper while positioned below the content pagination boundary; its automatic page break moved hash/page-number text to new pages and left the graphics-state restore on a different page.

The renderer now emits both footer labels as fixed-position non-wrapping text without `width`, draws in the reserved bottom area by temporarily adjusting only the active page's bottom margin, and does not bracket footer output with manual `save`/`restore`. The approved snapshot validation, section content, canonical commercial formatting, artifact bytes/hash checks, deterministic object path and existing persisted artifacts were not changed. The old six-page artifact remains untouched.

Fresh synthetic sample: `.tmp/phase5-approved-synthetic-footer-fixed-7c55fe179ede46478b7989587cf9ad46.pdf` (29,850 bytes; SHA-256 `909988d33e092fda4457467e760c9e9e8db6a701602cc1b0ee0a726716759f26`). It was rendered from the deterministic unit fixture; the displayed 64-character `b` snapshot marker is synthetic test data, distinct from the measured PDF file SHA-256 above. Direct PDF.js inspection found exactly two physical pages. Each has one snapshot hash footer and the correct `1 / 2` or `2 / 2` marker at the same bottom-band baseline (PDF.js text y=31.663), with balanced graphics operators (minimum depth 0 and final depth 0). Text extraction includes all proposal sections and the canonical USD 250.00 total. The PDF embeds its TrueType font program and `/ToUnicode` map. Chrome's PDF viewer visibly rendered both pages with legible embedded-font text and the hash/page-number footer at the bottom of each page. Poppler binaries are unavailable in this environment, so its warning was not directly re-run; the prior operator imbalance is absent in both pages and Chrome renders without that artifact.

Focused checks:

- `npm.cmd run test:phase4:unit` — **Passed, 6/6**, including the new exact-two-page/footer-location/graphics-balance/font-map regression.
- `npm.cmd run test:phase5:reset-safety` — **Passed**. Mocked checks covered the matching disposable project, owner-local API/database mismatch, owner-local Docker label, CLI status failure, project config mismatch and non-loopback target. The mock reset callback ran only for the matching disposable case; no database command was executed.
- PowerShell parser validation — **Passed** for the reset guard module, all three reset wrappers and the mocked reset-safety test.
- The full Phase 1–5 integration suite was not rerun. No database, hosted service or real provider was contacted.

The generated artifact is synthetic and intended for owner review. No existing immutable PDF artifact was replaced.

## Authentication, onboarding and shared UI corrective pass (2027-01-01)

### Implemented in the working tree

- Added the aubergine authentication backdrop, branded Proposal Platform header/tagline, reusable line status icons and lavender form styling. Sign-in, registration, verification, recovery and reset use the shared frame.
- Added live Weak/Fair/Strong password feedback with common/repeated-pattern checks, confirmation fields and server-side confirmation matching for registration and password reset. Password inputs use standard autocomplete and remain concealed by default.
- Kept internal auth redirects relative and constrained the callback destination to known routes or a shaped invitation token. Sign-out uses the configured canonical application origin and preserves an invitation return path for wrong-account handling.
- Added a narrowly scoped `preview_invitation` RPC migration and token-validated preview endpoint. Invitation membership assignment still occurs through the existing `accept_invitation` RPC. New invited users can register with the validated intended email and resume the invitation after verification; existing users can sign in, accept, or safely switch accounts.
- Replaced the Team & Access legacy page with the shared workspace shell and filtered member/invitation tables, role labels, protected-owner treatment, dialogs, revoke confirmation and owner-only transfer UI. Existing backend RPC authorization remains authoritative.
- Replaced fictional sidebar branding, duplicate workspace text and Unicode navigation marks; added a lavender account menu with Escape, outside-click and focus handling.
- Dashboard cards now distinguish loading, loaded-empty and failure states, bound requests to 15 seconds and offer retry. The dashboard page continues to pass the organization UUID resolved from the route slug.
- Added branded confirmation and recovery email HTML and a prepared invitation template. Local sender display is configured as “Proposal Platform” in the local SMTP configuration.

### Checks actually run

| Check | Result | Scope / limitation |
| --- | --- | --- |
| `npm.cmd run lint` | **Passed** | Full repository ESLint run. |
| `npm.cmd run typecheck` | **Passed** | `tsc --noEmit`; the new RPC signature is represented in generated database types. |
| `npm.cmd run test:auth-ui` | **Passed, 3/3** | Strength heuristics and server-side password confirmation. No provider or database calls. |
| `git diff --check` | **Passed** | Only expected Git LF/CRLF notices. |
| `npm.cmd run build:phase5:local` | **Blocked before compilation** | The guarded script could not verify local Supabase status at `127.0.0.1:57341`. No build, migration or database write occurred. |
| Fresh registration, verification/recovery inbox, password replacement, invitation acceptance, role actions and dashboard owner session | **Not run** | The verified local stack/session was unavailable. No synthetic account was created and no email was sent. |
| Browser/responsive review | **Not run** | Owner manual visual review remains required. |

### Outstanding items

- The additive invitation-preview migration `20270101090000_invitation_preview.sql` is not applied. Invitation preview, invited registration and the matching-email workflow require that migration on the intended local Phase 5 database before runtime verification. No hosted migration was applied.
- The local sender/template edits have not been loaded by a restarted local stack or inspected in the capture inbox. Authentication email templates are prepared; workspace invitation email delivery remains unsupported by the existing app path and is shown as link-only. The invitation HTML template is not wired to a sender.
- The exact cause of the reported dashboard `403` is not confirmed. Static inspection shows the page resolves workspace slug to organization UUID, the dashboard API calls the P1 `get_dashboard_stats` RPC, and that RPC requires a verified user and active membership. Confirming the failed runtime predicate needs the verified local DB and the affected owner session. Authorization was not weakened.
- No visual browser pass or real auth/email workflow is claimed. Production sender identity and SMTP remain owner-managed; no hosted settings were changed.

Suggested commit message: `fix(ui): refine authentication, invitations and workspace access`

## Approved frontend implementation (2026-12-31)

Implemented the React workspace shell and integrated existing authorized UI flows against the approved Northstar reference. Added role-aware navigation, workspace switching, account menu, responsive sidebar/topbar, role-aware dashboard metrics/attention items using `/dashboard`, client search, draft archive control using the existing proposal API, and organization settings/audit screens using the current settings/audit endpoints. Existing auth, intake/editor, edit lease/recovery, generation candidates, review, PDF, delivery, team and operations components remain in place and were styled through shared tokens. No backend, migration, permission, session or API contract changes were made.

| Check | Result | Scope / limits |
| --- | --- | --- |
| `npm.cmd run lint` | **Passed** | Frontend and repository lint after UI changes. |
| `npm.cmd run typecheck` | **Passed** | TypeScript validation after UI changes. |
| `npm.cmd run test:phase3:unit` | **Passed, 14/14** | Mock generation, schema, budget and candidate regressions. |
| `npm.cmd run test:phase4:unit` | **Passed, 6/6** | Frozen snapshot/PDF regressions. |
| `npm.cmd run test:phase5:unit` | **Passed, 6/6** | Delivery state and synthetic provider regressions. |
| `npm.cmd run build:phase5:local` | **Blocked before compilation** | The guard could not verify the expected local Supabase status at `127.0.0.1:57341`; no database was started, stopped, reset or migrated. |
| Four-role browser review and screenshots | **Blocked** | Browser access host returned unavailable; local services were not listening on the configured Phase 5 ports. No browser workflow or screenshot is claimed. |

The visual reference informed shared colors, typography, spacing, navigation and responsive cards. Visual comparison and role screenshot evidence remain pending a reachable browser and running verified local environment. The current API supports active-client listing/search and archive actions, but does not expose an archived-client listing endpoint; archived clients therefore are not shown in a separate UI view. Full proposal generation, candidate review, supporting files, version-specific review, approved PDF, delivery and recovery remain tied to the existing backend handlers. Mock generation/email remain clearly identified as mock; no external Claude/email calls were made.

### Final authentication, Team & Access and shared UI corrective pass (2027-01-01)

- Implemented neutral empty password strength, required-field button gating, larger shared typography and controls, inline required labels, the approved verification success card, role-filtered sidebar headings, viewport-anchored account menu, branded access-unavailable/error pages, invitation confirmation/copy feedback, member change confirmation, responsive tables and retained invitation history UI.
- Added server-side invitation email submission through local Mailpit or configured Resend, with branded content, hashed single-use tokens, truthful provider-submission outcome, status persistence/audit, and authorized token reissue. The additive migration `20270101120000_invitation_email_history.sql` is **not applied** because the expected local database/container and API port were not reachable; history falls back to pending link-only records until applied.
- The additive invitation migration also closes a confirmed RPC permission gap: it rejects missing active roles and prevents Administrators from inviting or reissuing an Administrator role, even if the request bypasses the UI.
- Dashboard RPC failures now preserve authorization denials and classify other database failures as retryable service errors with server-only database diagnostics. The reported Owner-only failure cause and fix are **not verified**: local DB reproduction was blocked, so no SQL change is claimed.

Checks for this pass: `npm.cmd run test:auth-ui` Passed (3/3); `npm.cmd run test:ui-corrections` Passed (3/3, synthetic/local-provider guard tests only); `npm.cmd run typecheck` Passed; `npm.cmd run lint` Passed; `git diff --check` Passed. Owner/rep database RPC comparison, actual Mailpit message inspection, migration application and guarded production build are Blocked by unavailable local services. No live email, Claude request, database reset, migration, or deployment was performed.

**Next verification:** restore availability of the configured local Phase 5 Supabase project and app/Inngest processes, then inspect the four roles and representative screens in a browser and record screenshots. Do not migrate or reset either database as part of this UI check.

## Dashboard awaiting-review correction (2027-01-01)

`public.get_dashboard_stats(uuid)` failed for Owner and Manager because both branches counted `public.proposals.reviewer_id`, which does not exist. Assigned review lives on `public.proposal_review_assignments`. Additive migration `20270101110000_dashboard_awaiting_review.sql` replaces the function only. `awaiting_my_review` now counts current in-review assignments for the signed-in owner or manager, matching the authorized review queue and excluding creators, current owners and contributors. Verified identity, active membership, tenant isolation and the existing response keys are unchanged. Previously applied migrations were not edited. The owner-local database on port `55432` was not migrated. The dashboard error notification no longer repeats Retry wording beside the Retry button.

| Check | Result | Scope |
| --- | --- | --- |
| Local apply of `20270101110000` to Phase 5 DB `127.0.0.1:57342` | Passed | Identity-checked container `proposal-platform-phase5-replay-20261231`. No reset. Hosted migrations not applied. |
| Focused Owner/Manager/Admin/Sales RPC stats | Passed | Synthetic workspace with drafts plus one assigned in-review item. Manager `awaiting_my_review=1`; unassigned manager `0`; owner `0` until independently assigned; contributor and self-review assignments excluded. Cross-tenant and anonymous calls denied. |
| Owner overview in the browser | Passed | `http://127.0.0.1:3002/.../overview` loaded owner statistics, including Awaiting my review, with no dashboard error. |
| `npm.cmd run test:ui-corrections` | Passed, 3/3 | Dashboard 503 message no longer includes Retry wording. |
| `npm.cmd run typecheck` | Passed | `tsc --noEmit`. |
| Complete integration suite | Not run | Focused defect correction only. |

## Invitation email delivery correction (2027-01-01)

Creating a Sales Manager invitation succeeded, but Team API then called `get_invitation_email_context`, which did not exist because additive migration `20270101120000_invitation_email_history.sql` had not been applied. That produced “The invitation exists, but the email could not be prepared.” The invitation row itself remained. Mailpit HTTP `127.0.0.1:57344` and SMTP `57345` were reachable. The migration was applied only to the verified Phase 5 database. Invitation sending now captures mail in local Mailpit while proposal delivery remains on the mock provider. Recorded `email_status` follows the send outcome, and the invitation link remains available when sending fails.

| Check | Result | Scope |
| --- | --- | --- |
| Local apply of `20270101120000` to Phase 5 DB `127.0.0.1:57342` | Passed | No reset. Owner-local database was not migrated. Hosted migrations not applied. |
| Fresh synthetic Sales Manager invitation through Team API | Passed | `emailStatus=accepted`; database `email_status=accepted`; invitation remained pending. |
| Mailpit capture | Passed | Branded HTML contained Proposal Platform, Accept invitation and Sales Manager. No external send. |
| `npm.cmd run test:ui-corrections` | Passed, 3/3 | Disabled sending and non-local Mailpit rejection. |
| Full integration suite | Not run | Focused invitation-email correction only. |

## Focused password and dashboard UI corrections (2027-01-01)

Register and reset-password already stored password and confirmation in separate React state. Typing a password did not copy into confirmation. The confirmation inputs had no unique `id`. Both new-password fields keep `autoComplete="new-password"` so password managers can still offer and fill a generated password. Confirmation now has distinct IDs `register-password-confirm` and `new-password-confirm`. Dashboard cards now show four role-specific metrics from the existing `get_dashboard_stats` keys, with clearer labels and distinct icons. RPC calculations, review assignment, tenant isolation and role permissions were not changed. No migration was added.

| Check | Result | Scope |
| --- | --- | --- |
| Register and reset-password typing | Passed | Password filled; confirmation stayed empty. Editing one field left the other unchanged. |
| Owner overview in the browser | Passed | Four cards: Awaiting my review, Team active drafts, Team changes requested, Open invitations. Desktop four-column and 390px two-column layouts remained readable at 14px labels. |
| Other role card sets | Passed in unit tests | Sales, manager, admin and owner each map to four existing statistic keys. Other role sessions were not opened in the browser. |
| `npm.cmd run test:ui-corrections` | Passed, 5/5 | Includes role card mapping and independent password-field markup. |
| `npm.cmd run test:auth-ui` | Passed, 3/3 | Password strength and confirmation schema. |
| `npm.cmd run typecheck` | Passed | `tsc --noEmit`. |
| Full integration suite | Not run | Focused UI correction only. |

## Clients and proposals UI reconciliation (2027-01-01)

The Clients and Proposals screens now follow the approved interactive prototype layout while keeping the existing authorized backend. Clients use a searchable Active/Archived table with Add/Edit modals, archive confirmation and New proposal. Proposals use a table with owner/reviewer, reference, version, status and role-specific views. New drafts open from a Manual entry or Import client requirements dialog. Drafts use a five-step intake wizard, CSV preview/mapping with no AI, and a tabbed workspace with a three-column editor. Review, delivery and history sit in their own tabs. Purple brand, 15–16px body type and the authentication background were retained. Prototype phone numbers, notes, verification badges, include-in-AI toggles, extracted-text preview, version compare and manager draft reassignment were not invented.

| Check | Result | Scope |
| --- | --- | --- |
| `npm.cmd run test:intake-csv` | Passed, 6/6 | Google Forms CSV mapping, quoted/multiline values, unknown headers, invalid dates/currency, TBD unverified amounts, shared validation, zero AI provider use. Mock only. |
| `npm.cmd run typecheck` | Passed | `tsc --noEmit`. |
| `npm.cmd run lint` | Passed | ESLint after dialog and candidate-review fixes. |
| Sales Rep browser smoke | Passed | Local `http://127.0.0.1:3002` synthetic workspace: clients table, Add client modal, proposals table, New proposal import mapping, intake wizard, editor tabs. |
| Sales Manager browser smoke | Passed | Team/My/Assigned reviews views, team draft listed as View draft, assigned reviews empty, manager cannot edit or submit another owner's draft. |
| Full integration suite | Not run | Focused UI reconciliation only. |
| Live Claude / delivery | Not run | AI and proposal delivery remained in mock mode. No credentials were read. |

## Clients and proposal workspace stabilization (2027-01-01)

Focused correction of the redesigned Clients and proposal workspace. CSV autofill, Google Forms and other external import work stayed paused. The Add/Edit client typing failure came from `AppDialog` re-running its focus trap whenever the parent passed a new `onClose` function, which moved focus to Close on each keystroke. The dialog now keeps the close handler in a ref and focuses the first enabled field. Archived clients can be restored in place through `restore_client`, with the same tenant and role checks as archive. Generation history no longer treats a transient 401/404 as lost proposal access unless the proposal itself is also denied. Submission readiness distinguishes a failed load from an empty reviewer list. Concurrent auth refresh is retried once. Draft editing now shows read-only, start editing, unsaved, saved and stop-editing states. Save & continue persists before changing intake steps. Timeline, investment and terms use Not provided / To be confirmed / Confirmed. Optional pricing notes are not treated as blockers.

| Check | Result | Scope |
| --- | --- | --- |
| Add/Edit client typing | Passed | Local Phase 5 mock app. Continuous typing, spaces and preserved values after an invalid email. Focus stayed in the field. |
| Archive and restore | Passed | Synthetic Northwind client archived and restored as the same record. `CLIENT_ARCHIVED` and `CLIENT_RESTORED` were written. |
| Meridian Foods restore | Blocked | The logistics demo client remains archived. Authorized logistics credentials were not available in this local workspace, and the owner password was not reset. |
| Owner draft open, edit, save, refresh | Passed | Sales owner opened the smoke draft, started editing, saved intake through Save & continue, refreshed, and the saved needs summary and four-week timeline remained. |
| Eligible reviewers | Passed | Review listed the active Sales Manager and Organization Owner. |
| Unauthorized actions | Passed | Manager could view the sales draft but could not acquire an edit lease. Cross-tenant proposal and restore requests returned 404. |
| `npm.cmd run test:ui-corrections` | Passed, 7/7 | Dialog restore markup, inline required marks, status helpers. |
| `npm.cmd run test:phase3:unit` | Passed, 14/14 | Mock generation and commercial presentation. Mock only. |
| `npm.cmd run typecheck` | Passed | `tsc --noEmit`. |
| `npm.cmd run lint` | Passed | After moving the dialog close-handler ref update into an effect. |
| Full integration suite | Not run | Focused stabilization only. |
| Live Claude | Not run | Phase 5 local launcher kept `AI_PROVIDER=mock`. |

## More actions dropdown and shorter copy (2027-01-01)

The proposal workspace More actions control is a simple dropdown instead of a modal. Reassign owner still opens its existing dialog, and Archive proposal still asks for confirmation. Repeated explanatory copy was shortened or removed across the workspace, intake, editor, review, delivery, directory and operations screens. Errors, blockers and required confirmations remain.

| Check | Result | Scope |
| --- | --- | --- |
| More actions dropdown | Passed | Local Phase 5 mock app. Desktop and 390px: opens as a menu, Escape and outside click close it, Archive proposal remains available. |
| Shorter workspace copy | Passed | Intake, editor, review, delivery, history, overview, proposals, clients, new proposal, approvals and operations no longer show the previous helper paragraphs. |
| `npm.cmd run test:ui-corrections` | Passed, 7/7 | Existing UI correction checks. |
| `npm.cmd run test:phase3:unit` | Passed, 14/14 | Mock generation and stale-candidate presentation. Mock only. |
| `npm.cmd run typecheck` | Passed | `tsc --noEmit`. |
| `npm.cmd run lint` | Passed | After dropdown and copy edits. |
| Full integration suite | Not run | Focused UI correction only. |
| Live Claude | Not run | Phase 5 local launcher kept `AI_PROVIDER=mock`. |

## Intake supporting-material mark and timeline/pricing fields (2027-01-01)

Supporting material was marked complete whenever every uploaded file was ready, including when no files existed. The step now completes only after at least one ready file is present. Timeline and pricing now show Proposed Timeline, Estimated Pricing, and Currency only.

| Check | Result | Scope |
| --- | --- | --- |
| Empty supporting material | Passed | Local Phase 5 mock app. Step 4 had no checkmark with no files. |
| Timeline and pricing fields | Passed | Proposed Timeline, Estimated Pricing, and Currency saved and remained after reload. |
| `npm.cmd run test:ui-corrections` | Passed, 7/7 | Existing UI correction checks. |
| `npm.cmd run test:phase3:unit` | Passed, 14/14 | Mock generation. Mock only. |
| `npm.cmd run test:phase4:unit` | Passed, 6/6 | Canonical PDF investment rendering. |
| `npm.cmd run typecheck` | Passed | `tsc --noEmit`. |
| `npm.cmd run lint` | Passed | After intake field changes. |
| Full integration suite | Not run | Focused intake correction only. |
| Live Claude | Not run | Phase 5 local launcher kept `AI_PROVIDER=mock`. |

## Intake step validation and generate experience (2027-01-01)

Intake now validates each step before continue, shows required-field asterisks and field-level errors, preserves entered values, blocks skipping incomplete steps, and shows green ticks only after a step is validated and saved. Timeline and pricing are required on step 3. Supporting documents remain optional, with Continue without documents. The final step is Generate proposal, with truthful operation-state progress, duplicate-request protection, refresh recovery, and an explicit View proposal in editor action. Candidates are not auto-accepted.

| Check | Result | Scope |
| --- | --- | --- |
| Required-field errors and blocked skip | Passed | Local Phase 5 mock app. Empty step 1–3 fields showed inline errors. Later step tabs stayed disabled until earlier steps were saved. |
| Optional contact fields | Passed | Client name, email and call date were not required. |
| Persistence and revalidation | Passed | Saved intake remained after back navigation and reload. Clearing a required earlier field removed later ticks and blocked forward navigation. |
| Continue without documents | Passed | Step 4 stayed optional. Generate proposal stayed locked until Continue without documents. |
| Generation loading and success | Passed | Mock generation showed Preparing your client requirements, then Your proposal is ready for review! Duplicate Generate was disabled while running. |
| Refresh recovery | Passed | Reloading the successful proposal restored the ready-for-review step and pending candidate. |
| Editor transition | Passed | View proposal in editor opened the pending candidate. Saved sections stayed empty. Accept candidate and Discard candidate remained explicit. |
| Generation request failure | Passed | A failed generate request showed Generation could not be completed and kept saved intake. Provider reject fixture was not enabled on the running server. |
| `node --conditions=react-server --import tsx --test tests/unit/intake-steps.test.ts tests/unit/ui-corrections.test.ts tests/unit/phase3-generation.test.ts` | Passed, 26/26 | Intake steps, UI corrections, mock generation. Mock only. |
| `npm.cmd run typecheck` | Passed | `tsc --noEmit`. |
| `npm.cmd run lint` | Passed | After intake and generation UI changes. |
| Full integration suite | Not run | Focused intake/generation UX only. |
| Live Claude | Not run | Phase 5 local launcher kept `AI_PROVIDER=mock`. |

## Localhost browser URL and targeted performance (2027-01-01)

The Phase 5 local development app now uses `http://localhost:3002` as the browser origin. `APP_URL`, invitation links, auth callbacks and the Auth site URL follow that origin. The Next.js process listens on dual-stack loopback so `localhost` and the existing Inngest SDK URL `http://127.0.0.1:3002/api/inngest` both reach the app. Supabase API `127.0.0.1:57341`, database `57342`, Inngest `8289` and Mailpit `57344` were left unchanged. The dedicated Phase 5 stack was stopped and started without a reset so Auth could load the new site URL; existing users, organizations and proposals remained.

Targeted performance changes: workspace pages reuse one request-scoped auth/org/membership lookup; overview statistics and recent proposals load on the server; generation polling no longer recreates its interval on every status update; approved-delivery status polls only while a PDF export is queued or running; `/api/inngest` skips the session-refresh proxy; PDF/DOCX libraries stay external to the server bundle. First Turbopack compiles remain slow on this machine, and one Turbopack internal panic required an app restart. Authenticated workspace navigation was not rechecked in this pass because no local session credentials were used.

| Check | Result | Scope |
| --- | --- | --- |
| `http://localhost:3002/login`, `/register`, `/forgot-password`, `/accept-invitation` | Passed | Browser and HTTP 200 on the standardized origin. |
| Localhost origin login POST | Passed | Invalid credentials returned 401 after origin acceptance. `http://127.0.0.1:3002` Origin returned 403. |
| Inngest SDK on `127.0.0.1:3002/api/inngest` | Passed | Existing worker continued to receive 200/206 responses. |
| Phase 5 Auth site URL | Passed | `GOTRUE_SITE_URL=http://localhost:3002`; callback allow-list includes localhost and 127.0.0.1. |
| Phase 5 data after stop/start | Passed | 45 users, 20 organizations, 41 proposals remained. No reset. |
| `npm.cmd run typecheck` | Passed | `tsc --noEmit`. |
| `npm.cmd run lint` | Passed | After dashboard retry-state lint fix. |
| `npm.cmd run test:phase2:recovery` | Passed, 9/9 | Invitation origin helper and recovery decisions. |
| `npm.cmd run test:ui-corrections` | Passed, 7/7 | Existing UI correction checks. |
| Authenticated workspace browser flow | Not run | No local account password was used. |
| Full integration suite | Not run | User requested this pass skip the full suite. |
| Live Claude | Not run | Phase 5 local launcher kept `AI_PROVIDER=mock`. |

## Supporting material correction (2027-01-01)

Targeted fix of the intake Supporting material step. Authentication, dashboards, approval, commercial validation and unrelated pages were left unchanged. No database reset. Additive migration `20270101140000_supporting_file_inclusion.sql` was applied to the verified Phase 5 local database `proposal-platform-phase5-replay-20261231`.

**Causes found**

- Valid PDFs failed in the Next.js app because Turbopack rewrote `require.resolve("pdfjs-dist/package.json")` into a non-filesystem path, so PDF.js could not load `pdf.worker.mjs`. The upload handler then stored a generic extraction failure.
- Image-only PDFs produced empty text. After the worker fix they needed an explicit no-readable-text rejection.
- Whitespace-only TXT was marked Ready because extracted text was not trimmed, and PostgreSQL `btrim()` does not treat tabs/newlines as empty.
- The file input accepted one file, was not reset after each attempt, and failed rows counted toward the 5-file cap.
- Inclusion was static text with no persisted preference. Generation context included every ready extract.
- Failed files always showed Download even though download is limited to ready stored objects. Removal existed in the API but was not exposed, and missing storage objects blocked cleanup.

**Fixes**

- Server extraction now preloads the PDF.js worker, trims text, and rejects empty content with `No readable text found. Upload a text-based version.`
- Multi-file selection, drag-and-drop, input reset, 5-file / 10 MB limits, and slot counting that ignores failed files.
- Persisted Include checkbox; only ready, included, non-empty extracts enter generation context.
- Ready files: Download and Remove. Failed files: reason, Retry, Remove. Download is hidden when the stored object is missing.
- Upload controls stay disabled until editing starts.

**Verification**

| Check | Result | Provider |
| --- | --- | --- |
| `node --conditions=react-server --import tsx --test tests/unit/supporting-material.test.ts tests/unit/intake-steps.test.ts` | Passed, 9/9 | Mock / local extraction only |
| `npm.cmd run typecheck` | Passed | Not applicable |
| Live Meridian pack against `http://localhost:3002` | Passed: extractable PDF, image-only PDF message, DOCX/TXT/MD, whitespace TXT, CSV, oversized file, sixth-file rejection, repeated upload after removal, inclusion persistence, failed-file download denial, removal | Mock AI; no Claude call |
| Generation context SQL | Passed: excluded TXT and failed whitespace file absent; included PDF/DOCX/MD/TXT present | Database read |
| Browser supporting-material step | Passed: optional heading, 5 of 5 count, disabled upload until editing, Include checkboxes, Ready/Failed badges, Retry/Remove, continue with a failed file | Local mock app |

OCR was not added. Live Claude credits were not used. Changes remain uncommitted.

## Intake Step 5 generate experience (2027-01-01)

Step 5 now shows one centered Generate proposal action with a sparkle icon. Generation opens a blurred modal whose stages follow real operation state: validating, preparing documents, generating after `provider_started_at`, then validating the candidate. Success shows “Your proposal is ready!” and View proposal in editor. The pending candidate stays unaccepted until the owner explicitly accepts it. The assigned owner now acquires an editing lease on open when permitted. Refresh restores the lease when the previous grant was released; a second tab that finds another session holding the draft gets Take over editing. Generation request failures stay visible even when an earlier pending candidate exists, and a repeated identical request reuses the existing succeeded operation instead of starting another provider call.

| Check | Result | Scope |
| --- | --- | --- |
| Step 5 layout | Passed | Local mock app at `http://localhost:3002`. One centered Generate proposal button; no Back/Next or explanatory copy. |
| Mock generation modal and success | Passed | Stages appeared from backend state. Success modal opened the editor with a pending mock candidate. Saved sections stayed empty. Accept remained explicit. |
| Refresh lease recovery | Passed | Reload reacquired editing and restored the ready modal for the pending candidate. |
| Second-tab lease conflict | Passed | The second tab stayed read-only and showed Take over editing. Takeover restored Generate proposal. Intake step navigation kept the lease. |
| Generation request failure | Passed | A blocked generate POST showed Generation could not be completed, Try again and Close. No extra operation was created. Saved intake and the pending candidate were unchanged. |
| Duplicate generation | Passed | Retry after the failed queue reused the existing mock succeeded operation. Database still had one mock operation and one pending candidate. |
| `node --conditions=react-server --import tsx --test tests/unit/intake-steps.test.ts tests/unit/ui-corrections.test.ts tests/unit/phase3-generation.test.ts` | Passed, 27/27 | Intake, UI corrections, mock generation. |
| `npm.cmd run typecheck` | Passed | `tsc --noEmit`. |
| `npm.cmd run lint` | Passed with 5 existing warnings | 0 errors. |
| Full integration suite | Not run | Focused Step 5 correction only. |
| Live Claude | Not run | Phase 5 local launcher kept `AI_PROVIDER=mock`. |

## Local live Claude enablement (2027-01-01)

Atim asked to use live generation on the current local app. The mock Phase 5 launcher was stopped. Localhost:3002 was restarted against the dedicated Phase 5 database `proposal-platform-phase5-replay-20261231`, with `AI_PROVIDER=anthropic`, model `claude-sonnet-5-6`, and the owner-managed Anthropic key loaded from `.env.local` into process memory only. Hosted Supabase from `.env.local` was not used. Local project and organization caps were set to 150,000 micro-dollars, with a 65,000 micro-dollar per-operation maximum and concurrency 1. No Claude request was made by the agent.

| Check | Result | Scope |
| --- | --- | --- |
| Local provider and caps | Passed | Operations page showed provider `anthropic`, project/org caps USD 0.150000, reserved/committed 0. |
| App restart | Passed | `http://localhost:3002` reopened the existing local Step Five workspace session. |
| Live Generate click | Not run | Left for Atim. An unchanged existing mock proposal will reuse its succeeded mock operation instead of calling Claude. |

## Live generation unknown outcome (2027-01-01)

Atim started live generation on Meridian proposal `b8cb87d7-f01b-4539-aa70-ae573c5083ab`. Operation `489e0d27-51d9-48e5-a4fc-ac24baa6ab04` reached `provider_started_at`, then remained `running` until the worker claim expired. Reconciliation marked it `unknown` with `provider_outcome_unknown_after_worker_claim_expired`. No candidate was saved. The usage ledger stayed `unknown` with no tokens recorded, and USD 0.065000 remains reserved. The intake modal kept spinning because `unknown` was treated as a busy/loading state.

The UI now treats `unknown` as a finished uncertain result: the modal shows the confirmation failure, Check generation status, and Close, and Generate stays disabled so a second paid call is not started. The worker now reuses the memoized claim ID on Inngest replay, persists `unknown` when the provider-start guard denies a second call, and raises `/api/inngest` `maxDuration` to 120 seconds so a live Claude call can finish within the 3-minute claim. The existing unknown operation was not retried.

| Check | Result | Provider |
| --- | --- | --- |
| Database state for operation `489e0d27-51d9-48e5-a4fc-ac24baa6ab04` | Confirmed unknown | Live Claude attempt; no candidate |
| `node --conditions=react-server --import tsx --test tests/unit/intake-steps.test.ts tests/unit/phase3-generation.test.ts` | Passed, 19/19 | Mock / unit only |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd run lint` | Passed with 6 existing warnings | Not applicable |
| Browser: owner proposal modal after unknown | Passed | Reload showed Generation could not be completed, Check generation status, and Close. Check status left the same unknown operation. Generate stayed disabled. Editor showed the unknown banner and empty sections. |
| Automatic Claude retry | Not run | Unknown outcomes are not resent |

## Editing, duplicate uploads, upload errors and editor sources (2027-01-01)

Targeted corrections only. Supporting-material Remove, Retry and Include controls were left in place. No database reset, unrelated page redesign or commit. Additive migration `20270101150000_supporting_file_dedup_and_generation_sources.sql` was applied earlier in this pass to the verified Phase 5 local database.

**Implemented**

- Assigned owners acquire the editing lease automatically on open. Start editing, Take over editing and Stop editing are gone from the normal workflow. Refresh restores editing. A second same-owner tab stays read-only, keeps the other tab’s unsaved work, and silently reacquires after the other lease is released. Idle timeout now releases the server lease; later activity in the same tab reacquires without a Start editing click. Other authorized users see a read-only notice naming the assigned owner.
- Duplicate uploads are rejected by content hash on client and server, including concurrent reserves. Duplicates do not consume another slot. Removed files can be uploaded again.
- Size, format, duplicate and five-file limit errors use a centered accessible modal with the file name, explanation and recovery action. Multi-file uploads keep successful files and show one summary. Extraction/storage failures stay on the document row.
- Editor Sources and gaps lists only Ready documents explicitly included, or the evidence snapshot stored on the current candidate/revision after generation. Failed, processing, removed and unchecked files stay in Supporting material. Empty copy is “No supporting documents included.” Long filenames wrap.

**Verification**

| Check | Result | Provider |
| --- | --- | --- |
| `node --conditions=react-server --import tsx --test tests/unit/supporting-material.test.ts tests/unit/intake-steps.test.ts tests/unit/ui-corrections.test.ts tests/unit/phase3-generation.test.ts` | Passed, 32/32 | Mock / local extraction only |
| `npm.cmd run typecheck` | Passed | Not applicable |
| Browser: silent lease, refresh, no Start/Take over | Passed | Local app at `http://localhost:3002` |
| Browser: duplicate, oversized, unsupported and multi-file error modals | Passed | Local app; no Generate click in this pass |
| Browser: Sources shows included Ready `dup-check.txt` and hides the failed long-name file | Passed | Local app |
| Browser: uncheck Include, five-file limit modal, re-upload after removal | Not completed | Another session held the editing lease on the verification proposal |
| Live Claude | Not run by this pass | No generation was started on the verification proposal |

A failed supporting-file row from a storage timeout remains on proposal `e083e589-5ab6-4951-a235-1e40c424ee6c` until it is removed. Changes remain uncommitted.

## Duplicate intake (2027-01-01)

Owner request: duplicate a proposal by copying the saved intake, not the generated proposal document. This is an approved addition; the original Koya assets and v1.1 specs do not define duplication.

**Implemented**

- Guarded RPC `duplicate_proposal_intake` copies the current version’s committed intake and commercial values into a new draft owned by the duplicator. The copy is version 1, revision 0, with an empty proposal document. Generated sections, supporting files, review, approval, PDF and delivery stay on the source. Audit action `PROPOSAL_INTAKE_DUPLICATED` records source IDs only.
- Follow-up migration `20270101201000_duplicate_proposal_intake_qualify.sql` qualifies `proposal_versions` columns after the first local apply hit an ambiguous `proposal_id` error.
- Same-origin authenticated POST `/api/organizations/[orgId]/proposals/[proposalId]/duplicate`.
- Duplicate intake on the proposal list, draft editor and frozen workspace. Default title `{title} (copy)`. The control is hidden for administrators to match the current `+ New proposal` UI.

**Changed files:** `supabase/migrations/20270101200000_duplicate_proposal_intake.sql`, `supabase/migrations/20270101201000_duplicate_proposal_intake_qualify.sql`, `src/lib/proposals/duplicate.ts`, `src/app/api/organizations/[orgId]/proposals/[proposalId]/duplicate/route.ts`, `src/app/[workspace]/proposals/duplicate-proposal-dialog.tsx`, `src/app/[workspace]/proposals/list.tsx`, `src/app/[workspace]/proposals/[proposalId]/editor.tsx`, `src/app/[workspace]/proposals/[proposalId]/frozen-workspace.tsx`, `src/app/[workspace]/proposals/[proposalId]/page.tsx`, `src/app/[workspace]/review/[proposalId]/[versionId]/page.tsx`, `src/components/action-icons.tsx`, `src/lib/db/database.types.ts`, `tests/unit/duplicate-proposal.test.ts`, `tests/integration/duplicate-proposal.mjs`, `package.json`, `README.md`, and this log.

**Migration boundary:** both additive migrations were applied to the isolated local stacks at `127.0.0.1:55431` and the Phase 5 local stack at `127.0.0.1:57341`. Hosted Supabase was not migrated.

| Check | Result | Provider |
| --- | --- | --- |
| `npm.cmd run test:duplicate-proposal` | Passed, 3/3 | Not applicable |
| Local RPC integration on `127.0.0.1:55431` | Passed: copy intake/commercial, empty document, source unchanged, cross-tenant denial | Mock / local Auth |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd run lint` | Passed with existing warnings | Not applicable |
| `npm.cmd run build` | Passed; `/duplicate` route included | Not applicable |
| Browser: save distinctive intake/pricing, Duplicate intake from workspace | Passed | Local app at `http://localhost:3002`; mock AI; no Claude call |
| Browser: new draft title, copied intake steps 1–3, empty editor, no supporting files | Passed | Same local session |
| Browser: list Duplicate intake dialog; original proposal unchanged | Passed | Same local session |
| Hosted migration | Not run | Requires owner approval |
| Live Claude | Not run | Duplication does not call the provider |

The Phase 5 disposable replay script still pins the earlier reviewed migration set and was not rerun. Changes remain uncommitted.

## Live sales-rep Claude generation (2027-01-01)

A sales-rep live generation on **Testing AI Generation** first failed, then succeeded after the adapter and worker fixes. The local Phase 5 stack stayed on `127.0.0.1:57341` / `localhost:3002`. Hosted Supabase was not used. The Anthropic key was not printed.

The first sales-rep Generate on this draft returned HTTP 429 because a leftover unknown operation still counted toward concurrency. Migration `20270101210000_generation_concurrency_excludes_unknown.sql` now counts only `queued` and `running` operations. The same-version unknown guard remained.

The next live call, operation `6c36ffa1-3569-4b84-9eb9-8f1e751e285b`, reached Claude and finished in 17.9s, then stored `unknown` / `generation_step_uncertain`. That code was used whenever the worker caught a non-`ProviderFailure`. Claude Sonnet 5.6 always uses adaptive thinking, and the adapter previously asked only for free-form JSON. A completed response that failed local schema checks was therefore treated as an unconfirmed provider outcome. The saved draft was not changed.

**Implemented**

- Live adapter now sends adaptive thinking, low effort, and Anthropic structured JSON output for `proposal-v1`.
- Candidate validation accepts fenced JSON and records typed schema failures.
- After a completed provider response, local validation failures are stored as `failed`, not `unknown`. Billed failures settle actual usage.
- Migration `20270101220000_settle_billed_generation_failures.sql` was applied to the Phase 5 local database.

The completed `generation_step_uncertain` operation was reclassified locally as `failed` / `provider_response_unvalidated` so the same draft could be generated again. Its USD 0.065 reservation was released because token usage had not been stored. The earlier claim-expiry unknown operation `489e0d27-51d9-48e5-a4fc-ac24baa6ab04` was left unchanged and still holds USD 0.065.

A new sales-rep Generate then succeeded. Operation `442b269e-65a6-4641-863d-caa46051110c` used live `claude-sonnet-5-6`, settled 3,839 input and 3,194 output tokens, and saved pending candidate `3593d452-7d39-43e4-a06b-c8d9f361ada8` with all ten sections. The editor showed the separate candidate, information gaps, and Accept/Discard. Saved sections stayed empty until explicit acceptance. The candidate was not accepted in this pass.

| Check | Result | Provider |
| --- | --- | --- |
| Sales-rep live Generate on Testing AI Generation | Passed after the adapter/worker fix | Live Claude `claude-sonnet-5-6`; 20.0s worker step |
| Database candidate | Passed: pending, 10 sections, tokens recorded, usage settled at 39,618 micros | Live Claude |
| Editor candidate review | Passed: pending full candidate visible; saved draft unchanged | Live Claude |
| `node --conditions=react-server --import tsx --test tests/unit/phase3-generation.test.ts` | Passed, 15/15 | Mock / unit only |
| `node --conditions=react-server --import tsx --test tests/unit/intake-steps.test.ts tests/unit/ui-corrections.test.ts` | Passed, 13/13 | Not applicable |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd run lint` | Passed with 6 existing warnings | Not applicable |
| Hosted migration | Not run | Requires owner approval |
| Candidate acceptance | Not run | Left for the sales rep |

Project budget after this pass: reserved USD 0.065000 from the earlier unknown operation, committed USD 0.039618, cap USD 0.150000. Changes remain uncommitted.

## Local live-generation budget raise (2027-01-01)

Atim approved raising the local live-test caps so generation can continue. The dedicated Phase 5 database `proposal-platform-phase5-replay-20261231` on `127.0.0.1:57342` was identity-checked, then the project cap and the Logistics organization monthly cap were raised from 150,000 to 5,000,000 micro-dollars. Provider mode stayed `anthropic`, generation stayed enabled, and the per-operation maximum stayed 65,000. Hosted Supabase was not used. No Claude request was made in this pass. The unknown operation `489e0d27-51d9-48e5-a4fc-ac24baa6ab04` was left unchanged and still holds USD 0.065000.

| Check | Result | Provider |
| --- | --- | --- |
| Phase 5 container identity | Passed: `proposal-platform-phase5-replay-20261231` | Not applicable |
| Project cap after raise | Passed: cap USD 5.000000, reserved USD 0.065000, committed USD 0.039618, remaining USD 4.895382 | Live Claude configured; no new call |
| Logistics organization cap after raise | Passed: monthly cap USD 5.000000, remaining USD 4.895382 | Live Claude configured; no new call |
| Local app `http://localhost:3002` | Passed: HTTP 200 | Live Claude adapter still running |
| Local Inngest `http://127.0.0.1:8289` | Passed: HTTP 200 | Not applicable |
| Hosted budget change | Not run | Local stack only |
| New live Generate after the raise | Not run | Left for the user |

The original **Operation workflow assessment** draft still has the unresolved unknown operation, so Generate on that same version remains blocked until that outcome is reconciled. Other Logistics drafts, including **Operation workflow assessment (copy)** and **Testing AI Generation**, now have enough remaining budget for another USD 0.065 reservation. The pending sales-rep candidate on **Testing AI Generation** is still unaccepted. Changes remain uncommitted.

## Presentation demo UI for editor, review, delivery and history (2027-01-01)

Owner request: restyle the proposal editor, review, delivery and history screens to the presentation demo in `Proposal_Platform_Presentation_Demo.html`. Real leases, permissions, generation, review, PDF and delivery behavior were kept. Demo-only simulated AI, email and section-review persistence were not copied.

**Implemented**

- Draft and frozen proposal workspaces now use the demo header, status badges, tabs, three-column editor, split review/delivery/history layouts, document preview, timeline history and lock/warn/check icons.
- Timeline, investment and terms show verified intake values in the editor instead of the empty generate state.
- Review, delivery and history stack when the proposal workspace is too narrow for the demo split, so the side panels no longer collapse into a thin column.
- Canonical Timeline values, locked delivery, draft review blockers and history empty states were checked in the browser. No Claude request was made.

**Changed files:** `src/app/globals.css`, `src/app/[workspace]/proposals/[proposalId]/editor.tsx`, `frozen-workspace.tsx`, `generation-panel.tsx`, `submission-panel.tsx`, `pdf-export-panel.tsx`, `delivery-preferences-panel.tsx`, `proposal-preview.tsx`, `history-view.tsx`, `demo-icons.tsx`, `src/app/[workspace]/review/review-decision-panel.tsx`, and this log.

| Check | Result | Provider |
| --- | --- | --- |
| Browser: draft editor header, tabs, section list, generate empty state, Timeline intake values | Passed | Local app at `http://localhost:3002`; no Claude call |
| Browser: draft review split/stack, delivery lock, history timeline | Passed | Same local session, Duplicate Intake Lab draft |
| Browser: 1440px editor 3-column and review 2-column layouts | Passed | CDP layout check after viewport override |
| Browser: 390px editor, review, delivery and history | Passed | Viewport override |
| Generated candidate editor | Not run | Current login has no generated draft; Testing AI Generation candidate left unaccepted |
| Frozen manager review and approved delivery | Not run | Current login cannot open submitted Logistics or synthetic review proposals |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd run lint` | Passed with 6 existing warnings | Not applicable |
| Live Claude | Not run | UI pass only |

Changes remain uncommitted.

## Live generation input cap and failure messages (2027-01-01)

Owner request: raise the local generation limit so **Testing AI Generation** can generate again, and replace the generic failure dialog with the actual cause. The earlier owner-approved raise was the USD 5.00 project and Logistics caps. The live launcher still set `CLAUDE_MAX_INPUT_TOKENS=12000`. After the accepted candidate, the conservative input bound for that draft was 14,911, so the last two Generate attempts failed locally with `input_limit_exceeded` and the dialog fell back to “Generation failed. Saved intake was not changed.”

**Implemented**

- Live local input cap raised to 32,000. The Anthropic adapter default is also 32,000 when the environment value is unset.
- Project and Logistics per-operation reservation raised from USD 0.065 to USD 0.110 so a larger allowed call can settle. The USD 5.00 caps were left unchanged. The unresolved unknown reservation of USD 0.065 was left in place.
- Generation failure and queue errors now name the actual cause, including input size, budget, provider configuration, schema, rejection, stale draft, and unknown outcome.

**Changed files:** `.tmp/dev-phase5-live-local.ps1`, `.env.example`, `src/lib/ai/provider.ts`, `src/lib/proposals/generation-progress.ts`, `src/app/api/organizations/[orgId]/proposals/[proposalId]/generate/route.ts`, `tests/unit/intake-steps.test.ts`, and this log.

| Check | Result | Provider |
| --- | --- | --- |
| Conservative bound for Testing AI Generation | 14,911 against the previous 12,000 cap | Local measurement only; no Claude call |
| `node --conditions=react-server --import tsx --test tests/unit/intake-steps.test.ts tests/unit/phase3-generation.test.ts` | Passed, 21/21 | Mock / unit only |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd run lint` | Passed with 6 existing warnings | Not applicable |
| Local app restart on `http://localhost:3002` | Passed: HTTP 200 | Live Claude adapter; no new call |
| Browser: Duplicate Intake Lab editor after restart | Passed | Current login; no Claude call |
| Browser: Testing AI Generation failure dialog | Not run | Current login cannot open the Logistics draft |
| New live Generate after the input-cap raise | Not run | Left for the sales-rep user |

Changes remain uncommitted.

## Operations dashboard redesign — 2027-01-02

**Implemented:** Rebuilt the Operations page as a workspace dashboard for owners, administrators, and managers. Summary cards show AI availability, monthly budget, amount spent, and remaining balance from `get_phase5_operations_overview`. Budget usage uses a progress bar. Status indicators cover AI generation, document processing, PDF generation, and email delivery. Recent generation activity, delivery history, and a Needs attention list use authorized proposal, file, generation, and delivery-history reads. Technical diagnostics sit in a collapsed Advanced details section. Currency is shown to two decimal places. Development labels such as phase, kill switch, and local provider were replaced with business language. Permissions, Inngest, authentication, database architecture, and budget limits were not changed.

**Changed files:** `src/app/[workspace]/operations/page.tsx`, `src/app/[workspace]/operations/dashboard.tsx`, `src/lib/operations/overview.ts`, `src/app/globals.css`, `tests/unit/operations-dashboard.test.ts`, and this log.

| Check | Result | Provider |
| --- | --- | --- |
| `node --conditions=react-server --import tsx --test tests/unit/operations-dashboard.test.ts` | Passed, 3/3 | Not applicable |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd run lint` | Passed with 6 existing warnings | Not applicable |
| Browser: Duplicate Intake Lab Operations dashboard, advanced details, mobile layout | Passed | Live Claude adapter configured; no Claude call |
| Browser: Logistics Operations | Not run | Current login is not a member of that workspace |

## Operations page restore — 2027-01-02

**Cause:** After a local Next.js 16.5.2 Turbopack compile, `/[workspace]/operations` started returning the root “Page unavailable” screen. Overview, settings, and audit still loaded for the same owner session. The operations overview RPC still succeeded when invoked as that owner. The local dev server was serving unmatched-route 404s for Operations until it was restarted.

**Fix:** Temporary diagnostics were removed from `src/app/[workspace]/operations/page.tsx`. The live local app on `http://localhost:3002` was restarted. The redesigned Operations dashboard remains in place. Permissions, Inngest, authentication, database architecture, and budget limits were not changed.

| Check | Result | Provider |
| --- | --- | --- |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd exec eslint` on operations files | Passed | Not applicable |
| Browser: Duplicate Intake Lab Operations after restart | Passed, HTTP 200 | Live Claude adapter configured; no Claude call |
| Server log: Logistics Operations after restart | Passed, HTTP 200 | Existing authorized session; no Claude call |

## Production Inngest custom key priority — 2027-01-02

**Implemented:** The server-side Inngest client now prefers `APP_INNGEST_EVENT_KEY` and `APP_INNGEST_SIGNING_KEY` over the integration-managed `INNGEST_*` keys, using the Inngest 4.28.1 client `eventKey` and `signingKey` options. The `/api/inngest` serve handler continues to use that client. Production still requires a signing key and still rejects `INNGEST_DEV`. Local development is unchanged when the custom variables are unset. The four registered functions, signature verification, authentication, and the Vercel Inngest integration were left in place. No secret values were read or printed.

**Changed files:** `src/lib/inngest/client.ts`, `src/app/api/inngest/route.ts`, `.env.example`, and this log.

| Check | Result | Provider |
| --- | --- | --- |
| `npm.cmd run lint` | Passed with 6 existing warnings | Not applicable |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd run build` | Passed | Local `.env.local`; no Claude call |
| Vercel production deploy `dpl_MHofhPEFs8KEVYbAg2mvWPtoykvw` | Passed, aliased to `https://aat-c3-week-3-proposal-app-five.vercel.app` | Production runtime |
| Unsigned `GET /api/inngest` | 401, `X-Inngest-Sdk-Handled: true` | Signature verification on |
| Out-of-band `PUT /api/inngest` | 200 Successfully registered | App signing key |
| Cron `POST /api/inngest` after cutover | 206 on the new key; concurrent 401 Invalid signature from the previous key | Inngest Cloud |
| Dashboard function list / real generation | Not run | Requires owner dashboard check; generation needs separate Claude approval |

## Operations Advanced details layout — 2027-01-02

**Implemented:** Restyled only the collapsed Advanced details section on the Operations page. The same workspace figures are grouped into four panels: AI generation service, usage records, operation counts, and delivery activity and history. Labels and values are aligned, usage and count figures use compact tables, status is shown with text badges, and copy uses plain English with correct singular and plural counts. Backend queries, permissions, budget logic, and the rest of the Operations page were left unchanged.

**Changed files:** `src/app/[workspace]/operations/dashboard.tsx`, `src/lib/operations/overview.ts`, `src/app/globals.css`, `tests/unit/operations-dashboard.test.ts`, and this log.

| Check | Result | Provider |
| --- | --- | --- |
| `node --conditions=react-server --import tsx --test tests/unit/operations-dashboard.test.ts` | Passed, 4/4 | Not applicable |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npx.cmd eslint` on the changed Operations files | Passed | Not applicable |
| Browser: Duplicate Intake Lab Operations, collapsed default, expanded desktop and mobile | Passed | Live Claude adapter configured; no Claude call |

## Operations Advanced details deduplication — 2027-01-02

**Implemented:** Removed repeated Operations figures from the collapsed Advanced details section. The main dashboard is unchanged. Advanced details now keeps only unique technical information: generation job limits, usage records, delivery-event counts, and proposal-history counts for the last 30 days. Redundant status indicators, operation counts, budget summaries, connected-service restatement, and unfinished-delivery recovery rows were removed from Advanced details. Backend queries, permissions, budget logic, and the rest of the Operations page were left unchanged.

**Changed files:** `src/app/[workspace]/operations/dashboard.tsx`, `src/app/globals.css`, and this log.

| Check | Result | Provider |
| --- | --- | --- |
| `node --conditions=react-server --import tsx --test tests/unit/operations-dashboard.test.ts` | Passed, 4/4 | Not applicable |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npx.cmd eslint` on the changed Operations files | Passed | Not applicable |
| Browser: Duplicate Intake Lab Operations, collapsed default, expanded desktop and mobile; Overview and Audit still open | Passed | Live Claude adapter configured; no Claude call |

## Draft archive basket control — 2027-01-02

**Implemented:** Replaced the draft workspace More actions menu with the same basket icon used on the proposals list. Archive now opens the same confirmation dialog used on the proposals list. Owner and admin reassignment remains available as a direct Reassign owner button that opens the existing dialog.

**Changed files:** `src/app/[workspace]/proposals/[proposalId]/editor.tsx`, `src/app/globals.css`, `tests/unit/ui-corrections.test.ts`, and this log.

| Check | Result | Provider |
| --- | --- | --- |
| `npm.cmd run test:ui-corrections` | Passed, 9/9 | Not applicable |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npx.cmd eslint` on the changed editor and test files | Passed with 3 pre-existing editor warnings | Not applicable |
| Browser: owner draft header on desktop and 390px | Passed. More actions is gone; basket opens archive confirmation; Cancel leaves the draft active; Reassign owner still opens its dialog. | Local app; no Claude call |
| Accidental archive during first browser check | `Northwind intake source` was archived when the previous browser confirmation was accepted automatically. Archive is a terminal lifecycle state, so the original was left archived. `Northwind intake source (copy)` remains an active draft. | Local Phase 5 stack |

## Gmail SMTP proposal email delivery — 2027-01-02

**Implemented:** Added a Nodemailer Gmail SMTP adapter for approved proposal delivery. The existing Inngest worker still downloads and hash-checks the private approved PDF, then attaches those bytes. Live sending requires `EMAIL_ENABLED=true`, `PHASE5_EMAIL_PROVIDER=smtp`, and complete SMTP settings. Mock mode is unchanged. Successful SMTP acceptance is stored as the existing `accepted` receipt and shown as **Sent**, without claiming recipient delivery. Independent approval, frozen preview, confirmed recipient, duplicate-send uniqueness, unknown-outcome handling, and audit/history logging were preserved. Supabase authentication emails and invitation sending were not changed. No live email was sent in this pass. The additive migration `20270102010000_smtp_proposal_email_delivery.sql` has not been applied to hosted or local databases.

**Changed files:** `package.json`, `package-lock.json`, `next.config.ts`, `.env.example`, `README.md`, `src/lib/delivery/config.ts`, `src/lib/delivery/provider.ts`, `src/lib/inngest/functions.ts`, `src/app/api/organizations/[orgId]/proposals/[proposalId]/delivery/route.ts`, `src/app/[workspace]/proposals/[proposalId]/delivery-panel.tsx`, `src/app/[workspace]/operations/page.tsx`, `src/lib/operations/overview.ts`, `src/lib/db/database.types.ts`, `supabase/migrations/20270102010000_smtp_proposal_email_delivery.sql`, `tests/unit/phase5-delivery.test.ts`, `tests/unit/operations-dashboard.test.ts`, and this log.

| Check | Result | Provider |
| --- | --- | --- |
| `npm.cmd run test:phase5:unit` | Passed, 9/9 | Mock and injected SMTP transport; no Gmail call |
| `node --conditions=react-server --import tsx --test tests/unit/operations-dashboard.test.ts` | Passed, 4/4 | Not applicable |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd run lint` | Passed with 6 existing warnings | Not applicable |
| `npm.cmd run build` | Passed | Local `.env.local`; no Claude or SMTP call |
| Hosted/local migration apply | Not run | Requires owner authorization |
| Browser: new SMTP delivery controls | Not run | Authenticated session was on the previous port 3002 build; port 3003 required a separate sign-in. No email was sent. |

## Operations Advanced details header placement — 2027-01-02

**Implemented:** Repositioned the Operations Advanced details disclosure so the header sits fully inside the card. The native marker that hung off the left border was replaced with an in-card chevron. The title and helper text now share the same left edge as the inner panels, the collapsed header shows the helper text, and the open state uses a divider before the technical panels. Backend queries, permissions, budget logic, and the rest of the Operations page were left unchanged.

**Changed files:** `src/app/[workspace]/operations/dashboard.tsx`, `src/app/globals.css`, and this log.

| Check | Result | Provider |
| --- | --- | --- |
| `node --conditions=react-server --import tsx --test tests/unit/operations-dashboard.test.ts` | Passed, 4/4 | Not applicable |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npx.cmd eslint` on the changed Operations dashboard file | Passed | Not applicable |
| Browser: Duplicate Intake Lab Operations, collapsed and expanded desktop and 390px; Overview and Audit still open | Passed | Live Claude adapter configured; no Claude call |

## Invitation email Gmail SMTP — 2027-01-02

**Cause:** Production invitation creation succeeded (`POST /api/organizations/.../team` returned 201), but invitation sending still required Mailpit or Resend. Production is configured with `PHASE5_EMAIL_PROVIDER=smtp` and Gmail SMTP settings; `RESEND_API_KEY` and `MAILPIT_API_URL` are unset. The Team API records a failed email outcome and still returns the invitation link. Runtime logs in the retained 30-minute window did not include the invitation send because that path swallows provider errors.

**Implemented:** Invitation emails now reuse the existing Gmail SMTP settings and Nodemailer transport when `PHASE5_EMAIL_PROVIDER=smtp`. Local Mailpit capture is unchanged. Invitation tokens, seven-day expiry, role assignment, and manual link sharing are unchanged. Supabase authentication emails and proposal delivery logic were not modified. No live invitation email was sent in this pass.

**Changed files:** `src/lib/invitations/email.ts`, `tests/unit/ui-corrections.test.ts`, `.env.example`, `README.md`, and this log.

| Check | Result | Provider |
| --- | --- | --- |
| Production request logs | `POST /api/organizations/.../team` returned 201 at 2027-01-02T04:23:42Z; invitation email path had no runtime log because provider errors are swallowed | Production runtime |
| Production email configuration names | `PHASE5_EMAIL_PROVIDER=smtp`; Gmail SMTP host/port and credentials present; `RESEND_API_KEY` unset | Names/flags only; secret values not printed |
| `npm.cmd run test:ui-corrections` | Passed, 12/12 | Injected SMTP transport; no Gmail or Resend call |
| `npm.cmd run test:phase5:unit` | Passed, 9/9 | Mock and injected SMTP transport; proposal delivery unchanged |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd run lint` | Passed with 7 existing warnings | Not applicable |
| `npm.cmd run build` | Passed | Local `.env.local`; no Claude or live SMTP call |
| Live production invitation email | Not run | Requires deploy and owner-triggered send |

## Shared application email layout — 2027-01-02

**Implemented:** Team invitation emails and SMTP proposal delivery emails now share one branded HTML layout with inline CSS, Arial typography, the specified header/body/CTA/footer styles, and a fluid 560px container. Invitation wording, expiry dates, secure links, and the plain-text invitation alternative are unchanged. Proposal SMTP messages keep the frozen plain-text body and PDF attachment, and add an HTML rendering of that same body. Authentication templates, SMTP configuration, and delivery/acceptance logic were not changed. No live email was sent.

**Changed files:** `src/lib/email/layout.ts`, `src/lib/invitations/email.ts`, `src/lib/delivery/provider.ts`, `tests/unit/email-layout.test.ts`, `tests/unit/ui-corrections.test.ts`, `tests/unit/phase5-delivery.test.ts`, `README.md`, and this log.

| Check | Result | Provider |
| --- | --- | --- |
| `npm.cmd run test:ui-corrections` | Passed, 12/12 | Injected SMTP transport; no Gmail call |
| `npm.cmd run test:phase5:unit` | Passed, 9/9 | Mock and injected SMTP transport; PDF attachment preserved |
| `node --conditions=react-server --import tsx --test tests/unit/email-layout.test.ts` | Passed, 2/2 | Not applicable |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd run lint` | Passed with 7 existing warnings | Not applicable |
| `npm.cmd run build` | Passed | Local `.env.local`; no Claude or live SMTP call |
| Browser: invitation and proposal HTML previews on desktop and 390px | Passed. Shared header, heading, body, CTA, footer, and container styles matched the specified typography. | Local HTML preview; no email sent |
| Live invitation or proposal email | Not run | Requires owner-triggered send |

## Favicon and workspace switcher chevron — 2027-01-02

**Implemented:** Added a Proposal Platform favicon using the existing purple **P** brand mark, plus an Apple touch icon. The workspace switcher chevron is now a small SVG centered inside the select, with enough right padding that the workspace name does not collide with it. A later CSS rule that pinned the old Unicode chevron to the bottom of the control was removed.

**Changed files:** `src/app/favicon.ico`, `src/app/icon.svg`, `src/app/apple-icon.png`, `src/components/workspace-shell.tsx`, `src/app/globals.css`, `proxy.ts`, and this log.

| Check | Result | Provider |
| --- | --- | --- |
| `/login` head icon tags | Passed: `/favicon.ico`, `/icon.svg`, `/apple-icon.png` | Local app on `http://localhost:3002` |
| `/favicon.ico`, `/icon.svg`, `/apple-icon.png` | Passed: HTTP 200 | Local app |
| Browser: workspace switcher on Overview, Proposals, and the 390px sidebar | Passed. Chevron is vertically centered inside the select with a 10px right inset. | Local signed-in workspace session |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd run lint` | Passed with 7 existing warnings | Not applicable |
| `npm.cmd run build` | Passed; `/icon.svg` and `/apple-icon.png` included | Local `.env.local`; no Claude or live SMTP call |

## Client Sales Rep assignment — 2027-01-02

**Implemented:** Owners, admins and sales managers can assign or reassign an existing workspace client to an active Sales Rep. Create Client and Edit Client include an Assigned Sales Rep dropdown. The clients directory and a client details dialog show the current assignee. Sales Reps can read clients they created, clients assigned to them, and clients attached to proposals they own, and they can start a proposal from an assigned client. Existing client rows stay unassigned. Direct table writes remain denied. Assignment is tenant-scoped to an active `sales_rep` membership. Hosted migration and deployment were not run.

**Changed files:** `supabase/migrations/20270102020000_client_sales_rep_assignment.sql`, `src/app/api/organizations/[orgId]/clients/route.ts`, `src/app/api/organizations/[orgId]/clients/[clientId]/route.ts`, `src/app/[workspace]/clients/panel.tsx`, `src/lib/db/database.types.ts`, `tests/integration/client-assignment.mjs`, `tests/integration/phase2-security-audit.sql`, `tests/integration/hosted-phase2-readonly-diagnostic.sql`, `tests/unit/ui-corrections.test.ts`, `tests/unit/intake-csv.test.ts`, `README.md`, and this log.

| Check | Result | Provider |
| --- | --- | --- |
| Local `supabase migration up` on `127.0.0.1:55432` and Phase 5 replay `127.0.0.1:57342` | Passed | Not applicable |
| `node tests/integration/client-assignment.mjs` | Passed | Mock; no Claude call |
| `npm.cmd run test:ui-corrections` | Passed, 12/12 | Not applicable |
| `npm.cmd run test:intake-csv` | Passed, 6/6 | Not applicable |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd run lint` | Passed with existing warnings | Not applicable |
| `npm.cmd run build` | Passed | Local `.env.local`; no Claude or live SMTP call |
| Browser: owner Clients list, details dialog, create/edit assignment dropdown, New proposal client list | Passed on `http://localhost:3002`. The open workspace had no Sales Reps, so the dropdown listed Unassigned only. Assignment, reassignment, visibility and proposal-create checks ran in the integration suite. | Local signed-in owner session |
| Hosted migration or deploy | Not run | Owner asked not to deploy |

## Workflow email notifications — 2027-01-02

**Already existed:** Gmail SMTP invitation emails, the shared branded HTML layout with 15px body text, Supabase authentication emails, and manual/approved client proposal delivery. Client Sales Rep assignment itself was already implemented and was not rebuilt. None of the seven internal workflow notification emails existed.

**Implemented:** After a successful workflow action, the application now emails the newly assigned Sales Rep when a client is assigned or reassigned; the assigned reviewer when a proposal is submitted, resubmitted, or the reviewer is reassigned; and the proposal creator when changes are requested, the proposal is approved, or the proposal is rejected. Messages reuse Gmail SMTP, the invitation layout, client name, proposal title, action performer and a direct workspace action button. Changes-requested and rejection emails include reviewer feedback. Approval emails confirm the proposal is ready for PDF export and delivery. Duplicate sends and self-notifications are skipped. Notification failure does not undo the workflow action. Outcomes are recorded on `workflow_notification_intents` and in the existing audit log. Invitation, authentication and client-delivery email paths were left unchanged. No live email was sent.

**Changed files:** `supabase/migrations/20270102030000_workflow_email_notifications.sql`, `src/lib/notifications/email.ts`, `src/lib/notifications/dispatch.ts`, `src/app/api/organizations/[orgId]/clients/route.ts`, `src/app/api/organizations/[orgId]/clients/[clientId]/route.ts`, `src/app/api/organizations/[orgId]/proposals/[proposalId]/submission/route.ts`, `src/app/api/organizations/[orgId]/review/[proposalId]/[versionId]/route.ts`, `src/lib/db/database.types.ts`, `tests/unit/workflow-notifications.test.ts`, `tests/integration/workflow-notifications.mjs`, `package.json`, `.github/workflows/ci.yml`, `README.md`, and this log.

| Check | Result | Provider |
| --- | --- | --- |
| Local `supabase migration up` on `127.0.0.1:55432` | Passed; applied `20270102030000_workflow_email_notifications.sql` | Not applicable |
| `npm.cmd run test:workflow-notifications` | Passed, 5/5 | Injected SMTP transport; no Gmail call |
| `npm.cmd run test:ui-corrections` | Passed, 12/12 | Injected SMTP transport; invitation path unchanged |
| `npm.cmd run test:phase5:unit` | Passed, 9/9 | Mock and injected SMTP transport; client proposal delivery unchanged |
| `node --conditions=react-server --import tsx --test tests/unit/email-layout.test.ts` | Passed, 2/2 | Not applicable |
| `node tests/integration/workflow-notifications.mjs` | Passed | Local Mailpit signup only; no workflow SMTP send |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd run lint` | Passed with 7 existing warnings | Not applicable |
| `npm.cmd run build` | Passed | Local `.env.local`; no Claude or live SMTP call |
| Live workflow email, hosted migration or deploy | Not run | Owner asked not to send live email or deploy |

## Production AI generation budget reservation — 2027-01-02

**Cause:** Winning Team had AI generation enabled, a USD 5.00 monthly cap, USD 5.00 remaining, and USD 0.00 reserved or spent. Hosted `project_ai_budget` was enabled in `anthropic` mode with a USD 5.00 project cap, USD 0.110000 per-operation maximum, and unused reserved/committed amounts. The workspace row still had `max_operation_micros = 0` because new organizations default that field to 0 and `update_workspace_settings` only writes the monthly cap. `create_generation_operation` then reserved `least(110000, 0) = 0` and raised `P0001` (`AI budget unavailable or exhausted`) before inserting an operation. The Sales Rep is an active member; the failure is the unset workspace reservation, not role denial. The other two hosted workspaces already had `max_operation_micros = 110000`.

**Implemented:** Additive migration `20270102040000_inherit_workspace_operation_budget.sql` copies the existing project per-operation maximum onto workspaces that already have a monthly cap and an unset reservation, seeds new workspaces from the project value, and makes settings saves inherit that same project value when the workspace reservation is still 0. Caps were not raised. Generation still fails closed when the reservation is 0, the monthly cap is too small, or remaining budget is insufficient. Sales Reps still cannot change workspace settings.

**Changed files:** `supabase/migrations/20270102040000_inherit_workspace_operation_budget.sql`, `tests/integration/workspace-operation-budget.mjs`, `README.md`, and this log.

| Check | Result | Provider |
| --- | --- | --- |
| Hosted read-only Winning Team budget | Confirmed: monthly cap 5,000,000 micros, max operation 0, reserved 0, committed 0, generation enabled | Not applicable |
| Hosted read-only project budget | Confirmed: anthropic, cap 5,000,000, max operation 110,000, reserved 0, committed 0 | Not applicable |
| Hosted Winning Team generation operations | 0 recorded | Not applicable |
| Hosted `create_generation_operation` budget check | Confirmed `least(project max, workspace max)` and `P0001` when cost is 0 | Not applicable |
| Local `supabase migration up` on `127.0.0.1:55432` | Passed; applied `20270102040000_inherit_workspace_operation_budget.sql` | Not applicable |
| `node tests/integration/workspace-operation-budget.mjs` | Passed: settings inherit 110,000; Sales Rep settings denied; unset reservation still `P0001` with no operation; inherited reservation queues and reserves 110,000; remaining-cap enforcement still `P0001` | Anthropic reservation path only; operation failed before provider; no Claude call |
| Local project budget after test | Restored to mock, cap 0, reserved 0 | Mock |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd run lint` | Passed with 7 existing warnings | Not applicable |
| Hosted migration, deploy, or live Generate | Not run | Owner asked not to deploy or trigger paid AI generation |

## Hosted workspace reservation migration — 2027-01-02

Atim authorized applying `20270102040000_inherit_workspace_operation_budget.sql` to hosted production `proposal-platform` (`aqzcckdcstatiqhqqdmp`). Caps were not changed. No AI generation was triggered.

| Check | Result | Provider |
| --- | --- | --- |
| Hosted dry-run | Passed: only `20270102040000_inherit_workspace_operation_budget.sql` pending | Not applicable |
| Hosted `supabase db push --remote=aqzcckdcstatiqhqqdmp --yes` | Passed: that one migration applied | Not applicable |
| Winning Team budget after apply | Passed: `max_operation_micros=110000`, monthly cap `5000000`, reserved `0`, committed `0`, generation enabled | Not applicable |
| Other hosted workspace budgets | Unchanged: both remain monthly cap `5000000` and max operation `110000` | Not applicable |
| Project budget after apply | Unchanged: anthropic, cap `5000000`, max operation `110000`, reserved `0`, committed `0` | Not applicable |
| Generation safeguard | `create_generation_operation` still uses `least(project max, workspace max)` and raises `P0001` when reservation, caps, or remaining budget fail | Not applicable |
| Permissions | Budget tables remain RLS-enabled with no anon/authenticated direct grants; `update_workspace_settings` still requires `can_manage_org`; project budget configuration remains service-role only | Not applicable |
| Winning Team generation operations | Still `0` | Not applicable |
| Local and remote migration history | Match through `20270102040000`; follow-up dry-run reported remote database up to date | Not applicable |
| Live Generate | Not run | Owner asked not to trigger paid AI generation |

## Conversational editor and commercial TBD fix — 2027-01-02

**Root causes:** New proposals stored commercial pricing as `{ kind: "tbd" }` even when intake notes and supporting documents already contained line items, a total, payment milestones and validity. Generation then rendered Investment and Terms from that empty structured record, so confirmed-looking source text still appeared as TBD. Terms were also hardcoded as missing organisation clauses rather than proposal-specific payment and validity. Full generation required a proposal-wide accept, and information gaps were shown as long internal warning paragraphs. Client contact could repeat the company name, salesperson came from auth metadata rather than the profile, and optional discovery dates were treated as attention items.

**Implemented:** Deterministic extraction and human confirmation of structured commercial values; payment schedule and validity saved on the authoritative commercial record; canonical Investment/Terms refreshed without a new generation call; section Version 1 display, per-section conversation history, “Use this version”, selected-section checkmarks and persisted selections; concise “Needs your attention” items; client contact and salesperson prefill with intake correction. Existing drafts can be confirmed and refreshed without paid regeneration.

**Migration:** `supabase/migrations/20270102050000_section_versions_and_commercial_terms.sql` extends commercial payload validation, adds section version/message/selection tables with RLS, and adds lease-fenced RPCs. Applied locally only.

| Check | Result | Provider |
| --- | --- | --- |
| `node --conditions=react-server --import tsx --test tests/unit/commercial-editor.test.ts` | Passed: five extracted line items, NGN 2,400,000 total, 50/30/20 amounts, 30-day validity, conflict/TBD handling, attention copy, identity helpers | Mock / deterministic extraction |
| `npm.cmd run test:phase3:unit` | Passed | Mock |
| `npm.cmd run test:phase4:unit` | Passed | Mock |
| `npm.cmd run test:phase5:unit` and related unit scripts | Passed | Mock |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd run lint` | Passed with existing warnings | Not applicable |
| `npm.cmd run build` | Passed | Mock configured |
| Local `supabase migration up` on `127.0.0.1:55432` | Passed; applied `20270102050000_section_versions_and_commercial_terms.sql` | Not applicable |
| Hosted migration, deploy, email, live Generate, browser Kora walkthrough | Not run | Owner asked not to deploy, send email or trigger paid AI. Local app servers were not running and no local Kora Pantry row was available in this pass. |

## Simplified pricing and terms workflow — 2027-01-02

**Implemented:** Intake notes and included supporting documents are extracted deterministically. When the amounts, currency, totals, payment schedule and validity agree, the commercial record is saved automatically and displayed. Confirmation is requested only for a real discrepancy. Missing amounts, payment schedule or validity ask only for those details. Pricing-mode tabs and the extra “Confirm pricing and terms” step were removed. Investment and Terms use the same version switcher and “Use this version” control as the other sections. Editor, preview and PDF continue to render the same canonical commercial values. Approval rules, lease fencing, exact money totals and the PDF commercial overlay are unchanged.

**Migration:** `supabase/migrations/20270102060000_select_refreshed_commercial_sections.sql` selects the matching Investment and Terms versions after canonical refresh. Applied locally only.

| Check | Result | Provider |
| --- | --- | --- |
| `node --conditions=react-server --import tsx --test tests/unit/commercial-editor.test.ts` | Passed: clean extraction auto-applies NGN 2,400,000 and 50/30/20; conflicts block auto-apply; missing pricing stays missing; attention asks only for missing details | Mock / deterministic extraction |
| `npm.cmd run test:phase3:unit` | Passed | Mock |
| `npm.cmd run test:phase4:unit` | Passed; PDF still uses canonical commercial values and ignores unsupported investment prose | Mock |
| `npm.cmd run test:phase5:unit`, `test:ui-corrections`, `test:intake-csv` | Passed | Mock |
| `npm.cmd run typecheck` | Passed | Not applicable |
| `npm.cmd run lint` | Passed with existing warnings | Not applicable |
| `npm.cmd run build` | Passed | Mock configured |
| Local `supabase migration up` on `127.0.0.1:55432` | Passed; applied `20270102060000_select_refreshed_commercial_sections.sql` | Not applicable |
| Browser intake/editor walkthrough | Blocked: local production mock server opened the login page; no authenticated session was available in this pass | Mock configured; no Generate click |
| Hosted migration, deploy, email, live Generate | Not run | Owner asked not to deploy or trigger paid AI generation |

## Commercial accuracy and editor presentation — 2027-01-02

**Root cause:** The hosted Kora Pantry draft still had `commercial.kind = "tbd"`. Extraction pooled the intake and every document, so the same five fees were counted twice, the client's "total within NGN 2,500,000" was read as a price, and payment schedules were compared by wording instead of percentage. Any one false conflict blocked the whole commercial save, so Terms showed "to be confirmed".

**Implemented:** Each source is read separately and amounts are classified as item, total, budget, instalment, discount or tax before sources are compared. Conflicts are per field, so a disputed schedule no longer blocks an agreed price. Conditions are taken only from supplied text. Existing drafts are upgraded when the assigned owner opens them with an edit lease; a saved price is never replaced. Editor, preview, review and PDF share one section renderer. A section rewrite that introduces an unconfirmed amount is rejected.

**Migration:** None.

## Optional supporting documents — 2027-01-02

**Root cause:** `private.proposal_submission_blockers` refused submission while any document was not `ready`, until every document of the previous version was reattached, and when a cited document later became unavailable. Intake step 4 also stopped while a document was processing.

**Implemented:** Only documents that are ready and included are used for generation, regeneration, commercial extraction and the frozen source list. No document state blocks generation, submission, approval, PDF export or delivery. A document that finishes processing during a generation stays excluded until the user includes it, so that generation does not become stale. Citations to another version's document or an unknown source are still refused; lease, independent reviewer, snapshot hash and approval checks are unchanged. This replaces the earlier rule that a revision must reattach its sources.

**Migration:** `supabase/migrations/20270102070000_optional_supporting_documents.sql` (function bodies and one column comment). Applied locally and, with owner authorization on 2027-01-02, to hosted production.

| Check | Result | Provider |
|---|---|---|
| `node tests/integration/optional-supporting-documents.mjs` | Failed before the migration with `source_processing`; passed after it. One rolled-back transaction: generation context, submission, snapshot, approval, PDF export request, revision, and refused self-review, lease, early export and foreign citation | None |
| All `tests/unit/*.test.ts` | Passed: 93/93 | Mock |
| Typecheck, lint, production build | Passed; lint has 7 existing warnings | Not applicable |
| Disposable Phase 3–5 replay suites, signed-in browser walkthrough, live Generate, live email | Not run | Not applicable |

## Attention panel actions — 2027-01-02

**Implemented:** Each advisory warning has an edit or view action that opens the exact intake field or editor section, scrolls to it and highlights it, plus "Keep as is" or "Looks good". Kept warnings are stored on the draft version with a fingerprint of the related content, so they return only when that content changes. Corrected warnings clear automatically. Warnings already covered by the generated wording, and a timeline explicitly marked unconfirmed, are no longer shown.

**Safeguards:** Missing required details and price discrepancies cannot be kept. The submission API now refuses a saved price that contradicts the pricing notes, and unresolved price, currency or payment schedule conflicts between sources. This check runs in the application route, not in the database function. Keeping a warning needs the current editing lease, does not change the draft revision, and does not affect approval.

**Migration:** `supabase/migrations/20270102080000_attention_acknowledgements.sql` adds one column and one lease-protected function, and stops model-written gaps on unrecognised fields from blocking submission.

| Check | Result | Provider |
|---|---|---|
| All `tests/unit/*.test.ts` | Passed: 97/97 | Mock |
| `tests/integration/attention-acknowledgements.mjs`, `optional-supporting-documents.mjs` (rolled back) | Passed | None |
| Real draft editor in headless Chrome with stubbed network: navigation, highlight, keep, remount, content change | Passed | None |
| Typecheck, lint, production build | Passed; lint has 7 existing warnings | Not applicable |
| Signed-in walkthrough of the hosted site, live Generate, live email | Not run | Not applicable |

## Prompt injection safeguards — 2027-01-02

**Findings:** Price, timeline and terms were already rendered by the application, model output was schema-restricted, and the model had no tools. The narrative was weaker: section regeneration accepted any amount found in a document, percentages and discounts were not checked, full generation only raised a dismissible advisory, and extraction could use prices and discounts from a document containing AI-directed text.

**Implemented:** One check for AI-directed text and one check for unsupported prices, discounts and payment shares are shared by full generation, section regeneration, commercial extraction, the attention panel and the submission route. Documents and general intake fields can never authorise a price or discount. Unsupported financial claims cannot be kept and block submission through the application route. Hidden characters are removed before use, and the provider prompt labels supplied content as untrusted.

**Limits:** Pattern checks cannot recognise every phrasing. A plain false price in a document, with no saved price and no AI-directed text, still looks like a normal quotation, so independent review remains the final safeguard.

**Migration:** None.

| Check | Result | Provider |
|---|---|---|
| All `tests/unit/*.test.ts`, including `prompt-injection.test.ts` | Passed: 106/106 | Mock, including a fixture that obeys injected text |
| Repository fixture documents checked for false positives | None flagged; two intentionally unreadable files skipped | None |
| Typecheck, lint, production build | Passed; lint has 7 existing warnings | Not applicable |
| Real Claude resistance to injected text, hosted proposals, database suites | Not run | Not applicable |

## In-app confirmation dialogs — 2027-01-02

**Implemented:** All seven native `confirm()` prompts (there were no `alert()` or `prompt()` calls) now use one shared dialog built on the existing `AppDialog`, with plain wording and named actions. Cancel has initial focus; Escape, the close button and the backdrop cancel. Autosave waits while a question is open, and file removal rechecks editing access after the answer, because an in-app dialog does not pause the page as a native one did.

**Kept:** The browser's own "leave site?" warning when closing or reloading a tab with unsaved changes. Browsers do not allow it to be replaced.

**Migration:** None.

| Check | Result | Provider |
|---|---|---|
| All `tests/unit/*.test.ts`, including `confirm-dialog.test.ts` | Passed: 108/108 | Mock |
| Real components in headless Chrome, desktop and 500px widths, stubbed network | Passed: 29/29 at each width | None |
| Signed-in walkthrough of the hosted site | Not run | Not applicable |

## Section review drafts — 2027-01-02

**Root cause:** The section list was navigation only. Its indicators were fixed at "Not reviewed", and the only "Request changes" action recorded the final decision for the whole proposal and notified the author. The author's review panel also did not display the feedback.

**Implemented:** The assigned reviewer accepts or requests changes per section, with feedback stored against that section. These are private drafts that survive reloads. The list shows each decision and a progress bar shows the total. "Submit feedback", "Approve proposal" and "Reject proposal" remain the only actions that finalise the review and notify the author. Section decisions are then copied into the append-only decision record, the audit event and version history, and the author sees the feedback by section.

**Rules:** Approval is refused, also in the database, while any section has requested changes. Sections that were not reviewed do not block feedback or rejection; the confirmation states how many there are. Approval needs all ten accepted (see the next entry). If there is no overall feedback, the recorded reason and the email name the sections that need changes. A replacement reviewer starts without the earlier reviewer's drafts.

**Migration:** `supabase/migrations/20270102090000_section_review_drafts.sql` adds one table, one column and one function, and extends three existing functions. Apply before deploying this code.

| Check | Result | Provider |
|---|---|---|
| All `tests/unit/*.test.ts`, including `section-review.test.ts` | Passed: 112/112 | Mock |
| `tests/integration/section-review-drafts.mjs` (rolled back): permissions, draft privacy, reassignment, stale hash, replay, append-only record, audit, new version | Passed | None |
| `attention-acknowledgements`, `optional-supporting-documents`, `client-assignment`, `duplicate-proposal`, `workflow-notifications`, `workspace-operation-budget` integration tests on the local stack | Passed | None |
| Signed-in reviewer and author walkthrough of the production build in headless Chrome, local stack, email disabled | Passed; 480px layout also checked | None |
| Typecheck, lint, production build | Passed; lint has 7 existing warnings | Not applicable |
| Disposable Phase 3–5 replay suites, hosted site, live email | Not run | Not applicable |

## Revision and resubmission after requested changes — 2027-01-02

**Implemented:** In a revision, the existing three-column editor shows Accepted, Changes requested, Addressed and Pending sections with counts. The right column shows the selected section's feedback, reviewer and status, with "Use feedback in AI chat" (fills the input only), "Mark as addressed", "Reopen request" and a link to the next outstanding request. Sources are collapsible. The reviewer sees the earlier feedback and the earlier text beside the revised section.

**Rules, enforced in the database:** A request can be addressed only after the saved section differs from the reviewed version; returning to the old text opens it again. Open requests block resubmission. Acceptance carries forward while a section's text, and for Investment and Terms the commercial record, is unchanged. Requested, changed and previously unreviewed sections need a fresh review. Approval needs all ten sections accepted. Carried acceptance is derived by comparing the two saved versions, and the final decision records it. Feedback given before section reviews existed has no section requests and does not block resubmission.

**Defects found and fixed:** A revision could not be started, nor a decision recorded, from the proposal page because the snapshot hash was passed in the raw database format. Saving any intake detail in a revision could drop reviewed Terms conditions that came from documents attached to the earlier version. A timeline changed in a revision was not refreshed while pricing was unconfirmed, and the editor kept showing the old version.

**Migration:** `supabase/migrations/20270102100000_revision_change_requests.sql` adds one table and three functions, and extends four existing functions. Both migrations were applied to hosted production on 2027-01-02 with owner authorization; local and remote histories match, and the proposal already in review kept its snapshot hash.

| Check | Result | Provider |
|---|---|---|
| All `tests/unit/*.test.ts` | Passed: 115/115 | Mock |
| `revision-change-requests.mjs`, `section-review-drafts.mjs` and six related integration suites on the local stack | Passed | None |
| Signed-in browser walkthrough of the production build: request changes, revise, address, reopen, resubmit, re-review, approve; one notification per decision or resubmission | Passed. The AI reply was a saved synthetic section version, not a generation | None; email disabled |
| Typecheck, lint, production build | Passed; lint has 7 existing warnings | Not applicable |
| Historical Phase 3–5 replay suites (pinned to earlier schemas), live generation, live email | Not run | Not applicable |

## Proposal delivery: email, PDF download and naming — 2027-01-02

**Root causes, from production logs and read-only production data:**

- *False status error:* a PDF is linked to its export while still `reserved`. The delivery panel asked for delivery details in that moment, got a 404, and never cleared the message although every later request succeeded.
- *Download:* the first "Download PDF" button only queued an export and never downloaded the file. PDF and email jobs were also not dispatched immediately, so they waited for the one-minute schedule.
- *Email missing:* sending needed a recipient and message confirmed in the draft. That step defaults to "export only", so the approved version had no frozen recipient although it had a client email.
- *Salesperson name:* the approval snapshot preferred the owner's profile name over the name entered during intake.

**Implemented:** One delivery panel with Download PDF, Send proposal by email and a collapsible Record external delivery. Download prepares the PDF if needed, then saves it after checking that it is a PDF. The sender sees the recipient, subject, message and attachment name and confirms the address. Downloads and attachments share one filename, for example `Kora Pantry Ltd - Logistics and Delivery Optimisation Proposal - V2.pdf`. New submissions freeze the intake salesperson name.

**Recipient rule (owner-requested change):** a recipient and message frozen at approval always win. Otherwise the client email saved on the same version is used with the standard message. That field is immutable after submission, the sender cannot edit it, and the audit record names its source. Permissions, the one-send-per-version index, hash checks and history are unchanged.

**Migration:** `supabase/migrations/20270102110000_proposal_delivery_recipient_and_names.sql` adds one private function and extends five functions. `supabase/migrations/20270102120000_revision_client_email.sql` follows it: starting a revision dropped the client email from the version's client details, so version 2 and later had no recipient. Revisions now keep it, and the same version's intake email is the fallback. Neither migration changes existing rows. Both were applied to hosted production on 2027-01-02 with owner authorization.

| Check | Result | Provider |
|---|---|---|
| All `tests/unit/*.test.ts`, including `proposal-delivery-workflow.test.ts` | Passed: 120/120 | Mock |
| `tests/integration/proposal-delivery.mjs` (rolled back): reserved PDF, permissions, recipient rules, duplicate sends, worker claims, history, unchanged snapshot | Passed | None |
| Production build on the local stack in headless Chrome: prepare and download, SHA-256 and size match, salesperson name in the PDF, email preview and send, double click, duplicate refusal, external record | Passed | Mock; no email sent |
| Live email to a client, live generation, historical Phase 3–5 replay suites | Not run | Not applicable |

## Default PDF design — 2027-01-02

**Implemented:** New exports follow the owner's reference design: a cover with shades of the workspace brand colour, a two-column layout, key figures, ruled investment and payment tables, and a footer with client, version and page number. Brand name and colour come from the frozen approval snapshot, which takes them from Workspace Settings at submission.

- *Content:* approved wording and canonical prices are printed in full. Key figures are read by fixed rules from approved statements in the executive summary and timeline; fewer than two means none are shown. No AI is used.
- *Pagination:* headings stay with their text, price tables up to about half a page stay whole, and longer ones repeat their header. Continued sections are labelled.
- *Integrity:* the snapshot hash no longer appears in the PDF or its properties. It is still checked before rendering and stored with the artifact, alongside the PDF-byte hash.

**Migration:** `supabase/migrations/20270102130000_proposal_pdf_template_2.sql` records new exports as renderer `template-2`. A version that already has a finished PDF keeps that exact file. No rows change. Deploy the code first, because the earlier worker rejects `template-2` paths.

| Check | Result | Provider |
|---|---|---|
| All unit tests, including exact wording, margins, overlap, long tables, key figures and default colour | Passed: 133/133 | Mock |
| `tests/integration/proposal-delivery.mjs` (rolled back), including reuse of an earlier finished PDF | Passed | None |
| Production build in headless Chrome on the local stack: prepare, download, hash match, email preview and send, duplicate refusal, external record | Passed | Mock email |
| Visual comparison with the reference: short, 10-page, light-colour and non-Latin-character samples | Passed | None |
| Live email, live generation, historical Phase 3–5 replay suites | Not run | Not applicable |

## Reviewer assignment fix — 2027-01-02

**Root cause:** the submission panel preselected the first eligible reviewer, sorted by name, whenever it had no selection. It held the selection in its own state, so leaving the Review tab, reloading or starting a revision reset it, and the Owner was first in the list. Production audit records show all three affected submissions reached the server with the Owner's ID. The database, notifications, Approvals queue and permissions then followed that ID correctly.

**Implemented:** there is no default reviewer. The choice survives tab changes, and a revision starts with the reviewer last assigned to the proposal. Assignments made before 2027-01-02 13:00 UTC are not carried forward, because they may have been defaulted. After a reload of a first version the author must choose again. An ineligible reviewer gives a specific error and nothing is submitted. The reassignment form no longer preselects anyone either.

**Migration:** none. No existing proposal or assignment was changed.

| Check | Result | Provider |
|---|---|---|
| All unit tests, including `reviewer-selection.test.ts` | Passed: 137/137 | Mock |
| `tests/integration/reviewer-assignment.mjs` (rolled back): separate Owner, Manager and Sales Rep accounts; storage, audit, notification, queue, permissions, resubmission, history and PDF approver | Passed | None |
| Four related integration suites | Passed | None |
| Production build on the local stack in headless Chrome: tab change, deactivated reviewer, submission and resubmission to the Manager | Passed; one earlier run timed out on a local stall that did not recur | None; email disabled |
| Typecheck, lint, production build | Passed; lint has 7 existing warnings | Not applicable |
| Live submission in production, live email, live generation | Not run | Not applicable |
