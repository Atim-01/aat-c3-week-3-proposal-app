$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'lib\phase5-reset-safety.psm1') -Force
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$replayRoot = Join-Path $repoRoot '.tmp\phase5-local-replay-20261231'
$expectedProject = 'proposal-platform-phase5-replay-20261231'
$expectedApi = 'http://127.0.0.1:57341'
$expectedDb = 'postgresql://postgres:postgres@127.0.0.1:57342/postgres'
$expectedContainer = 'supabase_db_proposal-platform-phase5-replay-20261231'
$config = Get-Content -LiteralPath (Join-Path $replayRoot 'supabase\config.toml') -Raw
if ($config -notmatch ('(?m)^project_id\s*=\s*"' + [regex]::Escape($expectedProject) + '"') -or
    $config -notmatch '(?ms)^\[api\].*?^port\s*=\s*57341\s*$' -or
    $config -notmatch '(?ms)^\[db\].*?^port\s*=\s*57342\s*$') { throw 'Safety stop: Phase 5 populated-upgrade project identity or ports do not match.' }

$cli = Get-ChildItem -LiteralPath (Join-Path $repoRoot '.npm-cache\_npx') -Filter 'supabase.cmd' -File -Recurse -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\node_modules\\.bin\\supabase\.cmd$' } | Select-Object -First 1 -ExpandProperty FullName
if (-not $cli) { throw 'Pinned local Supabase CLI was not found.' }
function Invoke-NativeCapture([string]$Executable,[string[]]$Arguments) {
  $old = $ErrorActionPreference
  try { $ErrorActionPreference = 'Continue'; $lines = @(& $Executable @Arguments 2>&1 | ForEach-Object { $_.ToString() }); $code = $LASTEXITCODE }
  finally { $ErrorActionPreference = $old }
  return [pscustomobject]@{ Lines=$lines; ExitCode=[int]$code }
}

