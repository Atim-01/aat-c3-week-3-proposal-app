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
if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) { throw 'Safety stop: dedicated Phase 5 replay config is missing.' }
$config = Get-Content -LiteralPath $configPath -Raw
if ($config -notmatch ('(?m)^project_id\s*=\s*"' + [regex]::Escape($expectedProject) + '"') -or
    $config -notmatch '(?ms)^\[api\].*?^port\s*=\s*57341\s*$' -or
    $config -notmatch '(?ms)^\[db\].*?^port\s*=\s*57342\s*$') {
  throw 'Safety stop: Phase 5 project identity or unique loopback ports do not match.'
}
if (Get-NetTCPConnection -State Listen -LocalPort 3002 -ErrorAction SilentlyContinue) { throw 'Safety stop: port 3002 is already in use; no existing process was stopped.' }

$cli = Get-ChildItem -LiteralPath (Join-Path $repoRoot '.npm-cache\_npx') -Filter 'supabase.cmd' -File -Recurse -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\node_modules\\.bin\\supabase\.cmd$' } | Select-Object -First 1 -ExpandProperty FullName
if (-not $cli) { throw 'Pinned local Supabase CLI was not found in the project cache.' }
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

$names = @('NEXT_PUBLIC_SUPABASE_URL','NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY','SUPABASE_SECRET_KEY','APP_URL','NEXT_PUBLIC_APP_URL','AI_PROVIDER','EMAIL_ENABLED','INNGEST_DEV','INNGEST_EVENT_KEY','INNGEST_SIGNING_KEY','INNGEST_BASE_URL','CLAUDE_API_KEY','NEXT_PHASE5_BUILD_DIR','SUPABASE_TELEMETRY_DISABLED','LOCAL_SUPABASE_URL','LOCAL_SUPABASE_ANON_KEY','LOCAL_SUPABASE_SECRET_KEY','LOCAL_SUPABASE_PORT','LOCAL_SUPABASE_PROJECT_ID','LOCAL_SUPABASE_DB_CONTAINER','PHASE5_APP_URL','PHASE5_GATE_A','PHASE4_SAMPLE_PDF_PATH')
$previous = @{}
foreach ($name in $names) { $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
$appProcess = $null
$samplePath = Join-Path $repoRoot ('.tmp\phase5-approved-synthetic-' + [guid]::NewGuid().ToString('N') + '.pdf')
$stdoutPath = Join-Path $repoRoot ('.tmp\phase5-next-' + [guid]::NewGuid().ToString('N') + '.out.log')
$stderrPath = Join-Path $repoRoot ('.tmp\phase5-next-' + [guid]::NewGuid().ToString('N') + '.err.log')
try {
  Push-Location $replayRoot
  try {
    $statusResult = Invoke-NativeCapture $cli @('status','--output','json')
    $statusText = $statusResult.Lines -join "`n"
    $jsonStart = $statusText.IndexOf('{')
    if ($statusResult.ExitCode -ne 0 -or $jsonStart -lt 0) { throw 'Safety stop: local Supabase runtime could not be verified; no writes were started.' }
    try { $status = $statusText.Substring($jsonStart) | ConvertFrom-Json } catch { throw 'Safety stop: local Supabase status JSON was not parseable.' }
    if ([string]$status.API_URL -ne $expectedApi -or [string]$status.DB_URL -ne $expectedDb) { throw 'Safety stop: running API/database target differs from the dedicated Phase 5 stack.' }
  } finally { Pop-Location }

  $labelsText = (& docker.exe inspect --format '{{json .Config.Labels}}' $expectedContainer 2>$null).Trim()
  if ($LASTEXITCODE -ne 0) { throw 'Safety stop: the disposable database container could not be identified.' }
  try { $labels = $labelsText | ConvertFrom-Json } catch { throw 'Safety stop: database container labels were not parseable.' }
  if ([string]$labels.'com.supabase.cli.project' -ne $expectedProject) { throw 'Safety stop: the local database container label does not match the dedicated Phase 5 project.' }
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
      try { $containerLabels = ($result.Lines -join '').Trim() | ConvertFrom-Json } catch { throw 'Safety stop: immediate pre-reset Docker labels were invalid.' }
      return [pscustomobject]@{ ExitCode = 0; ProjectId = [string]$containerLabels.'com.supabase.cli.project' }
    }.GetNewClosure()
    $resetAction = { Invoke-NativeCapture $cli @('db','reset','--yes') }.GetNewClosure()
    $reset = Invoke-VerifiedPhase5DisposableReset -ReplayRoot $replayRoot -ExpectedProject $expectedProject -ExpectedApi $expectedApi -ExpectedDb $expectedDb -ReadStatus $readResetStatus -ReadContainerProject $readResetContainer -Reset $resetAction
    Write-Host 'Reset only the verified disposable Phase 5 database before creating synthetic test data.'
  }
  $publishable = [string]$status.PUBLISHABLE_KEY
  if (-not $publishable) { $publishable = [string]$status.ANON_KEY }
  $secret = [string]$status.SECRET_KEY
  if (-not $secret) { $secret = [string]$status.SERVICE_ROLE_KEY }
  if (-not $publishable -or -not $secret) { throw 'Safety stop: the verified disposable stack did not provide local test keys.' }

  $env:NEXT_PUBLIC_SUPABASE_URL = $expectedApi; $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = $publishable; $env:SUPABASE_SECRET_KEY = $secret
  $env:LOCAL_SUPABASE_URL = $expectedApi; $env:LOCAL_SUPABASE_ANON_KEY = $publishable; $env:LOCAL_SUPABASE_SECRET_KEY = $secret
  $env:LOCAL_SUPABASE_PORT = '57341'; $env:LOCAL_SUPABASE_PROJECT_ID = $expectedProject; $env:LOCAL_SUPABASE_DB_CONTAINER = $expectedContainer
  $env:APP_URL = $expectedApp; $env:NEXT_PUBLIC_APP_URL = $expectedApp; $env:PHASE5_APP_URL = $expectedApp
  $env:AI_PROVIDER = 'mock'; $env:EMAIL_ENABLED = 'false'; $env:INNGEST_DEV = '1'; $env:INNGEST_EVENT_KEY = ''; $env:INNGEST_SIGNING_KEY = ''; $env:INNGEST_BASE_URL = 'http://127.0.0.1:8289'; $env:CLAUDE_API_KEY = ''
  $env:NEXT_PHASE5_BUILD_DIR = '.next-phase5-validation'; $env:SUPABASE_TELEMETRY_DISABLED = '1'; $env:PHASE5_GATE_A = '1'; $env:PHASE4_SAMPLE_PDF_PATH = $samplePath

  $nodePath = (Get-Command node.exe).Source
  $appProcess = Start-Process -FilePath $nodePath -ArgumentList @('node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port','3002') -WorkingDirectory $repoRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath
  $ready = $false
  for ($attempt = 0; $attempt -lt 40; $attempt++) {
    if ($appProcess.HasExited) { throw 'The isolated Next.js process exited before the HTTP test started.' }
    try {
      $response = Invoke-WebRequest -Uri ($expectedApp + '/login') -UseBasicParsing -TimeoutSec 2
      if ($response.StatusCode -eq 200) { $ready = $true; break }
    } catch { Start-Sleep -Milliseconds 500 }
  }
  if (-not $ready) { throw 'The isolated Next.js application did not become ready on port 3002.' }
  Write-Host "Verified HTTP test targets: $expectedProject / $expectedApi and $expectedApp. Provider=mock; live email disabled."
  $oldPreference = $ErrorActionPreference
  try {
    $ErrorActionPreference = 'Continue'
    & node --conditions=react-server --import tsx (Join-Path $repoRoot 'tests\integration\phase4-approval-pdf.mjs')
    $testExit = $LASTEXITCODE
  } finally { $ErrorActionPreference = $oldPreference }
  if ($testExit -ne 0) { throw 'Phase 4 Gate A worker/HTTP/fault integration failed.' }
  if (-not (Test-Path -LiteralPath $samplePath -PathType Leaf)) { throw 'Expected synthetic PDF sample was not produced.' }
  Write-Host "Preserved synthetic PDF for local review: $samplePath"
} finally {
  if ($appProcess -and -not $appProcess.HasExited) { Stop-Process -Id $appProcess.Id -Force -ErrorAction SilentlyContinue }
  foreach ($name in $names) {
    if ($null -eq $previous[$name]) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue }
    else { [Environment]::SetEnvironmentVariable($name, [string]$previous[$name], 'Process') }
  }
  if (Test-Path -LiteralPath $stdoutPath -PathType Leaf) { Remove-Item -LiteralPath $stdoutPath -Force }
  if (Test-Path -LiteralPath $stderrPath -PathType Leaf) { Remove-Item -LiteralPath $stderrPath -Force }
  $publishable = $null; $secret = $null; $status = $null; $statusText = $null; $statusResult = $null
}
