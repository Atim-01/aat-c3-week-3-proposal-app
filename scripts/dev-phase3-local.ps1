param(
  [ValidateSet('valid','delayed','timeout','reject','budget-exhausted','malformed','missing-section','unexpected-section','duplicate-section','unsupported-claim')]
  [string]$MockFixture = 'valid'
)

$ErrorActionPreference = 'Stop'
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$expectedApi = 'http://127.0.0.1:55431'
$expectedApp = 'http://127.0.0.1:3001'
$environmentNames = @(
  'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY',
  'APP_URL', 'AUTH_REDIRECT_ALLOWLIST', 'AI_PROVIDER', 'AI_MOCK_FIXTURE', 'ANTHROPIC_API_KEY',
  'CLAUDE_MODEL_ID', 'CLAUDE_INPUT_PRICE_MICROS_PER_MILLION', 'CLAUDE_OUTPUT_PRICE_MICROS_PER_MILLION',
  'INNGEST_DEV', 'INNGEST_EVENT_KEY', 'INNGEST_SIGNING_KEY', 'EMAIL_ENABLED'
)
$previousEnvironment = @{}
foreach ($name in $environmentNames) { $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
$previousNativePreference = $null
$nativePreferenceWasSet = Test-Path variable:PSNativeCommandUseErrorActionPreference
if ($nativePreferenceWasSet) { $previousNativePreference = $PSNativeCommandUseErrorActionPreference; $PSNativeCommandUseErrorActionPreference = $false }

try {
  Push-Location $projectRoot
  try {
    $cliCache = Join-Path $projectRoot '.npm-cache'
    $statusOutput = & npm.cmd --cache $cliCache exec --yes --package supabase@3.8.0 -- supabase status --output json 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'Supabase local status failed. No application process was started.' }
    try { $status = ($statusOutput -join "`n") | ConvertFrom-Json } catch { throw 'Supabase local status was not parseable. No application process was started.' }
    $apiUrl = [string]$status.API_URL
    if ($apiUrl -ne $expectedApi) {
      throw 'Stopped before authentication: Supabase status did not confirm the exact isolated local API target.'
    }

    $publishableKey = [string]$status.PUBLISHABLE_KEY
    if (-not $publishableKey) { $publishableKey = [string]$status.ANON_KEY }
    if (-not $publishableKey) { $publishableKey = [string]$status.SUPABASE_ANON_KEY }
    $secretKey = [string]$status.SECRET_KEY
    if (-not $secretKey) { $secretKey = [string]$status.SERVICE_ROLE_KEY }
    if (-not $secretKey) { $secretKey = [string]$status.SUPABASE_SERVICE_ROLE_KEY }
    if (-not $publishableKey -or -not $secretKey) { throw 'Supabase status did not provide both local API keys. No application process was started.' }

    $env:NEXT_PUBLIC_SUPABASE_URL = $expectedApi
    $env:NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = $publishableKey
    $env:SUPABASE_SECRET_KEY = $secretKey
    $env:APP_URL = $expectedApp
    $env:AUTH_REDIRECT_ALLOWLIST = $expectedApp
    $env:AI_PROVIDER = 'mock'
    $env:AI_MOCK_FIXTURE = $MockFixture
    $env:ANTHROPIC_API_KEY = ''
    $env:CLAUDE_MODEL_ID = ''
    $env:CLAUDE_INPUT_PRICE_MICROS_PER_MILLION = ''
    $env:CLAUDE_OUTPUT_PRICE_MICROS_PER_MILLION = ''
    $env:INNGEST_DEV = '1'
    $env:INNGEST_EVENT_KEY = ''
    $env:INNGEST_SIGNING_KEY = ''
    $env:EMAIL_ENABLED = 'false'

    Write-Host "Verified local Supabase target: $expectedApi"
    Write-Host "Starting the isolated application at $expectedApp with the synthetic '$MockFixture' mock fixture."
    & npm.cmd run dev -- --hostname 127.0.0.1 --port 3001
    if ($LASTEXITCODE -ne 0) { throw 'The local application server exited with an error.' }
  }
  finally { Pop-Location }
}
finally {
  foreach ($name in $environmentNames) {
    if ($null -eq $previousEnvironment[$name]) { Remove-Item -Path "Env:$name" -ErrorAction SilentlyContinue }
    else { [Environment]::SetEnvironmentVariable($name, [string]$previousEnvironment[$name], 'Process') }
  }
  if ($nativePreferenceWasSet) { $PSNativeCommandUseErrorActionPreference = $previousNativePreference }
  $publishableKey = $null
  $secretKey = $null
  $status = $null
  $statusOutput = $null
}
