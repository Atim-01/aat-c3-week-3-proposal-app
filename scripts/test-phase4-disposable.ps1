$ErrorActionPreference = 'Stop'
$previousTelemetry = [Environment]::GetEnvironmentVariable('SUPABASE_TELEMETRY_DISABLED', 'Process')
$nativePreferenceWasSet = Test-Path variable:PSNativeCommandUseErrorActionPreference
$previousNativePreference = $null
if ($nativePreferenceWasSet) { $previousNativePreference = $PSNativeCommandUseErrorActionPreference; $PSNativeCommandUseErrorActionPreference = $false }
$env:SUPABASE_TELEMETRY_DISABLED = '1'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$expectedProject = 'proposal-platform-phase3-replay-20261230'
$expectedApi = 'http://127.0.0.1:57141'
$replayRoot = Join-Path $repoRoot '.tmp\phase3-clean-replay-20261230'
$resolvedReplay = (Resolve-Path -LiteralPath $replayRoot).Path
if (-not $resolvedReplay.StartsWith($repoRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'Safety stop: disposable replay path escaped the repository.' }
$config = Get-Content -LiteralPath (Join-Path $resolvedReplay 'supabase\config.toml') -Raw
if ($config -notmatch ('(?m)^project_id\s*=\s*"' + [regex]::Escape($expectedProject) + '"')) { throw 'Safety stop: disposable project ID mismatch. No test write or reset was run.' }
if ($config -notmatch '(?ms)^\[api\].*?^port\s*=\s*57141\s*$') { throw 'Safety stop: disposable API port mismatch. No test write or reset was run.' }

$phase1To3 = @(
  '20261229100000_phase1_identity_tenancy.sql','20261229140000_phase2_core_drafts.sql','20261229150000_phase2_file_lifecycle.sql',
  '20261229160000_phase2_lock_safe_files.sql','20261229170000_phase2_storage_fence_guards.sql','20261229180000_phase2_payload_validation.sql',
  '20261229190000_phase2_client_management.sql','20261229200000_phase2_salesperson_client_scope.sql','20261229210000_phase2_install_storage_policies.sql',
  '20261230220000_phase3_generation_operations.sql','20261230221000_phase3_generation_worker.sql'
)
$phase4 = @(
  '20261230230000_phase4_review_statuses.sql','20261230231000_phase4_approval_snapshots.sql',
  '20261230232000_phase4_pdf_operation_schema.sql','20261230233000_phase4_pdf_export_workflow.sql',
  '20261230234000_phase4_candidate_and_history_guards.sql'
)
$baseline = @{
  '20261229100000_phase1_identity_tenancy.sql'='48e9fcc2143dc9dd4d647b4c4153ebbbd7d7edc90d57516eeb7609118133bc2a'
  '20261229140000_phase2_core_drafts.sql'='e49bb197fc6f816f499af1891f602c82f4e9477be17c5eced393099af3e48f09'
  '20261229150000_phase2_file_lifecycle.sql'='4bafdda57426a6c524058b27c831a4c0a2dfc67337671cbc530d518b7e64c46b'
  '20261229160000_phase2_lock_safe_files.sql'='aa9b5e8428a6c83726191a8b4231215027e96faa0ee85765df7e76a2a3771c1b'
  '20261229170000_phase2_storage_fence_guards.sql'='8f36744e30323caf7efb96b5a238c2ffa9e3352f552da4f468fea1a6febb0468'
  '20261229180000_phase2_payload_validation.sql'='db95f504fdad7099bdaf78150f2b9abe009794e0276189a15ba7bbad5fe4af36'
  '20261229190000_phase2_client_management.sql'='0c3232256d561f1226c7ae2c707741517e3da51c4527e2aaacc7f072f5116bfb'
  '20261229200000_phase2_salesperson_client_scope.sql'='9c1faf84c3c9420f09c9edbd25d462a0b4184e2c8e6ee8bde1bd83263db1f8c0'
  '20261229210000_phase2_install_storage_policies.sql'='f68c4596776271edf2a6681020ee97ed20bb96457686daaef644516288d03428'
  '20261230220000_phase3_generation_operations.sql'='9770863675a5bc7c7db3524317a7396897257e2100869b8c7670cd509ca15eb5'
  '20261230221000_phase3_generation_worker.sql'='bd9b955049a41bbcbc66e52a16dad3699c106995d68db9af226dc9da8af71339'
}
$phase4Baseline = @{
  '20261230230000_phase4_review_statuses.sql'='e6028d7a55fba2db93445e130f21fbc78e363aab3f3ab615117c6790a5f9a109'
  '20261230231000_phase4_approval_snapshots.sql'='a192813385620d9959e61fa4ff17c40d26ebfcb1028a9a21430cb6a2ff90fbb4'
  '20261230232000_phase4_pdf_operation_schema.sql'='a1ee84f5903c16fe5ad82b4bdf2170cf2ae59deede477e9fe0ef4e7482c5078f'
  '20261230233000_phase4_pdf_export_workflow.sql'='0c6d26abf30e7ff5d99f6182878d8d40a46b186c8362a89df70449fdcef121e3'
  '20261230234000_phase4_candidate_and_history_guards.sql'='549b649c9515c2a9a6669fafafa17150ac23af8f15cf4d422961d43e18eb6645'
}
$knownPriorPhase4 = @{
  '20261230231000_phase4_approval_snapshots.sql'='ab653b7dc363e4c7fafb01a31fc5f80a0cc8f54443acfd81b8b2bce6f2fe8c35'
  '20261230232000_phase4_pdf_operation_schema.sql'='8ce025d2e1511eb5ec35d5507ffcd4a128efdec352ac7970b42586921db7a082'
}
foreach ($name in $phase1To3) {
  $source = Join-Path $repoRoot "supabase\migrations\$name"
  if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Required baseline migration is missing: $name" }
  if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant() -ne $baseline[$name]) { throw "Safety stop: committed Phase 1-3 migration changed: $name" }
}
foreach ($name in $phase4) {
  $source = Join-Path $repoRoot "supabase\migrations\$name"
  if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Phase 4 migration is missing: $name" }
  if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant() -ne $phase4Baseline[$name]) { throw "Safety stop: Phase 4 migration fingerprint differs from the reviewed local replay: $name" }
}

