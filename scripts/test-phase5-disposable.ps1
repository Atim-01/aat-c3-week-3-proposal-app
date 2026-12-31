param([switch]$ResetDatabase)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'lib\phase5-reset-safety.psm1') -Force
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$replayRoot = Join-Path $repoRoot '.tmp\phase5-local-replay-20261231'
$expectedProject = 'proposal-platform-phase5-replay-20261231'
$expectedApi = 'http://127.0.0.1:57341'
$expectedDb = 'postgresql://postgres:postgres@127.0.0.1:57342/postgres'
$expectedApp = 'http://127.0.0.1:3002'
$expectedContainer = 'supabase_db_proposal-platform-phase5-replay-20261231'
$configPath = Join-Path $replayRoot 'supabase\config.toml'
if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) { throw 'Safety stop: the dedicated Phase 5 replay config is missing.' }
$config = Get-Content -LiteralPath $configPath -Raw
if ($config -notmatch ('(?m)^project_id\s*=\s*"' + [regex]::Escape($expectedProject) + '"') -or
    $config -notmatch '(?ms)^\[api\].*?^port\s*=\s*57341\s*$' -or
    $config -notmatch '(?ms)^\[db\].*?^port\s*=\s*57342\s*$') { throw 'Safety stop: Phase 5 project identity or unique loopback ports do not match.' }
if ((Get-NetTCPConnection -State Listen -LocalPort 3002,8289 -ErrorAction SilentlyContinue | Measure-Object).Count -gt 0) { throw 'Safety stop: a test port is already in use; no existing process was stopped.' }

$cli = Get-ChildItem -LiteralPath (Join-Path $repoRoot '.npm-cache\_npx') -Filter 'supabase.cmd' -File -Recurse -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\node_modules\\.bin\\supabase\.cmd$' } | Select-Object -First 1 -ExpandProperty FullName
if (-not $cli) { throw 'Pinned local Supabase CLI was not found in the project cache.' }
function Invoke-NativeCapture([string]$Executable, [string[]]$Arguments) {
  $old = $ErrorActionPreference
  try { $ErrorActionPreference = 'Continue'; $captured = @(& $Executable @Arguments 2>&1); $code = $LASTEXITCODE; $lines = @($captured | ForEach-Object { $_.ToString() }) }
  finally { $ErrorActionPreference = $old }
  [pscustomobject]@{ Lines = $lines; ExitCode = [int]$code }
}
Push-Location $replayRoot
try {
  $statusResult = Invoke-NativeCapture $cli @('status','--output','json')
  $statusText = $statusResult.Lines -join "`n"; $jsonStart = $statusText.IndexOf('{')
  if ($statusResult.ExitCode -ne 0 -or $jsonStart -lt 0) { throw 'Safety stop: the local Supabase runtime could not be verified; no test writes started.' }
  try { $status = $statusText.Substring($jsonStart) | ConvertFrom-Json } catch { throw 'Safety stop: local Supabase status JSON was not parseable.' }
  if ([string]$status.API_URL -ne $expectedApi -or [string]$status.DB_URL -ne $expectedDb) { throw 'Safety stop: the active API/database target differs from the dedicated Phase 5 stack.' }
} finally { Pop-Location }
$labelsText = (& docker.exe inspect --format '{{json .Config.Labels}}' $expectedContainer 2>$null).Trim()
if ($LASTEXITCODE -ne 0) { throw 'Safety stop: the disposable database container could not be identified.' }
try { $labels = $labelsText | ConvertFrom-Json } catch { throw 'Safety stop: database container labels were not parseable.' }
if ([string]$labels.'com.supabase.cli.project' -ne $expectedProject) { throw 'Safety stop: the database container label does not match the dedicated Phase 5 project.' }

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
$migrationDir = Join-Path $replayRoot 'supabase\migrations'
$repoMigrationDir = Join-Path $repoRoot 'supabase\migrations'
$expectedFiles = @($phase1To4 + $phase5)
foreach ($name in $phase1To4) {
  $source = Join-Path $repoMigrationDir $name
  if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Required prior migration is missing: $name" }
  $hash = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($hash -ne $baseline[$name]) { throw "Safety stop: an existing Phase 1-4 migration differs from its reviewed fingerprint: $name" }
}
foreach ($name in $phase5) {
  if (-not (Test-Path -LiteralPath (Join-Path $repoMigrationDir $name) -PathType Leaf)) { throw "Required additive Phase 5 migration is missing: $name" }
}
$repoFiles = @(Get-ChildItem -LiteralPath $repoMigrationDir -Filter '*.sql' -File | ForEach-Object Name | Sort-Object)
if (($repoFiles -join ',') -ne (@($expectedFiles | Sort-Object) -join ',')) { throw 'Safety stop: the repository migration directory does not contain exactly the reviewed 22 Phase 1-5 files.' }
$unexpectedCopies = @(Get-ChildItem -LiteralPath $migrationDir -Filter '*.sql' -File | Where-Object { $_.Name -notin $expectedFiles })
if ($unexpectedCopies.Count -gt 0) { throw 'Safety stop: the disposable migration directory contains unexpected SQL files.' }
foreach ($name in $expectedFiles) {
  $source = Join-Path $repoMigrationDir $name
  $destination = Join-Path $migrationDir $name
  if (Test-Path -LiteralPath $destination -PathType Leaf) {
    $destHash = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant()
    $sourceHash = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($destHash -ne $sourceHash -and $knownPriorPhase4[$name] -ne $destHash) { throw "Safety stop: disposable copy differs from the current file and known prior Phase 4 fingerprint: $name" }
  }
  Copy-Item -LiteralPath $source -Destination $destination -Force
}
$copiedFiles = @(Get-ChildItem -LiteralPath $migrationDir -Filter '*.sql' -File | ForEach-Object Name | Sort-Object)
if (($copiedFiles -join ',') -ne (@($expectedFiles | Sort-Object) -join ',')) { throw 'Safety stop: the disposable migration directory does not contain exactly the verified 22 migration files.' }
Write-Host 'Verified 16 unchanged Phase 1-4 migration fingerprints and staged six additive Phase 5 migrations in the disposable project.'

