function ConvertFrom-SupabaseMigrationHistory {
  [CmdletBinding()]
  param([Parameter(Mandatory)][AllowEmptyString()][string[]]$Lines)

  $rows = New-Object 'System.Collections.Generic.List[object]'
  $text = $Lines -join [Environment]::NewLine
  $jsonStart = $text.IndexOf('{')
  if ($jsonStart -ge 0) {
    try {
      $payload = $text.Substring($jsonStart) | ConvertFrom-Json -ErrorAction Stop
      if ($payload.migrations -is [System.Array]) {
        foreach ($migration in $payload.migrations) {
          $localVersion = [string]$migration.local
          $remoteVersion = [string]$migration.remote
          $time = [string]$migration.time
          if ($localVersion -match '^\d{14}$' -and $time -match '^\d{4}-\d{2}-\d{2} ') {
            $rows.Add([pscustomobject]@{ Local=$localVersion; Remote=$remoteVersion.Trim(); Time=$time })
          }
        }
        if ($rows.Count -gt 0) { return $rows.ToArray() }
      }
    }
    catch { }
  }
  foreach ($line in $Lines) {
    $trimmedLine = $line.Trim()
    $columns = @($trimmedLine.Trim('|').Split('|'))
    if ($columns.Count -ne 3) { continue }
    $localVersion = $columns[0].Trim().Trim('`').Trim()
    $remoteVersion = $columns[1].Trim().Trim('`').Trim()
    $time = $columns[2].Trim().Trim('`').Trim()
    if ($localVersion -notmatch '^\d{14}$' -or $time -notmatch '^\d{4}-\d{2}-\d{2} ') { continue }
    $rows.Add([pscustomobject]@{
      Local = $localVersion
      Remote = $remoteVersion
      Time = $time
    })
  }
  if ($rows.Count -eq 0) { throw 'No Supabase migration-history table rows were found in the CLI output.' }
  return $rows.ToArray()
}

function Get-SupabaseMigrationState {
  [CmdletBinding()]
  param([Parameter(Mandatory)][AllowEmptyString()][string[]]$Lines)

  $rows = @(ConvertFrom-SupabaseMigrationHistory -Lines $Lines)
  $applied = @($rows | Where-Object { $_.Remote -match '^\d{14}$' } | ForEach-Object { $_.Remote } | Sort-Object -Unique)
  $pending = @($rows | Where-Object { $_.Local -match '^\d{14}$' -and [string]::IsNullOrWhiteSpace($_.Remote) } | ForEach-Object { $_.Local } | Sort-Object -Unique)
  return [pscustomobject]@{ Applied = $applied; Pending = $pending }
}

function Get-SupabasePendingMigrationVersions {
  [CmdletBinding()]
  param([Parameter(Mandatory)][AllowEmptyString()][string[]]$Lines)

  try {
    $state = Get-SupabaseMigrationState -Lines $Lines
    return @($state.Pending)
  }
  catch {
    $text = $Lines -join [Environment]::NewLine
    if ($text -match '(?i)remote database is up to date|no migrations to apply|nothing to push') { return @() }
    $versions = @([regex]::Matches($text, '(?<!\d)\d{14}(?!\d)') | ForEach-Object { $_.Value } | Sort-Object -Unique)
    if ($versions.Count -eq 0) { throw 'No migration versions could be parsed from the Supabase output.' }
    return $versions
  }
}
