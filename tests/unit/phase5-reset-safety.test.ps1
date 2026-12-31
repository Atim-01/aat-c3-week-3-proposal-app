$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot '..\..\scripts\lib\phase5-reset-safety.psm1') -Force

$root = Join-Path ([IO.Path]::GetTempPath()) ('phase5-reset-safety-' + [guid]::NewGuid().ToString('N'))
$configDirectory = Join-Path $root 'supabase'
$configPath = Join-Path $configDirectory 'config.toml'
$expectedProject = 'proposal-platform-phase5-replay-20261231'
$expectedApi = 'http://127.0.0.1:57341'
$expectedDb = 'postgresql://postgres:postgres@127.0.0.1:57342/postgres'
New-Item -ItemType Directory -Path $configDirectory -Force | Out-Null
@'
project_id = "proposal-platform-phase5-replay-20261231"

[api]
port = 57341

[db]
port = 57342
'@ | Set-Content -LiteralPath $configPath -Encoding utf8

function New-MockResetCallbacks([hashtable]$State) {
  $readStatus = {
    $State.WorkingDirectory = (Get-Location).Path
    [pscustomobject]@{ ExitCode = $State.StatusExit; API_URL = $State.Api; DB_URL = $State.Db }
  }.GetNewClosure()
  $readContainer = {
    [pscustomobject]@{ ExitCode = $State.ContainerExit; ProjectId = $State.Project }
  }.GetNewClosure()
  $reset = {
    $State.ResetCalls++
    [pscustomobject]@{ ExitCode = $State.ResetExit }
  }.GetNewClosure()
  [pscustomobject]@{ ReadStatus = $readStatus; ReadContainer = $readContainer; Reset = $reset }
}

function Assert-BlockedWithoutReset([string]$Name, [string]$ReplayRoot, [string]$Project, [string]$Api, [string]$Db, [hashtable]$State) {
  $callbacks = New-MockResetCallbacks $State
  $before = $State.ResetCalls
  $blocked = $false
  try {
    Invoke-VerifiedPhase5DisposableReset -ReplayRoot $ReplayRoot -ExpectedProject $Project -ExpectedApi $Api -ExpectedDb $Db -ReadStatus $callbacks.ReadStatus -ReadContainerProject $callbacks.ReadContainer -Reset $callbacks.Reset | Out-Null
  } catch { $blocked = $true }
  if (-not $blocked) { throw "${Name}: mismatched target was not blocked." }
  if ($State.ResetCalls -ne $before) { throw "${Name}: mocked reset callback ran for a rejected target." }
  Write-Output "$Name blocked before reset."
}

try {
  $state = @{ Api = $expectedApi; Db = $expectedDb; Project = $expectedProject; StatusExit = 0; ContainerExit = 0; ResetExit = 0; ResetCalls = 0; WorkingDirectory = '' }
  $callbacks = New-MockResetCallbacks $state
  $result = Invoke-VerifiedPhase5DisposableReset -ReplayRoot $root -ExpectedProject $expectedProject -ExpectedApi $expectedApi -ExpectedDb $expectedDb -ReadStatus $callbacks.ReadStatus -ReadContainerProject $callbacks.ReadContainer -Reset $callbacks.Reset
  if ($result.ExitCode -ne 0 -or $state.ResetCalls -ne 1) { throw 'Matching disposable target did not invoke the mocked reset exactly once.' }
  if (-not [string]::Equals($state.WorkingDirectory, (Resolve-Path -LiteralPath $root).Path, [StringComparison]::OrdinalIgnoreCase)) { throw 'Mocked reset checks did not execute from the dedicated replay root.' }
  Write-Output 'Matching disposable project reached the mocked reset exactly once from its replay root.'

  $state.ResetCalls = 0; $state.Api = 'http://127.0.0.1:55431'; $state.Db = 'postgresql://postgres:postgres@127.0.0.1:55432/postgres'
  Assert-BlockedWithoutReset 'Owner-local API/database target' $root $expectedProject $expectedApi $expectedDb $state

  $state.ResetCalls = 0; $state.Api = $expectedApi; $state.Db = $expectedDb; $state.Project = 'proposal-platform-phase1-local'
  Assert-BlockedWithoutReset 'Owner-local Docker project label' $root $expectedProject $expectedApi $expectedDb $state

  $state.ResetCalls = 0; $state.Project = $expectedProject; $state.StatusExit = 1
  Assert-BlockedWithoutReset 'Unavailable CLI status' $root $expectedProject $expectedApi $expectedDb $state

  $wrongConfigRoot = Join-Path $root 'wrong-project'
  $wrongConfigDirectory = Join-Path $wrongConfigRoot 'supabase'
  New-Item -ItemType Directory -Path $wrongConfigDirectory -Force | Out-Null
  @'
project_id = "proposal-platform-phase1-local"

[api]
port = 57341

[db]
port = 57342
'@ | Set-Content -LiteralPath (Join-Path $wrongConfigDirectory 'config.toml') -Encoding utf8
  $state.ResetCalls = 0; $state.StatusExit = 0
  Assert-BlockedWithoutReset 'Mismatched project config' $wrongConfigRoot $expectedProject $expectedApi $expectedDb $state

  $state.ResetCalls = 0
  Assert-BlockedWithoutReset 'Non-loopback target' $root $expectedProject 'https://example.supabase.co' $expectedDb $state
  Write-Output 'All mocked Phase 5 reset-safety regression checks passed; no database command was executed.'
} finally {
  if (Test-Path -LiteralPath $configPath -PathType Leaf) { Remove-Item -LiteralPath $configPath -Force }
  $wrongConfigPath = Join-Path $root 'wrong-project\supabase\config.toml'
  if (Test-Path -LiteralPath $wrongConfigPath -PathType Leaf) { Remove-Item -LiteralPath $wrongConfigPath -Force }
  foreach ($emptyDirectory in @((Join-Path $root 'wrong-project\supabase'), (Join-Path $root 'wrong-project'), $configDirectory, $root)) {
    if (Test-Path -LiteralPath $emptyDirectory -PathType Container) { Remove-Item -LiteralPath $emptyDirectory -Force -ErrorAction SilentlyContinue }
  }
}