Push-Location $replayRoot
try {
  $verifiedAgain = Invoke-NativeCapture $cli @('status','--output','json')
  $verifiedText = $verifiedAgain.Lines -join "`n"; $verifiedJson = $verifiedText.IndexOf('{')
  if ($verifiedAgain.ExitCode -ne 0 -or $verifiedJson -lt 0) { throw 'Safety stop: the disposable target could not be reverified immediately before database operations.' }
  try { $verifiedStatus = $verifiedText.Substring($verifiedJson) | ConvertFrom-Json } catch { throw 'Safety stop: the immediate pre-write target response was not parseable.' }
  if ([string]$verifiedStatus.API_URL -ne $expectedApi -or [string]$verifiedStatus.DB_URL -ne $expectedDb) { throw 'Safety stop: immediate pre-write target did not match the dedicated Phase 5 project.' }
  if ($ResetDatabase) {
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
      try { $labels = ($result.Lines -join '').Trim() | ConvertFrom-Json } catch { throw 'Safety stop: immediate pre-reset Docker labels were invalid.' }
      return [pscustomobject]@{ ExitCode = 0; ProjectId = [string]$labels.'com.supabase.cli.project' }
    }.GetNewClosure()
    $resetAction = { Invoke-NativeCapture $cli @('db','reset','--yes') }.GetNewClosure()
    $reset = Invoke-VerifiedPhase5DisposableReset -ReplayRoot $replayRoot -ExpectedProject $expectedProject -ExpectedApi $expectedApi -ExpectedDb $expectedDb -ReadStatus $readResetStatus -ReadContainerProject $readResetContainer -Reset $resetAction
    Write-Host 'Reset only the verified disposable Phase 5 database before creating synthetic test data.'
  }
  $historyResult = Invoke-NativeCapture 'docker.exe' @('exec',$expectedContainer,'psql','-U','postgres','-d','postgres','-Atc','select version from supabase_migrations.schema_migrations order by version;')
  if ($historyResult.ExitCode -ne 0) { throw 'Could not inspect the verified disposable migration history before integration writes.' }
  $appliedVersions = @($historyResult.Lines | ForEach-Object { $_.Trim() } | Where-Object { $_ -match '^\d{14}$' })
  $expectedVersions = @($expectedFiles | ForEach-Object { $_.Substring(0,14) } | Sort-Object)
  if (($appliedVersions -join ',') -ne ($expectedVersions -join ',')) { throw 'Safety stop: the disposable database is not at exactly the 22-version Phase 5 test baseline.' }
  if ($ResetDatabase) { Write-Host 'Clean replay passed: all 22 Phase 1-5 migrations are applied and none are pending on the verified disposable database.' }
} finally { Pop-Location }
$publishable = [string]$status.PUBLISHABLE_KEY; if (-not $publishable) { $publishable = [string]$status.ANON_KEY }
$secret = [string]$status.SECRET_KEY; if (-not $secret) { $secret = [string]$status.SERVICE_ROLE_KEY }
if (-not $publishable -or -not $secret) { throw 'Safety stop: verified local test keys are unavailable.' }
if (-not $status.MAILPIT_URL) { throw 'Safety stop: the disposable local Mailpit endpoint is unavailable.' }

