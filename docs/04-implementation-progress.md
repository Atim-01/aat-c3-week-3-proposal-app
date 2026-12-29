# Implementation progress

Owner: Atim Edubio · Working branch: `main` · Provider in local/test: mock · Updated: 2026-12-29 · Phase 1 complete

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

**Next step:** Phase 1 is implemented and locally validated. Phase 2 has not started.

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
| Phase 2/E15–E24 | Not run | Proposal draft, edit leases, concurrency and recovery are out of scope at this boundary. |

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
| T01–T07 | Not run | No implemented workflow yet. T01 and T04 require explicitly authorized, capped real Claude evidence before release. |
| E01–E07 | Not run | No implemented workflow yet. |
| E08–E14 | Not run | No implemented workflow yet. |
| E15–E20 | Not run | Requires real PostgreSQL/RLS and independent authenticated sessions. |
| E21–E24 | Not run | Requires lease/clock and browser recovery implementation. |


**Logout diagnosis/fix and actual result:** the native Sign out form submits an empty URL-encoded `POST`, but the shared auth route attempted JSON parsing before dispatching the `logout` action. It now checks the same-origin `Origin`, handles logout before JSON parsing, calls `supabase.auth.signOut()`, and returns a no-store `303` to `/login` only on success. Cross-origin requests return `403`; missing-Origin requests are denied. Local lint, typecheck, build and HTTP smoke checks passed. Atim manually confirmed the authenticated session was cleared, `/workspaces` was denied after logout, and the new password restored access to the existing owner workspace. Phase 1 is complete and this work stops before Phase 2.