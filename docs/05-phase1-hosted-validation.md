# Phase 1 hosted validation

Status: Phase 1 hosted identity, tenancy, email recovery, logout and new-password sign-in validation passed.

## Hosted migration application and catalog verification

Atim explicitly approved the sole pending migration. Immediately before application, remote history showed local `20261229100000` absent remotely, and the dry run listed only `20261229100000_phase1_identity_tenancy.sql`. Applied with `supabase db push --remote=aqzcckdcstatiqhqqdmp --yes`; CLI reported one migration applied to `proposal-platform` / `aqzcckdcstatiqhqqdmp` production. No seeds or custom roles were applied.

Then verified hosted migration history with `supabase migration list --remote=aqzcckdcstatiqhqqdmp`: local and remote both show `20261229100000`.

Ran the single-statement read-only audit in `scripts/phase1-remote-audit.sql` using `supabase db query --remote=aqzcckdcstatiqhqqdmp --read-only --file ...`. Results:

- All six Phase 1 tables exist and have RLS enabled: profiles, organizations, memberships, organization_settings, invitations and audit_events. `FORCE ROW LEVEL SECURITY` is false; application roles do not own the tables, direct client writes are ungranted, and the security-definer RPCs perform their own actor/tenant/role guards.
- Five public SELECT policies were present: profile visibility, active-organization reads, own/admin membership reads, member settings reads, and owner/admin audit reads. Invitations have no direct policy and no direct table grant, so RLS default-denies direct access.
- `anon` has no SELECT/INSERT privilege on any of the six tables. `authenticated` has SELECT on profiles, organizations, memberships, settings and audit, but no INSERT/UPDATE/DELETE; invitations have no direct authenticated privileges.
- All eight guarded public RPCs are executable by `authenticated` and not `anon`. The Auth trigger function is executable by neither client role. `private.current_role` and `private.current_verified_user_id` are not executable by either client role. The three RLS helper functions remain executable by authenticated for policy evaluation, and the private schema is not in exposed Data API schemas.
- Enum USAGE is false for `anon` and true for `authenticated` on both membership types. Both expected Auth triggers exist and are enabled.

The first catalog-audit invocation had PowerShell/CLI argument ordering wrong; it targeted local and returned a SQL syntax error. It was read-only and changed nothing. Re-running with a SQL file and flags before the positional argument produced the hosted results above. No credentials were printed or stored.

## Intended target

- Intended project name: `proposal-platform` (provided by Atim).
- Intended project ref: `aqzcckdcstatiqhqqdmp` (provided by Atim).
- The `NEXT_PUBLIC_SUPABASE_URL` host in `.env.local` was compared in memory and matches `aqzcckdcstatiqhqqdmp.supabase.co`. No URL/key values were printed.
- `supabase projects list --output json` confirmed the exact name/ref, `proposal-platform` / `aqzcckdcstatiqhqqdmp`, region `eu-west-1`, status `ACTIVE_HEALTHY`.
- The host in `.env.local` also matched the supplied ref. No URL/key/password values were printed.

## Migration review

Migration reviewed: `supabase/migrations/20261229100000_phase1_identity_tenancy.sql`.

| Area | Finding |
| --- | --- |
| Destructive SQL | No `DROP`, `TRUNCATE`, table-wide `DELETE`, or destructive schema replacement found. It creates two enums, six tables, indexes, functions, policies and Auth triggers; it adds profiles for existing Auth users. If named objects already exist, the plain `CREATE` statements fail rather than replace them. |
| Existing data effects | The profile backfill inserts Auth users into the new `profiles` table and preserves non-empty names. It does not update existing organizations or business records. The email-update trigger keeps profile email aligned after Auth changes. |
| RLS coverage | RLS is enabled on `profiles`, `organizations`, `memberships`, `organization_settings`, `invitations`, and `audit_events`. Authenticated table grants are SELECT-only for readable tables; invitations have no direct table grant. Direct INSERT/UPDATE/DELETE paths are denied. Tenant reads use active membership and role checks. |
| Function execution | Public RPC execution is revoked from `PUBLIC` and `anon`, then granted to `authenticated` for the narrow operations. The Auth trigger function is not executable by client roles. `current_verified_user_id` and `current_role` are not executable by `authenticated`. Three helpers (`is_active_member`, `can_manage_org`, `can_read_profile`) retain authenticated execution because RLS policies call them; `private` is not an exposed PostgREST schema. Enum usage is explicitly restricted to authenticated/service roles. |
| Definer safety | Security-definer functions set an empty `search_path`, qualify object names, derive the actor from Supabase Auth, and check verified email and current membership/role inside the database operation. The server app does not use the service-role secret. |
| Tenant isolation | Membership, invitations and audit rows are organization-scoped. RLS hides unrelated organizations and member rows. Invitation reads/writes go through guarded RPCs. The local synthetic-account suite verifies cross-tenant reads and direct writes are denied. |
| Escalation and owner invariants | Invitations cannot grant owner. General role updates cannot grant owner; ownership transfer is a separate owner-only RPC. Admins cannot change owners. Deactivation of the last active owner fails. Organization-first locking serializes invitation lifecycle and membership/ownership changes. |
| Invitation controls | Token hashes only are stored. Acceptance requires a verified account whose Auth email exactly matches, and checks expiry/revocation/acceptance under locks. Replays, revoked links and duplicate active-member invitations are denied. Tokens are not put in audit metadata. |
| Audit | Client roles have SELECT-only access, with RLS limited to owner/admin. Writes occur inside guarded security-definer operations. Direct client updates/deletes are not granted. |
| Remaining abuse control | Supabase Auth has provider rate limits, but the migration has no application-level rate limiter for repeated organization creation or invitation RPCs. Invitation creation does not send email today, which limits immediate mail abuse; add a durable limit before enabling automated invitation delivery or broad public signup. |