$names = @('NEXT_PUBLIC_SUPABASE_URL','NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY','SUPABASE_SECRET_KEY','APP_URL','NEXT_PUBLIC_APP_URL','AUTH_REDIRECT_ALLOWLIST','AI_PROVIDER','CLAUDE_MODEL_ID','CLAUDE_MAX_INPUT_TOKENS','CLAUDE_MAX_OUTPUT_TOKENS','CLAUDE_TIMEOUT_MS','CLAUDE_INPUT_PRICE_MICROS_PER_MILLION','CLAUDE_OUTPUT_PRICE_MICROS_PER_MILLION','EMAIL_ENABLED','PHASE5_EMAIL_PROVIDER','EMAIL_FROM','EMAIL_WEBHOOK_SECRET','DEMO_ALLOWED_RECIPIENTS','INNGEST_DEV','INNGEST_EVENT_KEY','INNGEST_SIGNING_KEY','INNGEST_BASE_URL','ANTHROPIC_API_KEY','CLAUDE_API_KEY','RESEND_API_KEY','NEXT_PHASE5_BUILD_DIR','SUPABASE_TELEMETRY_DISABLED','LOCAL_SUPABASE_URL','LOCAL_SUPABASE_ANON_KEY','LOCAL_SUPABASE_SECRET_KEY','LOCAL_SUPABASE_PORT','LOCAL_SUPABASE_PROJECT_ID','LOCAL_SUPABASE_DB_CONTAINER','LOCAL_MAILPIT_URL','PHASE5_APP_URL','PHASE5_GATE_A','PHASE4_SAMPLE_PDF_PATH')
$previous = @{}; foreach ($name in $names) { $previous[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
$next = $null; $inngest = $null
$logBase = '.tmp\phase5-test-' + [guid]::NewGuid().ToString('N')
$stdoutPath = Join-Path $repoRoot ($logBase + '.out.log'); $stderrPath = Join-Path $repoRoot ($logBase + '.err.log')
$inngestOut = Join-Path $repoRoot ($logBase + '-inngest.out.log'); $inngestErr = Join-Path $repoRoot ($logBase + '-inngest.err.log')
$samplePath = Join-Path $repoRoot ('.tmp\phase5-approved-synthetic-' + [guid]::NewGuid().ToString('N') + '.pdf')
try {
  $env:NEXT_PUBLIC_SUPABASE_URL = $expectedApi; $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = $publishable; $env:SUPABASE_SECRET_KEY = $secret
  $env:LOCAL_SUPABASE_URL = $expectedApi; $env:LOCAL_SUPABASE_ANON_KEY = $publishable; $env:LOCAL_SUPABASE_SECRET_KEY = $secret
  $env:LOCAL_SUPABASE_PORT = '57341'; $env:LOCAL_SUPABASE_PROJECT_ID = $expectedProject; $env:LOCAL_SUPABASE_DB_CONTAINER = $expectedContainer
  $env:LOCAL_MAILPIT_URL = [string]$status.MAILPIT_URL
  $env:APP_URL = $expectedApp; $env:NEXT_PUBLIC_APP_URL = $expectedApp; $env:PHASE5_APP_URL = $expectedApp
  $env:AUTH_REDIRECT_ALLOWLIST = $expectedApp
  $env:AI_PROVIDER = 'mock'; $env:CLAUDE_MODEL_ID = ''; $env:CLAUDE_MAX_INPUT_TOKENS = '12000'; $env:CLAUDE_MAX_OUTPUT_TOKENS = '4000'; $env:CLAUDE_TIMEOUT_MS = '45000'; $env:CLAUDE_INPUT_PRICE_MICROS_PER_MILLION = ''; $env:CLAUDE_OUTPUT_PRICE_MICROS_PER_MILLION = ''
  $env:EMAIL_ENABLED = 'false'; $env:PHASE5_EMAIL_PROVIDER = 'mock'; $env:EMAIL_FROM = ''; $env:EMAIL_WEBHOOK_SECRET = ''; $env:DEMO_ALLOWED_RECIPIENTS = ''
  $env:INNGEST_DEV = '1'; $env:INNGEST_EVENT_KEY = ''; $env:INNGEST_SIGNING_KEY = ''; $env:INNGEST_BASE_URL = 'http://127.0.0.1:8289'
  $env:ANTHROPIC_API_KEY = ''; $env:CLAUDE_API_KEY = ''; $env:RESEND_API_KEY = ''; $env:NEXT_PHASE5_BUILD_DIR = '.next-phase5-integration'; $env:SUPABASE_TELEMETRY_DISABLED = '1'
  $env:PHASE5_GATE_A = '1'; $env:PHASE4_SAMPLE_PDF_PATH = $samplePath
  $nodePath = (Get-Command node.exe).Source
  $next = Start-Process -FilePath $nodePath -ArgumentList @('node_modules/next/dist/bin/next','dev','--hostname','127.0.0.1','--port','3002') -WorkingDirectory $repoRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath
  $ready = $false
  for ($i=0; $i -lt 90; $i++) { if ($next.HasExited) { throw 'The isolated Next.js process exited before HTTP tests started.' }; try { $r=Invoke-WebRequest -Uri ($expectedApp+'/login') -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -eq 200) { $ready=$true; break } } catch { Start-Sleep -Milliseconds 500 } }
  if (-not $ready) { throw 'The isolated Next.js development application did not become ready.' }
  $inngestExe = Join-Path $repoRoot 'node_modules\inngest-cli\bin\inngest.exe'
  if (-not (Test-Path -LiteralPath $inngestExe -PathType Leaf)) { throw 'Pinned local Inngest CLI binary is unavailable.' }
  $inngest = Start-Process -FilePath $inngestExe -ArgumentList @('dev','--no-discovery','--sdk-url',($expectedApp+'/api/inngest'),'--port','8289') -WorkingDirectory $repoRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $inngestOut -RedirectStandardError $inngestErr
  $eventReady = $false
  for ($i=0; $i -lt 40; $i++) { if ($inngest.HasExited) { throw 'The local Inngest development server exited.' }; try { $r=Invoke-WebRequest -Uri 'http://127.0.0.1:8289' -UseBasicParsing -TimeoutSec 2; if ($r.StatusCode -ge 200 -and $r.StatusCode -lt 500) { $eventReady=$true; break } } catch { Start-Sleep -Milliseconds 500 } }
  if (-not $eventReady) { throw 'The isolated Inngest development server did not become ready on port 8289.' }
  Write-Host "Verified test target: $expectedProject ($expectedApi); app=$expectedApp; Inngest=http://127.0.0.1:8289; provider=mock; live email disabled."
  $oldPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference = 'Continue'
    & node (Join-Path $repoRoot 'tests\integration\phase1-identity.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Phase 1 authenticated identity and tenancy integration checks failed.' }
    & node (Join-Path $repoRoot 'tests\integration\phase2-core.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Phase 2 draft, lease, recovery and Storage integration checks failed.' }
    & node --conditions=react-server --import tsx (Join-Path $repoRoot 'tests\integration\phase3-generation.mjs')
    if ($LASTEXITCODE -ne 0) { throw 'Phase 3 generation, budget, worker and candidate integration checks failed.' }
    & node --conditions=react-server --import tsx (Join-Path $repoRoot 'tests\integration\phase4-approval-pdf.mjs')
    $testExit = $LASTEXITCODE
  }
  finally { $ErrorActionPreference = $oldPreference }
  if ($testExit -ne 0) { throw 'Phase 4/5 approval, PDF, authenticated HTTP and delivery integration tests failed.' }
  if (-not (Test-Path -LiteralPath $samplePath -PathType Leaf)) { throw 'Expected synthetic approved PDF sample was not produced.' }
  Write-Host "Preserved synthetic PDF for local review: $samplePath"
} finally {
  foreach ($ownedProcess in @($inngest,$next)) {
    if ($ownedProcess -and -not $ownedProcess.HasExited) {
      & taskkill.exe /PID ([string]$ownedProcess.Id) /T /F 2>$null | Out-Null
      try { Wait-Process -Id $ownedProcess.Id -Timeout 10 -ErrorAction SilentlyContinue } catch { }
    }
  }
  foreach ($name in $names) { if ($null -eq $previous[$name]) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue } else { [Environment]::SetEnvironmentVariable($name,[string]$previous[$name],'Process') } }
  foreach ($path in @($stdoutPath,$stderrPath,$inngestOut,$inngestErr)) { if (Test-Path -LiteralPath $path -PathType Leaf) { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue } }
  $publishable=$null; $secret=$null; $status=$null; $statusText=$null; $statusResult=$null
}
