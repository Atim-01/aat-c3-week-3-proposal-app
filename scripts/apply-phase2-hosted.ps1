$ErrorActionPreference = "Stop"
$env:SUPABASE_TELEMETRY_DISABLED = "1"
. (Join-Path $PSScriptRoot "lib\parse-supabase-migration-history.ps1")

$projectRef = "aqzcckdcstatiqhqqdmp"
$expectedVersions = @(
  "20261229150000",
  "20261229160000",
  "20261229170000",
  "20261229180000",
  "20261229190000",
  "20261229200000",
  "20261229210000"
)
$expectedPreAppliedVersions = @("20261229100000", "20261229140000")
$expectedAppliedVersions = $expectedPreAppliedVersions + $expectedVersions
$expectedHashes = @{
  "20261229140000_phase2_core_drafts.sql" = "E49BB197FC6F816F499AF1891F602C82F4E9477BE17C5ECED393099AF3E48F09"
  "20261229150000_phase2_file_lifecycle.sql" = "4BAFDDA57426A6C524058B27C831A4C0A2DFC67337671CBC530D518B7E64C46B"
  "20261229160000_phase2_lock_safe_files.sql" = "AA9B5E8428A6C83726191A8B4231215027E96FAA0EE85765DF7E76A2A3771C1B"
  "20261229170000_phase2_storage_fence_guards.sql" = "8F36744E30323CAF7EFB96B5A238C2FFA9E3352F552DA4F468FEA1A6FEBB0468"
  "20261229180000_phase2_payload_validation.sql" = "DB95F504FDAD7099BDAF78150F2B9ABE009794E0276189A15BA7BBAD5FE4AF36"
  "20261229190000_phase2_client_management.sql" = "0C3232256D561F1226C7AE2C707741517E3DA51C4527E2AAACC7F072F5116BFB"
  "20261229200000_phase2_salesperson_client_scope.sql" = "9C1FAF84C3C9420F09C9EDBD25D462A0B4184E2C8E6EE8BDE1BD83263DB1F8C0"
  "20261229210000_phase2_install_storage_policies.sql" = "F68C4596776271EDF2A6681020EE97ED20BB96457686DAAEF644516288D03428"
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$cliCache = Join-Path $repoRoot ".npm-cache\_npx"
$cli = Get-ChildItem -LiteralPath $cliCache -Filter "supabase.cmd" -File -Recurse |
  Where-Object { $_.FullName -match "\\node_modules\\.bin\\supabase\.cmd$" } |
  Select-Object -First 1 -ExpandProperty FullName
if (-not $cli) { throw "Pinned Supabase CLI 3.8.0 is not cached; no hosted action was run." }
$cliVersion = & $cli --version 2>$null
if ($LASTEXITCODE -ne 0 -or $cliVersion.Trim() -ne "3.8.0") { throw "Expected pinned Supabase CLI 3.8.0; no hosted action was run." }

function Invoke-NativeCapture([string]$Executable, [string[]]$Arguments) {
  $previousPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference = "Continue"
    $capturedLines = @(& $Executable @Arguments 2>&1)
    $nativeExitCode = $LASTEXITCODE
    $textLines = @($capturedLines | ForEach-Object { $_.ToString() })
  }
  finally {
    $ErrorActionPreference = $previousPreference
  }
  return [pscustomobject]@{ Lines = $textLines; ExitCode = [int]$nativeExitCode }
}

foreach ($name in $expectedHashes.Keys) {
  $path = Join-Path $repoRoot "supabase\migrations\$name"
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Missing approved migration $name; no hosted action was run." }
  $actual = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
  if ($actual -ne $expectedHashes[$name]) { throw "Fingerprint mismatch for $name; no hosted action was run." }
}

