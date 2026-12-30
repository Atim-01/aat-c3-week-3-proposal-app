$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\..\scripts\lib\parse-supabase-migration-history.ps1')

# Exact migration-history table captured from the Windows PowerShell terminal.
$terminalOutput = @'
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
'@
$terminalOutput = $terminalOutput -split "`r?`n"

$rows = @(ConvertFrom-SupabaseMigrationHistory -Lines $terminalOutput)
$targetLine = @($terminalOutput | Where-Object { $_ -match '^Target: project proposal-platform \(aqzcckdcstatiqhqqdmp\)' })
if ($targetLine.Count -ne 1) { throw 'Project target parse mismatch.' }
$applied = @($rows | Where-Object { $_.Remote -match '^\d{14}$' } | ForEach-Object { $_.Remote } | Sort-Object -Unique)
$pending = @($rows | Where-Object { $_.Local -match '^\d{14}$' -and [string]::IsNullOrWhiteSpace($_.Remote) } | ForEach-Object { $_.Local } | Sort-Object -Unique)
$expectedApplied = @('20261229100000','20261229140000')
$expectedPending = @('20261229150000','20261229160000','20261229170000','20261229180000','20261229190000','20261229200000','20261229210000')
if (($applied -join ',') -ne ($expectedApplied -join ',')) { throw "Applied parse mismatch: $($applied -join ',')" }
if (($pending -join ',') -ne ($expectedPending -join ',')) { throw "Pending parse mismatch: $($pending -join ',')" }
Write-Output 'Passed: exact CLI table parsed as migrations 100000 and 140000 applied; 150000–210000 pending.'