$phase1To4 = @(
  '20261229100000_phase1_identity_tenancy.sql','20261229140000_phase2_core_drafts.sql','20261229150000_phase2_file_lifecycle.sql',
  '20261229160000_phase2_lock_safe_files.sql','20261229170000_phase2_storage_fence_guards.sql','20261229180000_phase2_payload_validation.sql',
  '20261229190000_phase2_client_management.sql','20261229200000_phase2_salesperson_client_scope.sql','20261229210000_phase2_install_storage_policies.sql',
  '20261230220000_phase3_generation_operations.sql','20261230221000_phase3_generation_worker.sql',
  '20261230230000_phase4_review_statuses.sql','20261230231000_phase4_approval_snapshots.sql','20261230232000_phase4_pdf_operation_schema.sql',
  '20261230233000_phase4_pdf_export_workflow.sql','20261230234000_phase4_candidate_and_history_guards.sql'
)
$phase5 = @(
  '20261231230000_phase5_release_status.sql','20261231231000_phase5_delivery_schema.sql','20261231232000_phase5_release_guards_and_email_snapshot.sql',
  '20261231233000_phase5_release_and_email_intents.sql','20261231234000_phase5_delivery_worker_and_recovery.sql','20261231235000_phase5_operations_overview.sql'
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
$repoMigrationDir = Join-Path $repoRoot 'supabase\migrations'
$allRepoFiles = @(Get-ChildItem -LiteralPath $repoMigrationDir -Filter '*.sql' -File | ForEach-Object Name | Sort-Object)
$allExpected = @($phase1To4 + $phase5)
if (($allRepoFiles -join ',') -ne (@($allExpected | Sort-Object) -join ',')) { throw 'Safety stop: repository migration set does not contain exactly the reviewed 22 files.' }
foreach ($name in $phase1To4) {
  $hash = (Get-FileHash -LiteralPath (Join-Path $repoMigrationDir $name) -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($hash -ne $baseline[$name]) { throw "Safety stop: existing Phase 1-4 migration fingerprint changed: $name" }
}
foreach ($name in $phase5) { if (-not (Test-Path -LiteralPath (Join-Path $repoMigrationDir $name) -PathType Leaf)) { throw "Phase 5 migration is missing: $name" } }

Push-Location $replayRoot
try {
  $statusResult = Invoke-NativeCapture $cli @('status','--output','json')
  $statusText = $statusResult.Lines -join "`n"; $jsonStart = $statusText.IndexOf('{')
  if ($statusResult.ExitCode -ne 0 -or $jsonStart -lt 0) { throw 'Safety stop: the dedicated local runtime could not be verified.' }
  try { $status = $statusText.Substring($jsonStart) | ConvertFrom-Json } catch { throw 'Safety stop: disposable Supabase status JSON was invalid.' }
  if ([string]$status.API_URL -ne $expectedApi -or [string]$status.DB_URL -ne $expectedDb) { throw 'Safety stop: active local Supabase target differs from the dedicated Phase 5 project.' }
} finally { Pop-Location }
$labelsText = (& docker.exe inspect --format '{{json .Config.Labels}}' $expectedContainer 2>$null).Trim()
if ($LASTEXITCODE -ne 0) { throw 'Safety stop: disposable database container could not be verified.' }
try { $labels = $labelsText | ConvertFrom-Json } catch { throw 'Safety stop: Docker labels were not parseable.' }
if ([string]$labels.'com.supabase.cli.project' -ne $expectedProject) { throw 'Safety stop: Docker project label mismatch.' }

$migrationDir = Join-Path $replayRoot 'supabase\migrations'
$priorCopies = @(Get-ChildItem -LiteralPath $migrationDir -Filter '*.sql' -File | ForEach-Object Name | Sort-Object)
if (($priorCopies -join ',') -ne (@($allExpected | Sort-Object) -join ',') -and ($priorCopies -join ',') -ne (@($phase1To4 | Sort-Object) -join ',')) { throw 'Safety stop: replay migration directory is neither the exact Phase 1-4 baseline nor the exact Phase 1-5 set.' }
foreach ($name in $phase1To4) {
  $source = Join-Path $repoMigrationDir $name; $destination = Join-Path $migrationDir $name
  $sourceHash = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant()
  $copyHash = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($copyHash -ne $sourceHash -and $knownPriorPhase4[$name] -ne $copyHash) { throw "Safety stop: disposable Phase 1-4 copy differs from current and known prior reviewed fingerprints: $name" }
  Copy-Item -LiteralPath $source -Destination $destination -Force
}
foreach ($name in $phase5) {
  $copy = Join-Path $migrationDir $name
  if (Test-Path -LiteralPath $copy -PathType Leaf) {
    $sourceHash = (Get-FileHash -LiteralPath (Join-Path $repoMigrationDir $name) -Algorithm SHA256).Hash
    $copyHash = (Get-FileHash -LiteralPath $copy -Algorithm SHA256).Hash
    if ($sourceHash -ne $copyHash) { throw "Safety stop: disposable Phase 5 copy changed before staged upgrade: $name" }
    Remove-Item -LiteralPath $copy -Force
  }
}
foreach ($name in $phase1To4) {
  $destination = Join-Path $migrationDir $name
  if (-not (Test-Path -LiteralPath $destination -PathType Leaf)) { Copy-Item -LiteralPath (Join-Path $repoMigrationDir $name) -Destination $destination }
}
if ((Get-ChildItem -LiteralPath $migrationDir -Filter '*.sql' -File).Count -ne 16) { throw 'Safety stop: upgrade baseline must contain exactly 16 Phase 1-4 migration files.' }

$envNames = @('LOCAL_SUPABASE_URL','LOCAL_SUPABASE_ANON_KEY','LOCAL_SUPABASE_SECRET_KEY','LOCAL_SUPABASE_PORT','LOCAL_SUPABASE_PROJECT_ID','LOCAL_SUPABASE_DB_CONTAINER','LOCAL_MAILPIT_URL','AI_PROVIDER','EMAIL_ENABLED','PHASE5_EMAIL_PROVIDER','PHASE5_GATE_A','PHASE4_SAMPLE_PDF_PATH','PHASE5_UPGRADE_SNAPSHOT_PATH','SUPABASE_TELEMETRY_DISABLED')
$oldEnv = @{}; foreach ($name in $envNames) { $oldEnv[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
$snapshotPath = Join-Path $repoRoot ('.tmp\phase5-upgrade-' + [guid]::NewGuid().ToString('N') + '.json')
$samplePath = Join-Path $repoRoot ('.tmp\phase5-approved-synthetic-' + [guid]::NewGuid().ToString('N') + '.pdf')
try {
  Push-Location $replayRoot
  try {
    $statusResult = Invoke-NativeCapture $cli @('status','--output','json')
    $statusText = $statusResult.Lines -join "`n"; $jsonStart = $statusText.IndexOf('{')
    if ($statusResult.ExitCode -ne 0 -or $jsonStart -lt 0) { throw 'Safety stop: local target could not be reverified before clean Phase 1-4 reset.' }
    $current = $statusText.Substring($jsonStart) | ConvertFrom-Json
    if ([string]$current.API_URL -ne $expectedApi -or [string]$current.DB_URL -ne $expectedDb) { throw 'Safety stop: local reset target changed.' }
    $readResetStatus = {
      $result = Invoke-NativeCapture $cli @('status','--output','json')
      if ($result.ExitCode -ne 0) { return [pscustomobject]@{ ExitCode = $result.ExitCode; API_URL = ''; DB_URL = '' } }
      $output = $result.Lines -join "`n"; $start = $output.IndexOf('{')
      if ($start -lt 0) { throw 'Safety stop: immediate pre-reset CLI status JSON was missing.' }
      try { $parsed = $output.Substring($start) | ConvertFrom-Json } catch { throw 'Safety stop: immediate pre-reset CLI status JSON was invalid.' }
      return [pscustomobject]@{ ExitCode = 0; API_URL = [string]$parsed.API_URL; DB_URL = [string]$parsed.DB_URL }
    }.GetNewClosure()
    $readResetContainer = {
      $result = Invoke-NativeCapture 'docker.exe' @('inspect','--format','{{json .Config.Labels}}',$expectedContainer)
      if ($result.ExitCode -ne 0) { return [pscustomobject]@{ ExitCode = $result.ExitCode; ProjectId = '' } }
      try { $containerLabels = ($result.Lines -join '').Trim() | ConvertFrom-Json } catch { throw 'Safety stop: immediate pre-reset Docker labels were invalid.' }
      return [pscustomobject]@{ ExitCode = 0; ProjectId = [string]$containerLabels.'com.supabase.cli.project' }
    }.GetNewClosure()
    $resetAction = { Invoke-NativeCapture $cli @('db','reset','--yes') }.GetNewClosure()
    $reset = Invoke-VerifiedPhase5DisposableReset -ReplayRoot $replayRoot -ExpectedProject $expectedProject -ExpectedApi $expectedApi -ExpectedDb $expectedDb -ReadStatus $readResetStatus -ReadContainerProject $readResetContainer -Reset $resetAction
    $history = Invoke-NativeCapture 'docker.exe' @('exec',$expectedContainer,'psql','-U','postgres','-d','postgres','-Atc','select version from supabase_migrations.schema_migrations order by version;')
    $versions = @($history.Lines | ForEach-Object { $_.Trim() } | Where-Object { $_ -match '^\d{14}$' })
    $expectedBaseline = @($phase1To4 | ForEach-Object { $_.Substring(0,14) } | Sort-Object)
    if ($history.ExitCode -ne 0 -or ($versions -join ',') -ne ($expectedBaseline -join ',')) { throw 'Phase 1-4 baseline migration history was not exactly the reviewed 16 versions.' }
  } finally { Pop-Location }

  $publishable = [string]$status.PUBLISHABLE_KEY; if (-not $publishable) { $publishable = [string]$status.ANON_KEY }
  $secret = [string]$status.SECRET_KEY; if (-not $secret) { $secret = [string]$status.SERVICE_ROLE_KEY }
  if (-not $publishable -or -not $secret -or -not $status.MAILPIT_URL) { throw 'Disposable synthetic test credentials or Mailpit endpoint are unavailable.' }
  $env:LOCAL_SUPABASE_URL=$expectedApi; $env:LOCAL_SUPABASE_ANON_KEY=$publishable; $env:LOCAL_SUPABASE_SECRET_KEY=$secret
  $env:LOCAL_SUPABASE_PORT='57341'; $env:LOCAL_SUPABASE_PROJECT_ID=$expectedProject; $env:LOCAL_SUPABASE_DB_CONTAINER=$expectedContainer; $env:LOCAL_MAILPIT_URL=[string]$status.MAILPIT_URL
  $env:AI_PROVIDER='mock'; $env:EMAIL_ENABLED='false'; $env:PHASE5_EMAIL_PROVIDER='mock'; $env:PHASE5_GATE_A=''
  $env:PHASE4_SAMPLE_PDF_PATH=$samplePath; $env:PHASE5_UPGRADE_SNAPSHOT_PATH=$snapshotPath; $env:SUPABASE_TELEMETRY_DISABLED='1'
  Write-Host "Verified populated-upgrade target: $expectedProject ($expectedApi); applying Phase 1-4 clean baseline first."
  $oldPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference='Continue'
    & node (Join-Path $repoRoot 'tests\integration\phase1-identity.mjs'); if ($LASTEXITCODE -ne 0) { throw 'Phase 1 populated-upgrade regression failed.' }
    & node (Join-Path $repoRoot 'tests\integration\phase2-core.mjs'); if ($LASTEXITCODE -ne 0) { throw 'Phase 2 populated-upgrade regression failed.' }
    & node --conditions=react-server --import tsx (Join-Path $repoRoot 'tests\integration\phase3-generation.mjs'); if ($LASTEXITCODE -ne 0) { throw 'Phase 3 populated-upgrade regression failed.' }
    & node --conditions=react-server --import tsx (Join-Path $repoRoot 'tests\integration\phase4-approval-pdf.mjs'); if ($LASTEXITCODE -ne 0) { throw 'Phase 4 synthetic population failed before Phase 5 upgrade.' }
    & node (Join-Path $repoRoot 'tests\integration\phase5-upgrade-check.mjs') snapshot
    if ($LASTEXITCODE -ne 0) { throw 'Could not capture exact populated Phase 4 row/snapshot/artifact fingerprints.' }
  } finally { $ErrorActionPreference=$oldPreference }

  foreach ($name in $phase5) { Copy-Item -LiteralPath (Join-Path $repoMigrationDir $name) -Destination (Join-Path $migrationDir $name) -Force }
  Push-Location $replayRoot
  try {
    $up = Invoke-NativeCapture $cli @('migration','up')
    if ($up.ExitCode -ne 0) { throw 'Phase 5 additive migration upgrade failed on the populated disposable Phase 4 database.' }
    $history = Invoke-NativeCapture 'docker.exe' @('exec',$expectedContainer,'psql','-U','postgres','-d','postgres','-Atc','select version from supabase_migrations.schema_migrations order by version;')
    $versions = @($history.Lines | ForEach-Object { $_.Trim() } | Where-Object { $_ -match '^\d{14}$' })
    $expectedVersions = @($allExpected | ForEach-Object { $_.Substring(0,14) } | Sort-Object)
    if ($history.ExitCode -ne 0 -or ($versions -join ',') -ne ($expectedVersions -join ',')) { throw 'Populated upgrade migration history did not contain exactly all 22 Phase 1-5 versions.' }
  } finally { Pop-Location }
  & node (Join-Path $repoRoot 'tests\integration\phase5-upgrade-check.mjs') verify
  if ($LASTEXITCODE -ne 0) { throw 'Phase 5 populated upgrade changed existing row, snapshot or artifact fingerprints.' }
  Write-Host 'Populated Phase 4 to Phase 5 upgrade and exact preservation checks passed.'
} finally {
  foreach ($name in $envNames) { if ($null -eq $oldEnv[$name]) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue } else { [Environment]::SetEnvironmentVariable($name,[string]$oldEnv[$name],'Process') } }
  if (Test-Path -LiteralPath $snapshotPath -PathType Leaf) { Remove-Item -LiteralPath $snapshotPath -Force -ErrorAction SilentlyContinue }
  $publishable=$null; $secret=$null; $status=$null; $current=$null
}