$cliCache = Join-Path $repoRoot '.npm-cache\_npx'
$cli = Get-ChildItem -LiteralPath $cliCache -Filter 'supabase.cmd' -File -Recurse -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\node_modules\\.bin\\supabase\.cmd$' } | Select-Object -First 1 -ExpandProperty FullName
if (-not $cli) { throw 'Pinned Supabase CLI 3.8.0 is not cached.' }
$version = (& $cli --version 2>$null).Trim()
if ($LASTEXITCODE -ne 0 -or $version -ne '3.8.0') { throw 'Disposable tests require pinned Supabase CLI 3.8.0.' }

function Invoke-NativeCapture([string]$Executable, [string[]]$Arguments) {
  $oldPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference = 'Continue'
    $captured = @(& $Executable @Arguments 2>&1)
    $nativeExitCode = $LASTEXITCODE
    $lines = @($captured | ForEach-Object { $_.ToString() })
  } finally { $ErrorActionPreference = $oldPreference }
  return [pscustomobject]@{ Lines = $lines; ExitCode = [int]$nativeExitCode }
}
function Assert-Migrations([string[]]$Lines, [string[]]$Names, [string]$Label) {
  $state = Get-SupabaseMigrationState -Lines $Lines
  $expected = @($Names | ForEach-Object { $_.Substring(0,14) } | Sort-Object -Unique)
  if (($state.Applied -join ',') -ne ($expected -join ',') -or $state.Pending.Count -ne 0) { throw "$Label migration history did not match the exact expected applied set." }
}

$migrationDir = Join-Path $resolvedReplay 'supabase\migrations'
# Phase4 files from a previous replay are disposable copies. Verify fingerprints
# before moving those exact five files out so the first replay contains only 1-3.
foreach ($name in $phase4) {
  $copy = Join-Path $migrationDir $name
  if (Test-Path -LiteralPath $copy -PathType Leaf) {
    $sourceHash = (Get-FileHash -LiteralPath (Join-Path $repoRoot "supabase\migrations\$name") -Algorithm SHA256).Hash
    $copyHash = (Get-FileHash -LiteralPath $copy -Algorithm SHA256).Hash
    if ($sourceHash -ne $copyHash -and $knownPriorPhase4[$name] -ne $copyHash.ToLowerInvariant()) { throw "Safety stop: disposable Phase 4 migration copy differs from both reviewed fingerprints: $name" }
    Remove-Item -LiteralPath $copy -Force
  }
}
foreach ($name in $phase1To3) { Copy-Item -LiteralPath (Join-Path $repoRoot "supabase\migrations\$name") -Destination (Join-Path $migrationDir $name) -Force }
$firstNames = @(Get-ChildItem -LiteralPath $migrationDir -Filter '*.sql' -File | ForEach-Object Name | Sort-Object)
if (($firstNames -join ',') -ne ((@($phase1To3 | Sort-Object)) -join ',')) { throw 'Disposable migration directory did not contain exactly the 11 verified Phase 1-3 migrations.' }

