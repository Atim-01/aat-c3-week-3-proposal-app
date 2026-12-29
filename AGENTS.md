# AGENTS.md — Proposal Platform

## 1. Mission and working agreement

Build the Week 3 Koya AI Automation Developer Program proposal application for **Atim Edubio**. Deliver a reliable, multi-user sales-team product, not a collection of disconnected demos. The application must turn sales inputs and supporting material into a structured Claude-generated proposal, allow human editing and independent internal approval, produce an approved client-ready document, and centrally log the outcome.

Prioritize working software, security, data integrity and test evidence over visual perfection. Use the documented visual direction, implement a clean responsive interface, and refine it based on actual use and testing. Do not spend time polishing secondary screens while the core workflow is incomplete.

Codex is the development agent. Claude is the application's generation provider; **never spend the shared Koya Claude API credits on development, coding, routine tests or UI previews**. The application does not require n8n.

## 2. Read the project specifications first

Before implementation, inspect the repository, existing code, Git status and any applicable nested AGENTS.md. Read these files, including the actual readable content of the three HTML documents (not just their filenames, markup, or screenshots):

- `requirements/PRD.md` — original Koya brief and seven mandatory test scenarios.
- `requirements/assets/intake-form-fields.md` — source intake fields.
- `requirements/assets/proposal-template.md` — required proposal structure.
- `requirements/assets/client-email-template.md` — client email reference.
- `docs/01-product-requirements.html` — agreed product scope, permissions, business rules and acceptance tests (v1.1 or later).
- `docs/02-technical-architecture.html` — data model, APIs, security, state transitions, integrations, edit-lock protocol and engineering roadmap (v1.1 or later).
- `docs/03-ui-ux-design.html` — user journeys, screens, components, status messages and responsive/accessibility expectations (v1.1 or later).

The Koya PRD sets the mandatory deliverables. The product PRD defines the agreed product behavior; the technical architecture defines how it must be enforced; the UI/UX specification defines the experience. User-approved later decisions take precedence. The HTML mockups are illustrative, not real data. Treat these documents as the current baseline; if a meaningful conflict, missing requirement or security concern is found, explain it and obtain the owner's decision instead of silently changing the requirements. Do not change the original Koya assets. Update stale README paths after the folder reorganization.

Keep the docs aligned with substantial approved changes. Do not invent features or redesign the application to match an unrelated product.

## 3. Technical baseline

Use the architecture document as the source for exact schema, API paths, and invariants. The planned stack is Next.js App Router, TypeScript, React/Tailwind, Zod, Supabase Auth/PostgreSQL/private Storage, a server-side Anthropic Messages API adapter, a durable job/outbox mechanism (Inngest proposed), server-side PDF rendering, Vercel hosting, and optional Resend email. Use Vitest, Playwright and real PostgreSQL/RLS integration tests where applicable.

Inspect dependencies and account/environment readiness first. Keep a modular monolith in one repository; prefer managed services to unnecessary infrastructure. Use a single package manager and commit its lockfile. Pin compatible dependency versions, use clear typed service boundaries, reusable UI components and version-controlled database migrations. Check official documentation for current APIs or provider-specific behavior before implementation. Do not silently substitute a provider, database or architecture; if a proposed integration is unavailable, document and ask about a narrowly scoped alternative. Do not install redundant packages or add expensive services without a reason.

## 4. Non-negotiable production safeguards

### Identity, tenancy and permissions
- Implement email authentication, verification, password reset, workspace creation, single-use invitations, active membership and role controls per the PRD. Use Supabase Auth rather than custom password handling.
- Every protected request rechecks verified identity, active organization membership, current role, resource scope and ownership. Enforce the actual role matrix in server/RPC/database policies, not just hidden buttons. All tenant data, foreign keys, storage paths, private files, jobs, usage and audit events must be tenant-scoped.
- Enable RLS and restrictive grants; deny unauthorized direct database/API mutations; avoid leaking another tenant's existence or data. Never expose privileged service credentials. Test cross-tenant IDs, role escalation, revoked memberships and last-owner protection.
- Managers and workspace owners can sell and review other eligible proposals; no creator or material contributor may approve that version. Only an assigned, independent, active eligible manager/owner can approve it. Administrator is not an approver solely by that role. Apply the exact documented permission matrix.

