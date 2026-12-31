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
    $config -notmatch '(?ms)^\[db\].*?^port\s*=\s*57342\s*$') {
  throw 'Safety stop: disposable Phase 5 project identity or loopback ports do not match.'
}
$cli = Get-ChildItem -LiteralPath (Join-Path $repoRoot '.npm-cache\_npx') -Filter 'supabase.cmd' -File -Recurse -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\node_modules\\.bin\\supabase\.cmd$' } | Select-Object -First 1 -ExpandProperty FullName
if (-not $cli) { throw 'Pinned Supabase CLI was not found in the local cache.' }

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

$names = @('NEXT_PUBLIC_SUPABASE_URL','NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY','SUPABASE_SECRET_KEY','APP_URL','NEXT_PUBLIC_APP_URL','AUTH_REDIRECT_ALLOWLIST','AI_PROVIDER','CLAUDE_MODEL_ID','CLAUDE_MAX_INPUT_TOKENS','CLAUDE_MAX_OUTPUT_TOKENS','CLAUDE_TIMEOUT_MS','CLAUDE_INPUT_PRICE_MICROS_PER_MILLION','CLAUDE_OUTPUT_PRICE_MICROS_PER_MILLION','EMAIL_ENABLED','PHASE5_EMAIL_PROVIDER','EMAIL_FROM','EMAIL_WEBHOOK_SECRET','DEMO_ALLOWED_RECIPIENTS','INNGEST_DEV','INNGEST_EVENT_KEY','INNGEST_SIGNING_KEY','INNGEST_BASE_URL','CLAUDE_API_KEY','ANTHROPIC_API_KEY','RESEND_API_KEY','NEXT_PHASE5_BUILD_DIR','SUPABASE_TELEMETRY_DISABLED')
$previous = @{}
foreach ($name in $names) { $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
try {
  $oldLocation = Get-Location
  Set-Location $replayRoot
  try {
    $statusResult = Invoke-NativeCapture $cli @('status','--output','json')
    $statusText = $statusResult.Lines -join "`n"
    $jsonStart = $statusText.IndexOf('{')
    if ($statusResult.ExitCode -ne 0 -or $jsonStart -lt 0) { throw 'Safety stop: local Supabase status could not be verified.' }
    try { $status = $statusText.Substring($jsonStart) | ConvertFrom-Json } catch { throw 'Safety stop: local Supabase status JSON was not parseable.' }
    if ([string]$status.API_URL -ne $expectedApi -or [string]$status.DB_URL -ne $expectedDb) { throw 'Safety stop: live Supabase API and database do not match the dedicated local target.' }
  } finally { Set-Location $oldLocation }

  $publishable = [string]$status.PUBLISHABLE_KEY
  if (-not $publishable) { $publishable = [string]$status.ANON_KEY }
  $secret = [string]$status.SECRET_KEY
  if (-not $secret) { $secret = [string]$status.SERVICE_ROLE_KEY }
  if (-not $publishable -or -not $secret) { throw 'Safety stop: disposable local Supabase did not provide local application keys.' }

  $env:NEXT_PUBLIC_SUPABASE_URL = $expectedApi
  $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = $publishable
  $env:SUPABASE_SECRET_KEY = $secret
  $env:APP_URL = 'http://127.0.0.1:3002'
  $env:NEXT_PUBLIC_APP_URL = 'http://127.0.0.1:3002'
  $env:AUTH_REDIRECT_ALLOWLIST = 'http://127.0.0.1:3002'
  $env:AI_PROVIDER = 'mock'
  $env:CLAUDE_MODEL_ID = ''
  $env:CLAUDE_MAX_INPUT_TOKENS = '12000'
  $env:CLAUDE_MAX_OUTPUT_TOKENS = '4000'
  $env:CLAUDE_TIMEOUT_MS = '45000'
  $env:CLAUDE_INPUT_PRICE_MICROS_PER_MILLION = ''
  $env:CLAUDE_OUTPUT_PRICE_MICROS_PER_MILLION = ''
  $env:EMAIL_ENABLED = 'false'
  $env:PHASE5_EMAIL_PROVIDER = 'mock'
  $env:EMAIL_FROM = ''
  $env:EMAIL_WEBHOOK_SECRET = ''
  $env:DEMO_ALLOWED_RECIPIENTS = ''
  $env:INNGEST_DEV = '1'
  $env:INNGEST_EVENT_KEY = ''
  $env:INNGEST_SIGNING_KEY = ''
  $env:INNGEST_BASE_URL = 'http://127.0.0.1:8289'
  $env:CLAUDE_API_KEY = ''
  $env:ANTHROPIC_API_KEY = ''
  $env:RESEND_API_KEY = ''
  $env:NEXT_PHASE5_BUILD_DIR = '.next-phase5-validation'
  $env:SUPABASE_TELEMETRY_DISABLED = '1'
  Write-Host "Verified disposable target: $expectedProject ($expectedApi; $expectedDb). Building with local synthetic Supabase and mock provider only."
  $oldPreference = $ErrorActionPreference
  try { $ErrorActionPreference = 'Continue'; & npm.cmd run build; $buildExit = $LASTEXITCODE }
  finally { $ErrorActionPreference = $oldPreference }
  if ($buildExit -ne 0) { throw 'The local Phase 5 production build failed.' }
} finally {
  foreach ($name in $names) {
    if ($null -eq $previous[$name]) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue }
    else { [Environment]::SetEnvironmentVariable($name, [string]$previous[$name], 'Process') }
  }
  $publishable = $null; $secret = $null; $status = $null; $statusText = $null; $statusResult = $null
}
