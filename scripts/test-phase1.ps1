$ErrorActionPreference = "Stop"
$env:SUPABASE_TELEMETRY_DISABLED = "1"
$savedPreference = $ErrorActionPreference
$ErrorActionPreference = "Continue"
$statusText = & npm.cmd --cache .npm-cache exec --yes --package supabase@3.8.0 -- supabase status --output json 2>$null
$ErrorActionPreference = $savedPreference
if ($LASTEXITCODE -ne 0) { throw "Local Supabase is not running. Start it with the pinned Supabase CLI first." }
$status = ($statusText -join "`n") | ConvertFrom-Json
$env:LOCAL_SUPABASE_URL = $status.API_URL
$env:LOCAL_SUPABASE_ANON_KEY = $status.ANON_KEY
$env:LOCAL_MAILPIT_URL = $status.MAILPIT_URL
try {
  node tests/integration/phase1-identity.mjs
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
  Remove-Item Env:LOCAL_SUPABASE_URL, Env:LOCAL_SUPABASE_ANON_KEY, Env:LOCAL_MAILPIT_URL -ErrorAction SilentlyContinue
}