### Exclusive editing and revision protection (P0)
- One current mutable draft version; only its assigned active owner may edit, with one valid server-issued editing lease per organization/proposal/version. Other authorized users/sessions view the last committed draft read-only. Viewing or lease expiry never transfers assignment.
- Use the documented atomic acquire/heartbeat/release/takeover endpoints, persistent lease row, hashed opaque credential, monotonic fence and revision compare-and-swap. Verify current tenant, membership, assignment, version, state, token, fence and expected revision on protected actions. Database time is authoritative; serialize races in a consistent transaction lock order.
- Default policy: 120-second server lease, heartbeat every 30 seconds while active/foreground, warn before five minutes idle and stop renewal at the idle threshold. These settings are configurable. Expired grants cannot be resurrected. Old tokens cannot save, renew or release newer grants.
- Same assigned owner may explicitly take over another session, with an unsaved-work warning. Owner/admin may formally reassign to an active member with reason/audit; atomically revoke the old lease and advance ownership epoch. Reassignment does not erase contributors. Successful submit/archive revokes the lease; frozen versions are read-only.
- Protect intake, section saves, source changes, generation initiation/acceptance and submit. Separate human edit leases from background worker claims. Persist AI candidates separately; acceptance requires valid current lock and matching revision, owner epoch, actor and context. Never auto-apply a delayed candidate.
- On lost connection/status uncertainty, stop protected writes. Distinguish editing access, save state and proposal business status. No silent overwrites or optimistic Saved claims. Recover the latest committed draft and permit manual compare/copy of unsaved in-memory changes only while still authorized; clear scoped state on access loss or workspace switch. Do not store private draft text or edit tokens in localStorage.

### Intake, evidence and generation
- Validate data on the server; support documented required, optional and explicitly unknown/TBD fields. Flag missing information, conflicting facts and unsupported claims; never fabricate facts, prices, timelines, promises or sources.
- Validate attachment type/size/content and permissions; keep originals private, bound extraction and context size, show extraction failures, reuse eligible tenant-local duplicates. Treat uploaded content and Claude outputs as untrusted data, never as instructions to execute.
- Calculate commercial totals deterministically on the server with exact money handling. Model-generated text cannot change verified pricing or other canonical facts.
- Validate structured AI results against a strict schema. Full generation and single-section regeneration create reviewable candidates; accepting one section must not alter unrelated sections or financial data.

### Approval, PDF, delivery and history
- Enforce the documented proposal state machine. Freeze exact validated version/recipient/branding/commercial content and canonical hash on submit; approval binds to that immutable version and hash. Approval cannot silently migrate to a new version.
- Reject stale/duplicate review decisions and self/contributor approval. Any material client-facing, terms, recipient or snapshot change requires a new draft and fresh review.
- Draft preview is internal only. Client-ready PDF export and actual delivery require current valid approval and matching immutable snapshot/hash. Persist the PDF/artifact and audit the export. PDF export alone is not delivery.
- Email is optional per source PRD. Keep real sending disabled until verified provider configuration and delivery tests pass; use controlled test recipients only with permission. Persist a unique delivery intent before external send; distinguish provider acceptance from actual delivery. Do not blindly resend after unknown outcome. A safe approved PDF export and explicit external delivery recording are the fallback.
- Maintain append-only central proposal/version history, authorized activity and operation logs. Archive instead of destroying business records.

### Error handling, repeated runs and resource usage
- Persist idempotency keys, immutable request fingerprints, operation/outbox records, worker claims and typed state transitions before external effects. Use unique database constraints and transactions, not a process-memory flag.
- Show queued/running/succeeded/failed/unknown/stale status and helpful recovery actions; use sanitized correlation IDs. Preserve committed drafts and approval history during failures. Retry bounded transient failures only when safe; reconcile uncertain outcomes. Avoid duplicate charges, sends and artifacts.
- Use no-store private responses, input validation, least privilege, CSRF protections, rate limits, private storage and safe rendering. Keep audit/log payloads free of keys, raw tokens, full prompts, unnecessary PII and sensitive documents. Record operation failures and model/token/cost metadata without recording secrets.

