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
if (-not $resolvedReplay.StartsWith($repoRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'Disposable test target escaped the repository workspace.' }
$config = Get-Content -LiteralPath (Join-Path $resolvedReplay 'supabase\config.toml') -Raw
if ($config -notmatch ('(?m)^project_id\s*=\s*"' + [regex]::Escape($expectedProject) + '"')) { throw 'Disposable project ID did not match; no synthetic writes were started.' }
. (Join-Path $PSScriptRoot 'lib\parse-supabase-migration-history.ps1')
$expectedMigrations = @(
  '20261229100000_phase1_identity_tenancy.sql','20261229140000_phase2_core_drafts.sql','20261229150000_phase2_file_lifecycle.sql',
  '20261229160000_phase2_lock_safe_files.sql','20261229170000_phase2_storage_fence_guards.sql','20261229180000_phase2_payload_validation.sql',
  '20261229190000_phase2_client_management.sql','20261229200000_phase2_salesperson_client_scope.sql','20261229210000_phase2_install_storage_policies.sql',
  '20261230220000_phase3_generation_operations.sql','20261230221000_phase3_generation_worker.sql'
)
$replayMigrations = Join-Path $resolvedReplay 'supabase\migrations'
foreach ($name in $expectedMigrations) {
  $source = Join-Path $repoRoot "supabase\migrations\$name"
  if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Current migration is missing: $name. No disposable reset was run." }
  Copy-Item -LiteralPath $source -Destination (Join-Path $replayMigrations $name) -Force
}
$replayNames = @(Get-ChildItem -LiteralPath $replayMigrations -Filter '*.sql' -File | ForEach-Object { $_.Name } | Sort-Object)
if (($replayNames -join ',') -ne ((@($expectedMigrations | Sort-Object)) -join ',')) { throw 'Disposable migration directory does not contain exactly the reviewed eleven migration files.' }
foreach ($name in $expectedMigrations) {
  $sourceHash = (Get-FileHash -LiteralPath (Join-Path $repoRoot "supabase\migrations\$name") -Algorithm SHA256).Hash
  $replayHash = (Get-FileHash -LiteralPath (Join-Path $replayMigrations $name) -Algorithm SHA256).Hash
  if ($sourceHash -ne $replayHash) { throw "Disposable replay copy fingerprint mismatch for $name." }
}

$cliCache = Join-Path $repoRoot '.npm-cache\_npx'
$cli = Get-ChildItem -LiteralPath $cliCache -Filter 'supabase.cmd' -File -Recurse -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\node_modules\\.bin\\supabase\.cmd$' } |
  Select-Object -First 1 -ExpandProperty FullName
if (-not $cli) { throw 'Pinned Supabase CLI 3.8.0 is not cached.' }
$version = (& $cli --version 2>$null).Trim()
if ($LASTEXITCODE -ne 0 -or $version -ne '3.8.0') { throw 'Disposable tests require Supabase CLI 3.8.0.' }
function Invoke-NativeCapture([string]$Executable, [string[]]$Arguments) {
  $previousPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference = 'Continue'
    $captured = @(& $Executable @Arguments 2>&1)
    $nativeExitCode = $LASTEXITCODE
    $lines = @($captured | ForEach-Object { $_.ToString() })
  } finally { $ErrorActionPreference = $previousPreference }
  return [pscustomobject]@{ Lines = $lines; ExitCode = [int]$nativeExitCode }
}