$oldEnvironment = @{}
foreach ($name in @('LOCAL_SUPABASE_URL','LOCAL_SUPABASE_ANON_KEY','LOCAL_SUPABASE_SECRET_KEY','LOCAL_MAILPIT_URL','PHASE4_UPGRADE_COUNTS_PATH','PHASE4_SAMPLE_PDF_PATH')) { $oldEnvironment[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
$markerPath = Join-Path $repoRoot ('.tmp\phase4-upgrade-counts-' + [guid]::NewGuid().ToString('N') + '.json')
$samplePath = Join-Path $repoRoot ('.tmp\phase4-approved-synthetic-' + [guid]::NewGuid().ToString('N') + '.pdf')
try {
  Push-Location $resolvedReplay
  try {
    $statusResult = Invoke-NativeCapture $cli @('status','--output','json')
    if ($statusResult.ExitCode -ne 0) {
      $startResult = Invoke-NativeCapture $cli @('start')
      if ($startResult.ExitCode -ne 0) { throw 'Could not start the explicitly identified disposable local Supabase project.' }
      $statusResult = Invoke-NativeCapture $cli @('status','--output','json')
    }
    $statusText = $statusResult.Lines -join "`n"
    $jsonStart = $statusText.IndexOf('{')
    if ($statusResult.ExitCode -ne 0 -or $jsonStart -lt 0) { throw 'Safety stop: local Supabase status was unavailable; no synthetic test accounts were created.' }
    try { $status = $statusText.Substring($jsonStart) | ConvertFrom-Json } catch { throw 'Safety stop: disposable Supabase status was not parseable.' }
    if ([string]$status.API_URL -ne $expectedApi) { throw 'Safety stop: Supabase did not confirm the exact loopback target; no synthetic writes were started.' }
    Write-Host "Verified disposable local Supabase target: $expectedProject ($expectedApi)"

    $reset = Invoke-NativeCapture $cli @('db','reset','--yes')
    if ($reset.ExitCode -ne 0) { throw 'Phase 1-3 clean replay failed on the verified disposable project.' }
    . (Join-Path $PSScriptRoot 'lib\parse-supabase-migration-history.ps1')
    $history = Invoke-NativeCapture $cli @('migration','list')
    if ($history.ExitCode -ne 0) { throw 'Could not read disposable Phase 1-3 migration history.' }
    Assert-Migrations $history.Lines $phase1To3 'Phase 1-3'
    Write-Host 'Replayed all 11 Phase 1-3 migrations on the disposable target.'

    $publishable = [string]$status.PUBLISHABLE_KEY
    if (-not $publishable) { $publishable = [string]$status.ANON_KEY }
    $secret = [string]$status.SECRET_KEY
    if (-not $secret) { $secret = [string]$status.SERVICE_ROLE_KEY }
    if (-not $publishable -or -not $secret -or -not $status.MAILPIT_URL) { throw 'Disposable stack did not provide local synthetic-test settings.' }
    $env:LOCAL_SUPABASE_URL = $expectedApi
    $env:LOCAL_SUPABASE_ANON_KEY = $publishable
    $env:LOCAL_SUPABASE_SECRET_KEY = $secret
    $env:LOCAL_MAILPIT_URL = [string]$status.MAILPIT_URL
    $env:PHASE4_UPGRADE_COUNTS_PATH = $markerPath
    $env:PHASE4_SAMPLE_PDF_PATH = $samplePath

    Write-Host 'Running existing Phase 1 authentication/tenancy, Phase 2 draft/Storage, and Phase 3 generation suites on the verified disposable project.'
    & node (Join-Path $repoRoot 'tests\integration\phase1-identity.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Phase 1 identity/tenancy regression suite failed on the disposable project.' }
    & node (Join-Path $repoRoot 'tests\integration\phase2-core.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Phase 2 draft/Storage regression suite failed on the disposable project.' }
    & node --conditions=react-server --import tsx (Join-Path $repoRoot 'tests\integration\phase3-generation.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Phase 3 regression suite failed on the disposable project before Phase 4 upgrade.' }
    & node (Join-Path $repoRoot 'tests\integration\phase4-upgrade-check.mjs') snapshot
    if ($LASTEXITCODE -ne 0) { throw 'Could not capture aggregate Phase 3 row counts before upgrade.' }

    foreach ($name in $phase4) { Copy-Item -LiteralPath (Join-Path $repoRoot "supabase\migrations\$name") -Destination (Join-Path $migrationDir $name) -Force }
    $up = Invoke-NativeCapture $cli @('migration','up')
    if ($up.ExitCode -ne 0) { throw 'Phase 4 migrations failed while upgrading the populated Phase 3 disposable database.' }
    $history = Invoke-NativeCapture $cli @('migration','list')
    if ($history.ExitCode -ne 0) { throw 'Could not read the upgraded local migration history.' }
    $allMigrations = @($phase1To3 + $phase4)
    Assert-Migrations $history.Lines $allMigrations 'Phase 1-4 upgrade'
    & node (Join-Path $repoRoot 'tests\integration\phase4-upgrade-check.mjs') verify
    if ($LASTEXITCODE -ne 0) { throw 'Phase 4 upgrade changed aggregate counts of existing Phase 1-3 rows.' }
    Write-Host 'Upgrade from the populated Phase 3 database passed without losing counted existing rows.'

    $clean = Invoke-NativeCapture $cli @('db','reset','--yes')
    if ($clean.ExitCode -ne 0) { throw 'Clean Phase 1-4 migration replay failed on the disposable project.' }
    $history = Invoke-NativeCapture $cli @('migration','list')
    if ($history.ExitCode -ne 0) { throw 'Could not read clean Phase 1-4 migration history.' }
    Assert-Migrations $history.Lines $allMigrations 'Clean Phase 1-4'
    Write-Host 'Clean replay verified: all 16 Phase 1-4 migration versions are applied and none are pending.'

    Push-Location $repoRoot
    try {
      & node --conditions=react-server --import tsx (Join-Path $repoRoot 'tests\integration\phase4-approval-pdf.mjs')
      if ($LASTEXITCODE -ne 0) { throw 'Phase 4 authenticated synthetic integration assertions failed on the clean replay.' }
    } finally { Pop-Location }
  } finally { Pop-Location }
} finally {
  # Stop only the isolated replay stack after confirming its project ID and API again.
  try {
    Push-Location $resolvedReplay
    $stopConfig = Get-Content -LiteralPath (Join-Path $resolvedReplay 'supabase\config.toml') -Raw
    $stopStatus = Invoke-NativeCapture $cli @('status','--output','json')
    $stopText = $stopStatus.Lines -join "`n"
    $stopJson = $stopText.IndexOf('{')
    if ($stopConfig -match ('(?m)^project_id\s*=\s*"' + [regex]::Escape($expectedProject) + '"') -and $stopStatus.ExitCode -eq 0 -and $stopJson -ge 0) {
      $currentTarget = $stopText.Substring($stopJson) | ConvertFrom-Json
      if ([string]$currentTarget.API_URL -eq $expectedApi) {
        $stopped = Invoke-NativeCapture $cli @('stop')
        if ($stopped.ExitCode -eq 0) { Write-Host 'Stopped only the verified disposable Phase 4 replay stack.' }
        else { Write-Warning 'The verified disposable Phase 4 replay stack could not be stopped automatically.' }
      } else { Write-Warning 'Skipped stack cleanup because the disposable API target changed.' }
    } else { Write-Warning 'Skipped stack cleanup because the disposable project identity could not be reverified.' }
  } catch { Write-Warning 'Skipped automatic cleanup after a disposable target verification or stop error.' }
  finally { if ((Get-Location).Path -eq $resolvedReplay) { Pop-Location } }
  foreach ($name in @('LOCAL_SUPABASE_URL','LOCAL_SUPABASE_ANON_KEY','LOCAL_SUPABASE_SECRET_KEY','LOCAL_MAILPIT_URL','PHASE4_UPGRADE_COUNTS_PATH','PHASE4_SAMPLE_PDF_PATH')) {
    if ($null -eq $oldEnvironment[$name]) { Remove-Item -Path "Env:$name" -ErrorAction SilentlyContinue }
    else { [Environment]::SetEnvironmentVariable($name,[string]$oldEnvironment[$name],'Process') }
  }
  if (Test-Path -LiteralPath $markerPath -PathType Leaf) { Remove-Item -LiteralPath $markerPath -Force }
  if ($null -eq $previousTelemetry) { Remove-Item Env:SUPABASE_TELEMETRY_DISABLED -ErrorAction SilentlyContinue }
  else { [Environment]::SetEnvironmentVariable('SUPABASE_TELEMETRY_DISABLED',$previousTelemetry,'Process') }
  if ($nativePreferenceWasSet) { $PSNativeCommandUseErrorActionPreference = $previousNativePreference }
  $publishable = $null; $secret = $null; $status = $null; $statusText = $null; $statusResult = $null
}
