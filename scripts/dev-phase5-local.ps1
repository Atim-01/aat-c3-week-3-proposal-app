$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$replayRoot = Join-Path $repoRoot '.tmp\phase5-local-replay-20261231'
$expectedProject = 'proposal-platform-phase5-replay-20261231'
$expectedApi = 'http://127.0.0.1:57341'
$expectedDb = 'postgresql://postgres:postgres@127.0.0.1:57342/postgres'
$configPath = Join-Path $replayRoot 'supabase\config.toml'
if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) { throw 'Safety stop: the dedicated Phase 5 Supabase config is missing.' }
$config = Get-Content -LiteralPath $configPath -Raw
if ($config -notmatch ('(?m)^project_id\s*=\s*"' + [regex]::Escape($expectedProject) + '"') -or
    $config -notmatch '(?ms)^\[api\].*?^port\s*=\s*57341\s*$' -or
    $config -notmatch '(?ms)^\[db\].*?^port\s*=\s*57342\s*$') { throw 'Safety stop: the dedicated local project configuration changed.' }
if (Get-NetTCPConnection -State Listen -LocalPort 3002 -ErrorAction SilentlyContinue) { throw 'Port 3002 is in use. Stop here; no process was terminated.' }

$cli = Get-ChildItem -LiteralPath (Join-Path $repoRoot '.npm-cache\_npx') -Filter 'supabase.cmd' -File -Recurse -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\node_modules\\.bin\\supabase\.cmd$' } | Select-Object -First 1 -ExpandProperty FullName
if (-not $cli) { throw 'Pinned Supabase CLI was not found in the local cache.' }
function Invoke-NativeCapture([string]$Executable, [string[]]$Arguments) {
  $old = $ErrorActionPreference
  try { $ErrorActionPreference = 'Continue'; $lines = @(& $Executable @Arguments 2>&1); $code = $LASTEXITCODE }
  finally { $ErrorActionPreference = $old }
  [pscustomobject]@{ Lines = @($lines | ForEach-Object { $_.ToString() }); ExitCode = [int]$code }
}

$oldLocation = Get-Location
try {
  Set-Location $replayRoot
  $result = Invoke-NativeCapture $cli @('status','--output','json')
  $text = $result.Lines -join "`n"; $start = $text.IndexOf('{')
  if ($result.ExitCode -ne 0 -or $start -lt 0) { throw 'Safety stop: local Supabase status could not be verified.' }
  try { $status = $text.Substring($start) | ConvertFrom-Json } catch { throw 'Safety stop: local Supabase status JSON was invalid.' }
  if ([string]$status.API_URL -ne $expectedApi -or [string]$status.DB_URL -ne $expectedDb) { throw 'Safety stop: the active API or database is not the dedicated Phase 5 local target.' }
} finally { Set-Location $oldLocation }
$labelsText = (& docker.exe inspect --format '{{json .Config.Labels}}' 'supabase_db_proposal-platform-phase5-replay-20261231' 2>$null).Trim()
if ($LASTEXITCODE -ne 0) { throw 'Safety stop: local database container identity could not be checked.' }
try { $labels = $labelsText | ConvertFrom-Json } catch { throw 'Safety stop: local database labels were invalid.' }
if ([string]$labels.'com.supabase.cli.project' -ne $expectedProject) { throw 'Safety stop: the database container is not the dedicated Phase 5 project.' }
$publishable = [string]$status.PUBLISHABLE_KEY; if (-not $publishable) { $publishable = [string]$status.ANON_KEY }
$secret = [string]$status.SECRET_KEY; if (-not $secret) { $secret = [string]$status.SERVICE_ROLE_KEY }
if (-not $publishable -or -not $secret) { throw 'Safety stop: no verified local application keys were returned.' }

$names = @('NEXT_PUBLIC_SUPABASE_URL','NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY','SUPABASE_SECRET_KEY','APP_URL','NEXT_PUBLIC_APP_URL','AUTH_REDIRECT_ALLOWLIST','AI_PROVIDER','CLAUDE_MODEL_ID','CLAUDE_MAX_INPUT_TOKENS','CLAUDE_MAX_OUTPUT_TOKENS','CLAUDE_TIMEOUT_MS','CLAUDE_INPUT_PRICE_MICROS_PER_MILLION','CLAUDE_OUTPUT_PRICE_MICROS_PER_MILLION','EMAIL_ENABLED','PHASE5_EMAIL_PROVIDER','EMAIL_FROM','MAILPIT_API_URL','EMAIL_WEBHOOK_SECRET','DEMO_ALLOWED_RECIPIENTS','INNGEST_DEV','INNGEST_EVENT_KEY','INNGEST_SIGNING_KEY','INNGEST_BASE_URL','ANTHROPIC_API_KEY','CLAUDE_API_KEY','RESEND_API_KEY','SUPABASE_TELEMETRY_DISABLED')
$previous = @{}; foreach ($name in $names) { $previous[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
try {
  $env:NEXT_PUBLIC_SUPABASE_URL = $expectedApi; $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = $publishable; $env:SUPABASE_SECRET_KEY = $secret
  $env:APP_URL = 'http://127.0.0.1:3002'; $env:NEXT_PUBLIC_APP_URL = 'http://127.0.0.1:3002'; $env:AUTH_REDIRECT_ALLOWLIST = 'http://127.0.0.1:3002'
  $env:AI_PROVIDER = 'mock'; $env:CLAUDE_MODEL_ID = ''; $env:CLAUDE_MAX_INPUT_TOKENS = '12000'; $env:CLAUDE_MAX_OUTPUT_TOKENS = '4000'; $env:CLAUDE_TIMEOUT_MS = '45000'; $env:CLAUDE_INPUT_PRICE_MICROS_PER_MILLION = ''; $env:CLAUDE_OUTPUT_PRICE_MICROS_PER_MILLION = ''
  $env:EMAIL_ENABLED = 'true'; $env:PHASE5_EMAIL_PROVIDER = 'mock'; $env:EMAIL_FROM = 'Proposal Platform <proposal-platform@localhost>'; $env:MAILPIT_API_URL = 'http://127.0.0.1:57344'; $env:EMAIL_WEBHOOK_SECRET = ''; $env:DEMO_ALLOWED_RECIPIENTS = ''
  $env:INNGEST_DEV = '1'; $env:INNGEST_EVENT_KEY = ''; $env:INNGEST_SIGNING_KEY = ''; $env:INNGEST_BASE_URL = 'http://127.0.0.1:8289'
  $env:ANTHROPIC_API_KEY = ''; $env:CLAUDE_API_KEY = ''; $env:RESEND_API_KEY = ''; $env:SUPABASE_TELEMETRY_DISABLED = '1'
  Write-Host "Verified local target: $expectedProject at $expectedApi. Mock AI; invitation email is routed to local Mailpit at 127.0.0.1:57344."
  Write-Host 'Run `npm.cmd run inngest:dev:phase5` in a second terminal, then open http://127.0.0.1:3002.'
  & npm.cmd run dev -- --hostname 127.0.0.1 --port 3002
  if ($LASTEXITCODE -ne 0) { throw 'The local Phase 5 application server exited with an error.' }
} finally {
  foreach ($name in $names) {
    if ($null -eq $previous[$name]) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue }
    else { [Environment]::SetEnvironmentVariable($name,[string]$previous[$name],'Process') }
  }
  $publishable = $null; $secret = $null; $status = $null; $text = $null; $result = $null
}