## Validation already performed

- Local migration reset applied the current SQL successfully to `proposal-platform-phase1-local`; this is not hosted evidence.
- `npm.cmd run test:phase1` passed after the review fixes, using independent verified synthetic users, local Mailpit, and separate organizations.
- A local, read-only privilege query confirmed `anon` cannot execute the checked public RPCs; authenticated can execute the guarded RPCs; authenticated cannot execute `private.current_role` or `private.current_verified_user_id`.
- No application credentials or database password were read or printed during the review.

## Remote checks and dry-run result

After Atim confirmed CLI authentication, the local workspace was linked with `supabase link --project-ref aqzcckdcstatiqhqqdmp` and without `--skip-pooler`; this selected the default pooler path and wrote only local CLI link metadata. Supabase CLI announced its temporary login-role initialization; no database password was needed or entered. The following migration commands were explicit:

1. `supabase migration list --remote=aqzcckdcstatiqhqqdmp` — passed. `20261229100000` is present locally and absent remotely.
2. `supabase db push --remote=aqzcckdcstatiqhqqdmp --dry-run` — passed as a dry run. CLI output: `Would push these migrations: 20261229100000_phase1_identity_tenancy.sql`; `dryRun: true`; `upToDate: false`.

No migration SQL was applied. The Supabase CLI's documented `db push --dry-run` and `migration list` commands were used over the session-mode pooler on port 5432. [Session pooler docs](https://supabase.com/docs/guides/database/connecting-to-postgres), [CLI dry-run reference](https://supabase.com/docs/reference/cli/introduction), [migration list reference](https://supabase.com/docs/reference/cli/supabase-migration-list).

The prior IPv6 blocker is resolved. The CLI account session supplied a temporary login role, so there was no need to enter a database password. If a future CLI session requires one, enter it only in a local masked prompt or the OS credential manager; never paste it into chat or write it to a project file.

The final preflight commands and exact results were:

```powershell
supabase projects list
supabase migration list --remote=aqzcckdcstatiqhqqdmp
supabase db push --remote=aqzcckdcstatiqhqqdmp --dry-run
```

At the dry-run stage no migration was applied. Atim later explicitly approved the exact SQL file, and the single approved migration was applied as documented above.

## Hosted account and email testing — current state

Use only controlled, Atim-owned test inboxes and synthetic identities. Keep email confirmation enabled. Atim supplied one controlled inbox. Five independent hosted signups were requested with run ID `202612291240-bfd2d9` and distinct owner/admin/manager/salesperson/outsider aliases. Random test passwords were held only in the running test process and were not printed or written to disk.

The first Node Auth request attempt returned a no-response network error before the IPv4-first correction. The harness was then run with DNS result order set to IPv4-first and all five signup requests succeeded. The first attempt's server-side outcome cannot be established; any account it may have created was unconfirmed and is not used by the successful run.