$old = @{}
foreach ($name in @('LOCAL_SUPABASE_URL','LOCAL_SUPABASE_ANON_KEY','LOCAL_SUPABASE_SECRET_KEY','LOCAL_MAILPIT_URL')) { $old[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
try {
  Push-Location $resolvedReplay
  try {
    $startResult = Invoke-NativeCapture $cli @('start')
    if ($startResult.ExitCode -ne 0) { throw 'Disposable Supabase stack did not start; no reset or synthetic test writes were run.' }
    $statusResult = Invoke-NativeCapture $cli @('status','--output','json')
    $statusLines = $statusResult.Lines
    $exit = $statusResult.ExitCode
    $statusText = $statusLines -join "`n"
    $jsonStart = $statusText.IndexOf('{')
    if ($exit -ne 0 -or $jsonStart -lt 0) { throw 'Disposable Supabase status was unavailable; no synthetic writes were started.' }
    try { $status = $statusText.Substring($jsonStart) | ConvertFrom-Json } catch { throw 'Disposable Supabase status was not parseable; no synthetic writes were started.' }
    if ([string]$status.API_URL -ne $expectedApi) { throw 'Safety stop: disposable Supabase API target did not match; no synthetic writes were started.' }
    Write-Host "Verified disposable local Supabase project: $expectedProject ($expectedApi)"
    $resetResult = Invoke-NativeCapture $cli @('db','reset','--yes')
    if ($resetResult.ExitCode -ne 0) { throw 'Disposable clean migration replay failed. Preserve the local database diagnostics and stop before integration writes.' }
    $migrationResult = Invoke-NativeCapture $cli @('migration','list')
    $migrationLines = $migrationResult.Lines
    $migrationExit = $migrationResult.ExitCode
    if ($migrationExit -ne 0) { throw 'Disposable local migration history could not be verified.' }
    $migrationState = Get-SupabaseMigrationState -Lines $migrationLines
    if (($migrationState.Applied -join ',') -ne ((@($expectedMigrations | ForEach-Object { $_.Substring(0,14) } | Sort-Object -Unique)) -join ',')) {
      throw 'Disposable local migration history does not match all eleven expected versions; integration writes were not started.'
    }
    if ($migrationState.Pending.Count -ne 0) { throw 'Disposable migration history still has pending versions; integration writes were not started.' }
    Write-Host 'Clean replay verified: all eleven Phase 1, Phase 2 and Phase 3 migration versions are applied.'
    $anon = [string]$status.ANON_KEY
    if (-not $anon) { $anon = [string]$status.PUBLISHABLE_KEY }
    $secret = [string]$status.SERVICE_ROLE_KEY
    if (-not $secret) { $secret = [string]$status.SECRET_KEY }
    if (-not $anon -or -not $secret -or -not $status.MAILPIT_URL) { throw 'Disposable local Supabase did not return its local test settings; no synthetic writes were started.' }

    $env:LOCAL_SUPABASE_URL = $expectedApi
    $env:LOCAL_SUPABASE_ANON_KEY = $anon
    $env:LOCAL_SUPABASE_SECRET_KEY = $secret
    $env:LOCAL_MAILPIT_URL = [string]$status.MAILPIT_URL
    & node --conditions=react-server --import tsx (Join-Path $repoRoot 'tests\integration\phase3-generation.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Phase 3 disposable integration assertions failed.' }
  } finally { Pop-Location }
} finally {
  foreach ($name in @('LOCAL_SUPABASE_URL','LOCAL_SUPABASE_ANON_KEY','LOCAL_SUPABASE_SECRET_KEY','LOCAL_MAILPIT_URL')) {
    if ($null -eq $old[$name]) { Remove-Item -Path "Env:$name" -ErrorAction SilentlyContinue }
    else { [Environment]::SetEnvironmentVariable($name, [string]$old[$name], 'Process') }
  }
  if ($null -eq $previousTelemetry) { Remove-Item Env:SUPABASE_TELEMETRY_DISABLED -ErrorAction SilentlyContinue }
  else { [Environment]::SetEnvironmentVariable('SUPABASE_TELEMETRY_DISABLED', $previousTelemetry, 'Process') }
  if ($nativePreferenceWasSet) { $PSNativeCommandUseErrorActionPreference = $previousNativePreference }
  $anon = $null; $secret = $null; $status = $null; $statusLines = $null; $statusText = $null
}
