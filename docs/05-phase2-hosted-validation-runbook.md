# Phase 2 hosted validation runbook

Target: `proposal-platform` (`aqzcckdcstatiqhqqdmp`).

The SQL file [hosted-phase2-readonly-diagnostic.sql](../tests/integration/hosted-phase2-readonly-diagnostic.sql) contains SELECT-only catalog checks for migration history, the Phase 2 schema, RLS, RPC permissions, lease-table privacy, Storage bucket/policies, and Phase 1 schema/permissions. Run each statement separately in the Supabase Dashboard SQL Editor while the dashboard identifies the target project above. Record the returned rows without editing the query results. Expected results are stated above each query.

## Minimal authenticated smoke checks

Run only with already-authorized, verified synthetic accounts. Use two accounts that belong to separate synthetic workspaces and a harmless synthetic client/proposal title. Do not invite a real address, send email, invoke generation, or use production client data.

1. Sign in as synthetic user A and synthetic user B. Confirm both reach only their own workspace and the expected membership role is shown. This covers the existing Phase 1 authentication and authorization path.
2. As A, create one clearly labeled synthetic client and draft. Open the editor, acquire the edit lease, make a harmless field change, wait for the saved state, and reopen the draft to confirm the revision persisted.
3. In B's separate tenant, attempt to open A's proposal using a copied URL/ID. The UI/API must deny access without revealing proposal details. Confirm B cannot save or acquire a lease for it.
4. In a second browser tab signed in as A, open A's draft. It must be read-only while the first tab owns the lease. Use the existing explicit takeover flow only if needed for the check; the original tab must then be denied stale saves.
5. As A in the current lease-owning tab, upload a tiny synthetic `.txt` file containing no personal data. Confirm it is private, downloadable by an authorized workspace member according to the UI's access rules, and unavailable to B in the other tenant. Remove it through the application and confirm its record/object lifecycle completes.
6. Archive the synthetic client/proposal using the application controls if desired. Do not directly delete rows or change existing accounts. Record pass/fail and any sanitized request IDs only.

If no authenticated hosted app URL or existing synthetic sessions are available, stop after the read-only SQL checks and report the browser checks as blocked. Do not create hosted accounts or deploy an app as part of this runbook.