All five confirmation emails were received and manually confirmed by Atim; the hosted Auth API then allowed sign-in for owner, admin, manager, salesperson, and outsider. The hosted tenant/role suite passed for run `202612291240-bfd2d9`. It verified separate organizations, foreign organization invisibility, direct org INSERT/UPDATE denial, foreign team RPC denial, valid invite acceptance and replay denial, manager/salesperson permission denial, admin owner-assignment/transfer denial, last-owner denial, exact-email mismatch, invitation revoke, deactivation isolation, and reactivation. The run created two hosted synthetic organizations and memberships, which remain for review. Their generated random passwords existed only in RAM and were not retained; future account access needs password recovery.

Password recovery was first requested once for the owner alias through a non-browser HTTP call to `/api/auth/recover`; the app returned HTTP 202 and the controlled inbox received it. Opening that message led to `A verified recovery session is required.` The request was made outside the browser, so its PKCE verifier cookie was not retained by the browser used to open the email. The callback also ignored `exchangeCodeForSession` errors and redirected to the reset form, hiding the failed exchange. The callback now requires a successful code exchange and a server-verified, confirmed user; missing/invalid codes redirect to a clear invalid-link state. The reset form explains that the request and email link must use the same browser. Typecheck, lint, production build and callback smoke checks pass after the change. The fresh request was initiated from the same browser that opened the link. Browser automation was unavailable for the retest; Atim reported that a fresh recovery email arrived, the password reset completed, and the authenticated owner workspace opened successfully.

1. Hosted project identity and exact migration application: passed; no further hosted migration is pending.
2. Five hosted aliases were confirmed through one controlled inbox; the signup harness observed no session before verification and successful sign-in after verification.
3. Separate organizations, direct RLS denial, tenant-scoped RPCs, permission checks, invite acceptance/replay/revocation/email binding and last-owner protection: passed in the hosted synthetic suite.
4. Initial hosted recovery delivery: email arrived; link reached the app but reset failed because the request originated outside a browser and its PKCE verifier cookie was unavailable. Callback error handling is fixed and locally validated.
5. Password recovery and account continuity: passed. Atim confirmed recovery email arrival, successful password update, successful logout, protected workspace denial after logout, and successful sign-in with the new password restoring the existing owner workspace.
6. Capture sanitized results only—no JWTs, tokens, SMTP credentials, raw links, inbox contents or real personal data. No Claude or deployment tests are part of this phase.

## Recovery diagnosis and corrective change

The Supabase SSR client uses PKCE. `resetPasswordForEmail` creates a verifier and stores it in an HTTP-only cookie returned by the same-origin `/api/auth/recover` response. The earlier test called that endpoint with a command-line HTTP client, then opened the email in a browser that had never received that cookie. Supabase therefore could not exchange the one-time recovery code for a browser session. The app previously ignored that exchange error, sent the user to the password form, and the password endpoint correctly rejected the request because `getUser()` found no confirmed session. No email-template defect was observed in the content supplied for the hosted template: it links `{{ .ConfirmationURL }}`, and the app's recovery request uses `/auth/callback?next=/reset-password`. Hosted template settings cannot be read back through the available CLI read-only database commands; the dashboard value itself was not inspected.

The callback now checks the code exchange result, calls `getUser()` before redirecting, signs out an unconfirmed result, and sends missing/failed recovery links to a visible expired/invalid-link message. The password endpoint's existing verified-user requirement remains unchanged. The reset page tells the user to request and open the email in the same browser. Local `npm.cmd run lint`, `npm.cmd run typecheck`, and `npm.cmd run build` passed. A local GET without a code returned 307 to `/reset-password?error=invalid-link`; `/reset-password` returned HTTP 200. Atim subsequently reported that the fresh hosted recovery email arrived, the reset form succeeded, and the owner workspace opened in the authenticated session. The later manual logout test cleared access, denied protected workspace access, and the new password restored the existing owner workspace.


## Logout verification and Phase 1 completion

The Sign out control is a native HTML form (`POST`, URL-encoded empty body). The shared auth handler previously tried to parse JSON before dispatching the `logout` action, causing `Invalid request.` before Supabase was called. The handler now branches before JSON parsing, requires an explicit same-origin `Origin`, calls `supabase.auth.signOut()`, and returns a no-store `303` redirect to `/login` only on success. Cross-origin and missing-Origin logout requests are denied. Supabase session-cookie mutations continue through the SSR cookie adapter.

Local validation passed: lint, typecheck, production build, an empty same-origin form POST returning `303 /login`, a cross-origin POST returning `403`, and an unauthenticated `/workspaces` request returning `307 /login`. Atim then manually confirmed the authenticated flow: Sign out redirected to login, protected workspace access was denied after logout, and signing in with the new password restored access to the existing owner workspace. Phase 1 hosted validation is complete. No further hosted migration was applied.