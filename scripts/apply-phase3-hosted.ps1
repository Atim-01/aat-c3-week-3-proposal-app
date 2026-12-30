$ErrorActionPreference = 'Stop'
$env:SUPABASE_TELEMETRY_DISABLED = '1'
. (Join-Path $PSScriptRoot 'lib\parse-supabase-migration-history.ps1')

$projectRef = 'aqzcckdcstatiqhqqdmp'
$baselineVersions = @(
  '20261229100000','20261229140000','20261229150000','20261229160000','20261229170000',
  '20261229180000','20261229190000','20261229200000','20261229210000'
)
$phase3Versions = @('20261230220000','20261230221000')
$allExpectedVersions = $baselineVersions + $phase3Versions
$expectedHashes = @{
  '20261229100000_phase1_identity_tenancy.sql' = '48E9FCC2143DC9DD4D647B4C4153EBBBD7D7EDC90D57516EEB7609118133BC2A'
  '20261229140000_phase2_core_drafts.sql' = 'E49BB197FC6F816F499AF1891F602C82F4E9477BE17C5ECED393099AF3E48F09'
  '20261229150000_phase2_file_lifecycle.sql' = '4BAFDDA57426A6C524058B27C831A4C0A2DFC67337671CBC530D518B7E64C46B'
  '20261229160000_phase2_lock_safe_files.sql' = 'AA9B5E8428A6C83726191A8B4231215027E96FAA0EE85765DF7E76A2A3771C1B'
  '20261229170000_phase2_storage_fence_guards.sql' = '8F36744E30323CAF7EFB96B5A238C2FFA9E3352F552DA4F468FEA1A6FEBB0468'
  '20261229180000_phase2_payload_validation.sql' = 'DB95F504FDAD7099BDAF78150F2B9ABE009794E0276189A15BA7BBAD5FE4AF36'
  '20261229190000_phase2_client_management.sql' = '0C3232256D561F1226C7AE2C707741517E3DA51C4527E2AAACC7F072F5116BFB'
  '20261229200000_phase2_salesperson_client_scope.sql' = '9C1FAF84C3C9420F09C9EDBD25D462A0B4184E2C8E6EE8BDE1BD83263DB1F8C0'
  '20261229210000_phase2_install_storage_policies.sql' = 'F68C4596776271EDF2A6681020EE97ED20BB96457686DAAEF644516288D03428'
  '20261230220000_phase3_generation_operations.sql' = '9770863675A5BC7C7DB3524317A7396897257E2100869B8C7670CD509CA15EB5'
  '20261230221000_phase3_generation_worker.sql' = 'BD9B955049A41BBCBC66E52A16DAD3699C106995D68DB9AF226DC9DA8AF71339'
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$cliCache = Join-Path $repoRoot '.npm-cache\_npx'
$cli = Get-ChildItem -LiteralPath $cliCache -Filter 'supabase.cmd' -File -Recurse -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\node_modules\\.bin\\supabase\.cmd$' } |
  Select-Object -First 1 -ExpandProperty FullName
if (-not $cli) { throw 'Pinned Supabase CLI 3.8.0 is not cached; no hosted action was run.' }
$cliVersion = & $cli --version 2>$null
if ($LASTEXITCODE -ne 0 -or $cliVersion.Trim() -ne '3.8.0') { throw 'Expected pinned Supabase CLI 3.8.0; no hosted action was run.' }

function Invoke-NativeCapture([string]$Executable, [string[]]$Arguments) {
  $previousPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference = 'Continue'
    $capturedLines = @(& $Executable @Arguments 2>&1)
    $nativeExitCode = $LASTEXITCODE
    $textLines = @($capturedLines | ForEach-Object { $_.ToString() })
  }
  finally { $ErrorActionPreference = $previousPreference }
  return [pscustomobject]@{ Lines = $textLines; ExitCode = [int]$nativeExitCode }
}

foreach ($name in $expectedHashes.Keys) {
  $path = Join-Path $repoRoot "supabase\migrations\$name"
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Missing reviewed migration $name; no hosted action was run." }
  $actual = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
  if ($actual -ne $expectedHashes[$name]) { throw "Fingerprint mismatch for $name; no hosted action was run." }
}
Write-Host "Target confirmed: proposal-platform ($projectRef), production."
Write-Host 'All eleven migration files match the reviewed fingerprints; nine baseline files are unchanged.'
if (Test-Path Env:SUPABASE_DB_PASSWORD) { throw 'SUPABASE_DB_PASSWORD is already set in this process. Clear it and rerun so this script can own and clear its temporary value.' }

