$ErrorActionPreference = "Stop"
$env:SUPABASE_TELEMETRY_DISABLED = "1"
$savedPreference = $ErrorActionPreference
$ErrorActionPreference = "Continue"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$cliCache = Join-Path $repoRoot ".npm-cache\_npx"
$cli = Get-ChildItem -LiteralPath $cliCache -Filter "supabase.cmd" -File -Recurse -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -match "\\node_modules\\.bin\\supabase\.cmd$" } |
  Select-Object -First 1 -ExpandProperty FullName
if (-not $cli) { throw "Pinned local Supabase CLI 3.8.0 is not cached. Run the documented Supabase CLI install/start command first." }
$cliVersion = & $cli --version 2>$null
if ($LASTEXITCODE -ne 0 -or $cliVersion.Trim() -ne "3.8.0") { throw "The cached Supabase CLI is not the required 3.8.0 version." }
$statusText = & $cli status --output json 2>$null
$statusExitCode = $LASTEXITCODE
$ErrorActionPreference = $savedPreference
$statusOutput = $statusText -join "`n"
$jsonStart = $statusOutput.IndexOf("{")
if ($jsonStart -lt 0) { throw "Local Supabase did not return its local status values. Start the pinned local project first." }
try { $status = $statusOutput.Substring($jsonStart) | ConvertFrom-Json }
catch { throw "Local Supabase returned unreadable status values. Start the pinned local project first." }
if (-not $status.API_URL -or -not $status.ANON_KEY) { throw "Local Supabase did not return its local API URL and anon key." }
$apiUri = [uri]$status.API_URL
if ($apiUri.Scheme -ne "http" -or $apiUri.Host -notin @("127.0.0.1", "localhost") -or $apiUri.Port -ne 55431) {
  throw "Safety stop: Phase 2 synthetic tests require the local API at 127.0.0.1:55431; no synthetic writes were started."
}
if ($statusExitCode -ne 0) { Write-Warning "Supabase reports a stopped service; core database tests will run, but Storage runtime checks may be unavailable." }
$env:LOCAL_SUPABASE_URL = $status.API_URL
$env:LOCAL_SUPABASE_ANON_KEY = $status.ANON_KEY
$env:LOCAL_MAILPIT_URL = $status.MAILPIT_URL
try {
  node tests/integration/phase2-core.mjs
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Remove-Item Env:LOCAL_SUPABASE_URL, Env:LOCAL_SUPABASE_ANON_KEY, Env:LOCAL_MAILPIT_URL -ErrorAction SilentlyContinue
}
