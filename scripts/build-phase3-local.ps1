$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$expectedProject = 'proposal-platform-phase1-local'
$expectedApi = 'http://127.0.0.1:55431'
$config = Get-Content -LiteralPath (Join-Path $repoRoot 'supabase\config.toml') -Raw
if ($config -notmatch ('(?m)^project_id\s*=\s*"' + [regex]::Escape($expectedProject) + '"')) { throw 'Local build stopped: repository Supabase project ID did not match.' }

$cli = Get-ChildItem -LiteralPath (Join-Path $repoRoot '.npm-cache\_npx') -Filter 'supabase.cmd' -File -Recurse -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match '\\node_modules\\.bin\\supabase\.cmd$' } |
  Select-Object -First 1 -ExpandProperty FullName
if (-not $cli) { throw 'Pinned Supabase CLI 3.8.0 is not cached; local build settings could not be verified.' }

$names = @('NEXT_PUBLIC_SUPABASE_URL','NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY','SUPABASE_SECRET_KEY','APP_URL','AUTH_REDIRECT_ALLOWLIST','AI_PROVIDER','AI_MOCK_FIXTURE','ANTHROPIC_API_KEY','CLAUDE_MODEL_ID','CLAUDE_MAX_INPUT_TOKENS','CLAUDE_MAX_OUTPUT_TOKENS','CLAUDE_TIMEOUT_MS','CLAUDE_INPUT_PRICE_MICROS_PER_MILLION','CLAUDE_OUTPUT_PRICE_MICROS_PER_MILLION','INNGEST_DEV','INNGEST_EVENT_KEY','INNGEST_SIGNING_KEY','EMAIL_ENABLED','SUPABASE_TELEMETRY_DISABLED','NEXT_PHASE3_BUILD_DIR')
$previous = @{}
foreach ($name in $names) { $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
$nativePreferenceWasSet = Test-Path variable:PSNativeCommandUseErrorActionPreference
$previousNativePreference = $null
if ($nativePreferenceWasSet) { $previousNativePreference = $PSNativeCommandUseErrorActionPreference; $PSNativeCommandUseErrorActionPreference = $false }
$env:SUPABASE_TELEMETRY_DISABLED = '1'
try {
  Push-Location $repoRoot
  try {
    $statusLines = & $cli status --output json 2>$null
    $exit = $LASTEXITCODE
    $statusText = $statusLines -join "`n"
    $jsonStart = $statusText.IndexOf('{')
    if ($exit -ne 0 -or $jsonStart -lt 0) { throw 'Local build stopped: Supabase status was not available.' }
    try { $status = $statusText.Substring($jsonStart) | ConvertFrom-Json } catch { throw 'Local build stopped: Supabase status was not parseable.' }
    if ([string]$status.API_URL -ne $expectedApi) { throw 'Local build stopped: Supabase did not confirm the exact isolated local API target.' }
    $publishableKey = [string]$status.PUBLISHABLE_KEY
    if (-not $publishableKey) { $publishableKey = [string]$status.ANON_KEY }
    $secretKey = [string]$status.SECRET_KEY
    if (-not $secretKey) { $secretKey = [string]$status.SERVICE_ROLE_KEY }
    if (-not $publishableKey -or -not $secretKey) { throw 'Local build stopped: local Supabase credentials were unavailable.' }

    $env:NEXT_PUBLIC_SUPABASE_URL = $expectedApi
    $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = $publishableKey
    $env:SUPABASE_SECRET_KEY = $secretKey
    $env:APP_URL = 'http://127.0.0.1:3001'
    $env:AUTH_REDIRECT_ALLOWLIST = 'http://127.0.0.1:3001'
    $env:AI_PROVIDER = 'mock'
    $env:AI_MOCK_FIXTURE = 'valid'
    $env:ANTHROPIC_API_KEY = ''
    $env:CLAUDE_MODEL_ID = ''
    $env:CLAUDE_MAX_INPUT_TOKENS = '12000'
    $env:CLAUDE_MAX_OUTPUT_TOKENS = '4000'
    $env:CLAUDE_TIMEOUT_MS = '45000'
    $env:CLAUDE_INPUT_PRICE_MICROS_PER_MILLION = ''
    $env:CLAUDE_OUTPUT_PRICE_MICROS_PER_MILLION = ''
    $env:INNGEST_DEV = ''
    $env:INNGEST_EVENT_KEY = ''
    $env:INNGEST_SIGNING_KEY = ''
    $env:EMAIL_ENABLED = 'false'
    # Keep the production-build output isolated from a local dev server using .next.
    $env:NEXT_PHASE3_BUILD_DIR = '.next-phase3-validation'
    Write-Host "Verified local Supabase target: $expectedProject ($expectedApi)"
    Write-Host 'Building with process-only local Supabase settings and the synthetic mock provider.'
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'The local-settings production build failed.' }
  } finally { Pop-Location }
} finally {
  foreach ($name in $names) {
    if ($null -eq $previous[$name]) { Remove-Item -Path "Env:$name" -ErrorAction SilentlyContinue }
    else { [Environment]::SetEnvironmentVariable($name, [string]$previous[$name], 'Process') }
  }
  if ($nativePreferenceWasSet) { $PSNativeCommandUseErrorActionPreference = $previousNativePreference }
  $publishableKey = $null; $secretKey = $null; $status = $null; $statusLines = $null; $statusText = $null
}
