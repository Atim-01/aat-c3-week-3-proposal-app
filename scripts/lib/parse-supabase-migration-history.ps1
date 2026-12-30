function ConvertFrom-SupabaseMigrationHistory {
  [CmdletBinding()]
  param([Parameter(Mandatory)][AllowEmptyString()][string[]]$Lines)

  $rows = New-Object 'System.Collections.Generic.List[object]'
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