Write-Host "Target confirmed: proposal-platform ($projectRef), production."
Write-Host "All eight migration fingerprints match: applied baseline 140000 plus corrected pending set 150000-210000."
$securePassword = Read-Host "Hosted database password for proposal-platform ($projectRef)" -AsSecureString
$passwordPointer = [IntPtr]::Zero
$databasePassword = $null
try {
  $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToGlobalAllocUnicode($securePassword)
  $databasePassword = [Runtime.InteropServices.Marshal]::PtrToStringUni($passwordPointer)
  $env:SUPABASE_DB_PASSWORD = $databasePassword
  $databasePassword = $null

  $history = Invoke-NativeCapture $cli @("migration", "list", "--remote=$projectRef")
  $history.Lines | ForEach-Object { Write-Host $_ }
  if ($history.ExitCode -ne 0) { throw "Remote migration history could not be verified; no migration application was attempted." }
  $historyText = $history.Lines -join [Environment]::NewLine
  if ($historyText -notmatch "Target: project proposal-platform \($([regex]::Escape($projectRef))\)") { throw "Remote history target did not match the approved project; no migration application was attempted." }
  try { $historyRows = @(ConvertFrom-SupabaseMigrationHistory -Lines $history.Lines) }
  catch { throw "Remote migration history table could not be parsed; no migration application was attempted. $($_.Exception.Message)" }
  $remoteAppliedBefore = @($historyRows | Where-Object { $_.Remote -match '^\d{14}$' } | ForEach-Object { $_.Remote } | Sort-Object -Unique)
  $unappliedBefore = @($historyRows | Where-Object { $_.Local -match '^\d{14}$' -and [string]::IsNullOrWhiteSpace($_.Remote) } | ForEach-Object { $_.Local } | Sort-Object -Unique)
  if (($remoteAppliedBefore -join ",") -ne ((@($expectedPreAppliedVersions | Sort-Object -Unique)) -join ",")) { throw "Remote history does not show exactly Phase 1 and 140000 applied; no migration application was attempted." }
  if (($unappliedBefore -join ",") -ne ((@($expectedVersions | Sort-Object -Unique)) -join ",")) { throw "Remote history does not show exactly migrations 150000-210000 pending; no migration application was attempted." }

  $dryRun = Invoke-NativeCapture $cli @("db", "push", "--remote=$projectRef", "--dry-run", "--skip-vault")
  $dryRun.Lines | ForEach-Object { Write-Host $_ }
  if ($dryRun.ExitCode -ne 0) { throw "Hosted dry-run failed; migrations were not applied." }
  $dryRunText = $dryRun.Lines -join [Environment]::NewLine
  $pending = @([regex]::Matches($dryRunText, "(?<!\d)\d{14}(?!\d)") | ForEach-Object { $_.Value } | Sort-Object -Unique)
  $expectedSorted = @($expectedVersions | Sort-Object -Unique)
  if (($pending -join ",") -ne ($expectedSorted -join ",")) {
    throw "Safety stop: dry-run pending list did not exactly match the seven reviewed migrations 150000-210000. Nothing was applied."
  }
  Write-Host "Verified 140000 is already applied and exact pending list for $projectRef is 150000-210000 (no additional migrations):"
  $pending | ForEach-Object { Write-Host "  $_" }

  $approval = Read-Host "Type APPLY 150000-210000 to authorize these seven hosted migrations"
  if ($approval -cne "APPLY 150000-210000") { throw "Owner approval phrase did not match; no migration was applied." }

  $apply = Invoke-NativeCapture $cli @("db", "push", "--remote=$projectRef", "--yes", "--skip-vault")
  $apply.Lines | ForEach-Object { Write-Host $_ }
  if ($apply.ExitCode -ne 0) { throw "Hosted migration application reported failure. Preserve the output above and do not retry blindly." }

  $postHistory = Invoke-NativeCapture $cli @("migration", "list", "--remote=$projectRef")
  $postHistory.Lines | ForEach-Object { Write-Host $_ }
  if ($postHistory.ExitCode -ne 0) { throw "Migration push returned success, but hosted history verification failed." }
  $postHistoryText = $postHistory.Lines -join [Environment]::NewLine
  if ($postHistoryText -notmatch "Target: project proposal-platform \($([regex]::Escape($projectRef))\)") { throw "Post-apply history target did not match the approved project; stop for review." }
  try { $postHistoryRows = @(ConvertFrom-SupabaseMigrationHistory -Lines $postHistory.Lines) }
  catch { throw "Post-apply migration history table could not be parsed; stop for review. $($_.Exception.Message)" }
  $remoteAppliedAfter = @($postHistoryRows | Where-Object { $_.Remote -match '^\d{14}$' } | ForEach-Object { $_.Remote } | Sort-Object -Unique)
  if (($remoteAppliedAfter -join ",") -ne ((@($expectedAppliedVersions | Sort-Object -Unique)) -join ",")) { throw "Post-apply remote history does not exactly match Phase 1 plus all eight Phase 2 versions; stop for review." }

  $post = Invoke-NativeCapture $cli @("db", "push", "--remote=$projectRef", "--dry-run", "--skip-vault")
  $post.Lines | ForEach-Object { Write-Host $_ }
  if ($post.ExitCode -ne 0) { throw "Post-apply dry-run verification failed." }
  $postText = $post.Lines -join [Environment]::NewLine
  $postPending = @([regex]::Matches($postText, "(?<!\d)\d{14}(?!\d)") | ForEach-Object { $_.Value } | Sort-Object -Unique)
  if ($postPending.Count -ne 0) { throw "Unexpected pending migrations remain after apply; stop for review." }
  Write-Host "Applied and verified exactly the seven remaining Phase 2 migrations; 140000 remains the pre-applied baseline."
}
finally {
  if ($passwordPointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeGlobalAllocUnicode($passwordPointer) }
  $databasePassword = $null
  $securePassword = $null
  Remove-Item Env:SUPABASE_DB_PASSWORD -ErrorAction SilentlyContinue
  [GC]::Collect()
  [GC]::WaitForPendingFinalizers()
}