$securePassword = Read-Host "Hosted database password for proposal-platform ($projectRef)" -AsSecureString
$passwordPointer = [IntPtr]::Zero
$databasePassword = $null
try {
  $passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToGlobalAllocUnicode($securePassword)
  $databasePassword = [Runtime.InteropServices.Marshal]::PtrToStringUni($passwordPointer)
  $env:SUPABASE_DB_PASSWORD = $databasePassword
  $databasePassword = $null

  $history = Invoke-NativeCapture $cli @('migration','list',"--remote=$projectRef")
  $history.Lines | ForEach-Object { Write-Host $_ }
  if ($history.ExitCode -ne 0) { throw 'Remote migration history could not be verified; no migration application was attempted.' }
  $historyText = $history.Lines -join [Environment]::NewLine
  if ($historyText -notmatch "Target: project proposal-platform \($([regex]::Escape($projectRef))\)") { throw 'Remote history target did not match the approved project; no migration application was attempted.' }
  try { $state = Get-SupabaseMigrationState -Lines $history.Lines }
  catch { throw "Remote migration history table was not parseable; no migration application was attempted. $($_.Exception.Message)" }
  if (($state.Applied -join ',') -ne ((@($baselineVersions | Sort-Object -Unique)) -join ',')) { throw 'Hosted history does not match exactly the nine approved Phase 1/2 baseline versions; no migration was attempted.' }
  if (($state.Pending -join ',') -ne ((@($phase3Versions | Sort-Object -Unique)) -join ',')) { throw 'Hosted history does not show exactly 220000 and 221000 pending; no migration was attempted.' }

  $dryRun = Invoke-NativeCapture $cli @('db','push',"--remote=$projectRef",'--dry-run','--skip-vault')
  $dryRun.Lines | ForEach-Object { Write-Host $_ }
  if ($dryRun.ExitCode -ne 0) { throw 'Hosted dry run failed; no migration was applied.' }
  try { $dryPending = @(Get-SupabasePendingMigrationVersions -Lines $dryRun.Lines) }
  catch { throw "Dry-run pending list could not be parsed; no migration was applied. $($_.Exception.Message)" }
  if (($dryPending -join ',') -ne ((@($phase3Versions | Sort-Object -Unique)) -join ',')) { throw 'Dry-run pending list does not equal exactly 220000 and 221000; no migration was applied.' }
  Write-Host 'Verified exact Phase 3 pending set: 20261230220000 and 20261230221000.'

  $approval = Read-Host "Type APPLY PHASE3 220000-221000 TO $projectRef to authorize these two hosted migrations"
  if ($approval -cne "APPLY PHASE3 220000-221000 TO $projectRef") { throw 'Typed approval did not match; no migration was applied.' }

  $apply = Invoke-NativeCapture $cli @('db','push',"--remote=$projectRef",'--yes','--skip-vault')
  $apply.Lines | ForEach-Object { Write-Host $_ }
  if ($apply.ExitCode -ne 0) { throw 'Migration application reported failure. Preserve output, run read-only history checks, and do not retry blindly.' }

  $postHistory = Invoke-NativeCapture $cli @('migration','list',"--remote=$projectRef")
  $postHistory.Lines | ForEach-Object { Write-Host $_ }
  if ($postHistory.ExitCode -ne 0) { throw 'Push returned success but hosted history verification failed; stop for review.' }
  $postText = $postHistory.Lines -join [Environment]::NewLine
  if ($postText -notmatch "Target: project proposal-platform \($([regex]::Escape($projectRef))\)") { throw 'Post-apply history target did not match; stop for review.' }
  try { $postState = Get-SupabaseMigrationState -Lines $postHistory.Lines }
  catch { throw "Post-apply migration history was not parseable; stop for review. $($_.Exception.Message)" }
  if (($postState.Applied -join ',') -ne ((@($allExpectedVersions | Sort-Object -Unique)) -join ',')) { throw 'Post-apply history does not match all eleven reviewed migrations; stop for review.' }
  if ($postState.Pending.Count -ne 0) { throw 'Post-apply history still has pending migrations; stop for review.' }

  $postDryRun = Invoke-NativeCapture $cli @('db','push',"--remote=$projectRef",'--dry-run','--skip-vault')
  $postDryRun.Lines | ForEach-Object { Write-Host $_ }
  if ($postDryRun.ExitCode -ne 0) { throw 'Post-apply dry run failed; stop for review.' }
  $remaining = @(Get-SupabasePendingMigrationVersions -Lines $postDryRun.Lines)
  if ($remaining.Count -ne 0) { throw 'Post-apply dry run still lists migrations; stop for review.' }
  Write-Host 'All eleven reviewed migrations are recorded and the hosted database is up to date.'
}
finally {
  if ($passwordPointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeGlobalAllocUnicode($passwordPointer) }
  $databasePassword = $null; $securePassword = $null
  Remove-Item Env:SUPABASE_DB_PASSWORD -ErrorAction SilentlyContinue
  [GC]::Collect(); [GC]::WaitForPendingFinalizers()
}