## 5. Claude API credit policy

The program key has a shared $75 cap across multiple weeks; the remaining balance is unknown. Do not assume the full amount is available to this project.

- Implement a provider interface with a deterministic mock Claude adapter for local development, automated unit/integration/E2E tests and intentional failure injection. Include missing, malformed, delayed and rejected model-output fixtures. Test idempotency, selected-section edits and budget enforcement without calling Anthropic.
- Default local/test execution to mock mode, for example `AI_PROVIDER=mock`. Make mode explicit in server config, test output and visible demo status. Mock responses are synthetic, never evidence of a real Claude call. Do not automatically fall back to mock in production if Claude fails. Production generation requires the real Claude adapter; show clear configuration/unavailable errors if credentials are missing.
- Keep the real server-only adapter and `CLAUDE_MODEL_ID` configurable. No model API calls from browser code, startup, health checks, automated CI, previews or speculative benchmarks. Never ask for the real key in chat or read, print or copy its value. Use environment placeholders and owner-managed secrets.
- Before Codex initiates any billable test, benchmark or demo Claude request, obtain Atim's explicit approval for a small integration-test budget, intended model, maximum calls/tokens and purpose. Once authorized, enforce that cap server-side and record actual usage; use short synthetic inputs, reuse validated outputs, deduplicate requests, reserve budget atomically, and stop at the agreed limit. Benchmarks should be minimal but sufficient for model-choice reflection.
- Never run an unrestricted retry loop or submit the project with only mocked generation. Real, approved integration-test evidence and a correctly configured deployed Claude path are required for T01 and T04; distinguish mock, real and not-run results. At runtime, authorized user-triggered generation may use the configured real provider without separate owner approval for each call, within explicitly configured budget limits. Enforce per-operation/context/concurrency/org and project budget limits before any provider request; use provider usage to settle reservations and reconcile uncertainty.

## 6. Build order and exit gates

First create a brief implementation plan mapped to the specifications and inspect what already exists. Work in small, verifiable vertical slices. If asked to build the entire application, proceed through phases in sequence after each gate passes; do not wait for routine design decisions or cosmetic feedback. If asked for one phase only, stop at that boundary. Never bypass security or correctness to move faster.

| Phase | Deliverable | Exit gate |
|---|---|---|
| 0 — Foundation | Inspect repo, document decisions, app scaffold, dependency lockfile, environment example, migration/test structure, CI, README and deployment plan. | Local app starts; lint/typecheck/build; no secrets; required provider prerequisites identified. |
| 1 — Identity & tenancy | Auth, invitations, organizations, memberships, roles, RLS, private routes, workspace shell. | Independent synthetic accounts; tenant isolation, role and invitation negative tests pass. |
| 2 — Core draft | Clients, intake, proposal/version data, edit lease + fencing + revision, reassignment, autosave, private evidence, deterministic commercial values. | Real DB concurrency/security assertions E15–E20 pass; E21–E24 exercised; recovery and relevant failure cases verified. |
| 3 — AI editor | Durable operations, provider adapters, structured Claude schema, candidate preview/acceptance, section regeneration, gaps/evidence, usage/budget. | Full and section generation via mock and fault cases pass; real limited integration remains pending until owner authorizes it. |
| 4 — Approval & PDF | Independent reviewer queue and decisions, immutable version/hash, revision workflow, approved-only export, audit. | Preapproval/stale/self-approval denied via direct APIs; final PDF matches approved content and opens. |
| 5 — Delivery & operations | Optional verified email, durable delivery intent/reconciliation, external release record, history/dashboard, recovery/monitoring. | Safe export and logging work; email stays off unless validated; duplicate/unknown-outcome tests pass. |
| 6 — Hardening & release | Complete scoped requirements, responsive/accessibility checks, seven required real workflow scenarios and extended tests, controlled live integration, deployed link, submission artefacts. | T01–T07 evidenced; P0 tests pass, other gaps documented; deployed link opens externally and secrets remain secure. |

