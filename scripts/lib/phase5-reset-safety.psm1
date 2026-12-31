function Invoke-VerifiedPhase5DisposableReset {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory)][string]$ReplayRoot,
    [Parameter(Mandatory)][string]$ExpectedProject,
    [Parameter(Mandatory)][string]$ExpectedApi,
    [Parameter(Mandatory)][string]$ExpectedDb,
    [Parameter(Mandatory)][scriptblock]$ReadStatus,
    [Parameter(Mandatory)][scriptblock]$ReadContainerProject,
    [Parameter(Mandatory)][scriptblock]$Reset
  )

  $apiUri = [uri]$ExpectedApi
  $dbUri = [uri]$ExpectedDb
  if (-not $apiUri.IsLoopback -or -not $dbUri.IsLoopback) {
    throw 'Safety stop: Phase 5 reset targets must both be loopback addresses.'
  }

  $resolvedReplayRoot = (Resolve-Path -LiteralPath $ReplayRoot -ErrorAction Stop).Path
  $configPath = Join-Path $resolvedReplayRoot 'supabase\config.toml'
  if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
    throw 'Safety stop: dedicated Phase 5 replay config is missing.'
  }
  $config = Get-Content -LiteralPath $configPath -Raw
  $apiPortPattern = '(?ms)^\[api\].*?^port\s*=\s*' + [regex]::Escape([string]$apiUri.Port) + '\s*$'
  $dbPortPattern = '(?ms)^\[db\].*?^port\s*=\s*' + [regex]::Escape([string]$dbUri.Port) + '\s*$'
  if ($config -notmatch ('(?m)^project_id\s*=\s*"' + [regex]::Escape($ExpectedProject) + '"') -or
      $config -notmatch $apiPortPattern -or $config -notmatch $dbPortPattern) {
    throw 'Safety stop: Phase 5 replay config does not match the expected loopback project and ports.'
  }

  Push-Location -LiteralPath $resolvedReplayRoot
  try {
    $status = & $ReadStatus
    if ($null -eq $status -or $null -eq $status.PSObject.Properties['ExitCode'] -or [int]$status.ExitCode -ne 0 -or
        [string]$status.API_URL -ne $ExpectedApi -or [string]$status.DB_URL -ne $ExpectedDb) {
      throw 'Safety stop: immediate pre-reset CLI API/database target did not match the disposable Phase 5 project.'
    }

    $container = & $ReadContainerProject
    if ($null -eq $container -or $null -eq $container.PSObject.Properties['ExitCode'] -or [int]$container.ExitCode -ne 0 -or
        [string]$container.ProjectId -ne $ExpectedProject) {
      throw 'Safety stop: immediate pre-reset database container label did not match the disposable Phase 5 project.'
    }

    $result = & $Reset
    if ($null -eq $result -or $null -eq $result.PSObject.Properties['ExitCode'] -or [int]$result.ExitCode -ne 0) {
      throw 'The verified disposable Phase 5 database reset command failed.'
    }
    return $result
  } finally {
    Pop-Location
  }
}

Export-ModuleMember -Function Invoke-VerifiedPhase5DisposableReset
