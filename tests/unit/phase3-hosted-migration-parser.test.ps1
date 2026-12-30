$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\..\scripts\lib\parse-supabase-migration-history.ps1')

function Assert-Equal([string]$Name, [string[]]$Expected, [string[]]$Actual) {
  if (($Expected -join ',') -cne ($Actual -join ',')) {
    throw "$Name failed. Expected [$($Expected -join ',')], got [$($Actual -join ',')]."
  }
}

# Exact captured Supabase CLI terminal shape from the prior guarded hosted run:
# Markdown backticks around versions and whitespace in empty remote cells.
$phase2Terminal = @'
Target: project proposal-platform (aqzcckdcstatiqhqqdmp) · production
Skipping migration README.md... (file name must match pattern "<timestamp>_name.sql")

   Local            | Remote           | Time (UTC)
  ------------------|------------------|-----------------------
   `20261229100000` | `20261229100000` | `2026-12-29 10:00:00`
   `20261229140000` | `20261229140000` | `2026-12-29 14:00:00`
   `20261229150000` | ` `              | `2026-12-29 15:00:00`
   `20261229160000` | ` `              | `2026-12-29 16:00:00`
   `20261229170000` | ` `              | `2026-12-29 17:00:00`
   `20261229180000` | ` `              | `2026-12-29 18:00:00`
   `20261229190000` | ` `              | `2026-12-29 19:00:00`
   `20261229200000` | ` `              | `2026-12-29 20:00:00`
   `20261229210000` | ` `              | `2026-12-29 21:00:00`
'@ -split "`r?`n"
$phase2State = Get-SupabaseMigrationState -Lines $phase2Terminal
Assert-Equal 'Captured applied versions' @('20261229100000','20261229140000') $phase2State.Applied
Assert-Equal 'Captured pending versions' @('20261229150000','20261229160000','20261229170000','20261229180000','20261229190000','20261229200000','20261229210000') $phase2State.Pending

$phase3Terminal = @'
Target: project proposal-platform (aqzcckdcstatiqhqqdmp) · production
   Local            | Remote           | Time (UTC)
  ------------------|------------------|-----------------------
   `20261229100000` | `20261229100000` | `2026-12-29 10:00:00`
   `20261229140000` | `20261229140000` | `2026-12-29 14:00:00`
   `20261229150000` | `20261229150000` | `2026-12-29 15:00:00`
   `20261229160000` | `20261229160000` | `2026-12-29 16:00:00`
   `20261229170000` | `20261229170000` | `2026-12-29 17:00:00`
   `20261229180000` | `20261229180000` | `2026-12-29 18:00:00`
   `20261229190000` | `20261229190000` | `2026-12-29 19:00:00`
   `20261229200000` | `20261229200000` | `2026-12-29 20:00:00`
   `20261229210000` | `20261229210000` | `2026-12-29 21:00:00`
   `20261230220000` | ` `              | `2026-12-30 22:00:00`
   `20261230221000` | ` `              | `2026-12-30 22:10:00`
'@ -split "`r?`n"
$phase3State = Get-SupabaseMigrationState -Lines $phase3Terminal
Assert-Equal 'Phase 3 baseline' @('20261229100000','20261229140000','20261229150000','20261229160000','20261229170000','20261229180000','20261229190000','20261229200000','20261229210000') $phase3State.Applied
Assert-Equal 'Phase 3 pending' @('20261230220000','20261230221000') $phase3State.Pending

$dryRun = @('Would push the following migrations:', '  20261230220000_phase3_generation_operations.sql', '  20261230221000_phase3_generation_worker.sql')
Assert-Equal 'Dry-run pending list' @('20261230220000','20261230221000') @(Get-SupabasePendingMigrationVersions -Lines $dryRun)
Assert-Equal 'Up-to-date dry run' @() @(Get-SupabasePendingMigrationVersions -Lines @('Remote database is up to date.'))
$localJson = @(
  'Target: local stack (127.0.0.1:57142)',
  '{"migrations":[{"local":"20261229100000","remote":"20261229100000","time":"2026-12-29 10:00:00"},{"local":"20261230220000","remote":"20261230220000","time":"2026-12-30 22:00:00"}],"message":"Migrations listed","target":{"kind":"local","host":"127.0.0.1","port":57142}}'
)
$localState = Get-SupabaseMigrationState -Lines $localJson
Assert-Equal 'Local JSON history' @('20261229100000','20261230220000') $localState.Applied
Assert-Equal 'Local JSON has no pending migrations' @() $localState.Pending

Write-Host 'Phase 3 migration parser: passed exact backtick/empty-cell hosted terminal fixture, nine-version baseline, exact two pending versions, dry-run list, up-to-date output, and pinned CLI local JSON history.'