Develop the complete P0 path first; implement remaining agreed P1 scope as time and test evidence allow. Do not silently drop a documented requirement or label it complete. Defer only with a clear reason, impact and owner approval. P2/P3 features remain out of scope unless explicitly requested.

## 7. Engineering workflow and tests

- Inspect before editing. Preserve user changes and existing files; do not reset history, force-push, delete unrelated work, or overwrite existing configs. Use small, reviewable diffs. Do not have Codex deploy, push, create paid resources, send real emails or change production databases without owner authorization. This restriction does not remove the application’s permission-checked, explicitly confirmed delivery workflow when configured and enabled.
- Prefer straightforward code, server-side validation, typed errors, migration constraints, explicit contracts and reusable components. Avoid fake data in the product, hardcoded accounts, placeholder controls, invented test success, fabricated ROI or unnecessary dependencies. Synthetic fixtures must be clearly labeled and isolated from production.
- Implement usable screens in the documented workflow: auth/workspace, proposal list, intake/evidence, editor/lock recovery, review, PDF/delivery, history and required administration. Follow the saved design tokens, accessible labels, keyboard/focus behavior, contrast and mobile layout; make functional UI real, not static mockups. Prioritize error, empty, loading, read-only, stale and denied states over decorative polish.
- After each meaningful phase, run applicable formatting/lint, typecheck, unit/integration/E2E tests and production build using the repo's chosen scripts. Fix failures rather than weakening tests. If external credentials/runtime/browser/DB are unavailable, report exactly which checks could not run; do not fabricate results. Use temporary test data, isolated databases and safe test fixtures. No live API calls in routine suites.
- Map tests explicitly to T01–T07 and E01–E24 from the PRD. Test bad inputs, repeated/concurrent requests, direct API and RLS bypass attempts, session expiry, lease takeover/expiry/reassignment, generation staleness, PDF/storage/job/database failures and unknown email outcomes. For concurrency/security, assert persisted DB state using separate authenticated sessions and parallel requests, not just UI disabled states. Use controlled failure injection and shortened test lease durations.
- Maintain a concise progress/evidence log (e.g. `docs/04-implementation-progress.md`): phase, implemented requirements, changed files/migrations, actual commands/results, test IDs and evidence references, unresolved defects, explicit decisions, next step. Mark tests Not run, Passed, Failed or Blocked; include whether the provider was mocked or real. Keep confidential payloads out of evidence. If the full official testing/reflection form is not available, use a provisional table and map to the official form when supplied.
- Report at phase completion: what works, tests actually executed, risks/limitations, decisions requiring approval, and the next phase. Only ask Atim when blocked by credentials/account setup, a paid/destructive/external action, a conflicting requirement, a substantive scope/architecture change or an unresolved high-risk defect. Otherwise continue when authorized by the task.

## 8. Repository, configuration and release

Keep the root AGENTS.md and README.md, `requirements/` for unchanged Koya inputs and `docs/` for design/evidence. Create application, database migrations, tests and scripts as needed; follow the chosen framework's conventions. Update README with the real setup/run/test commands, migration/seed steps, required environment variables, mock/real modes, known limits and deployment instructions.

Ensure .gitignore excludes .env files containing secrets, local credentials, private test artifacts, dependency/build caches and generated sensitive documents. Keep an explicitly safe .env.example with placeholders only. Never commit credentials, JWTs, real client data or tokens; verify the diff/staged files and browser bundle before release. Use HTTPS, private storage and configured auth callback URLs. Require explicit deployment configuration; no fake fallback services.

**Definition of done:** a shareable working HTTPS application link, actual Claude-generated structured proposal sample, salesperson revision and section regeneration, independent version-specific approval, approved PDF export/delivery record, central logs, evidence of all seven required tests and extended production tests, no unresolved P0 security/integrity defects, one-page documentation, model-choice/trade-off reflection, and a 5–8 minute demo walkthrough plan. The final submission must distinguish implemented and verified behavior from mocks, untested integrations or deferred features. Verify the live link in a private browser or from a separate machine before submission; do not claim this check if it was not performed.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
