$ErrorActionPreference = 'Stop'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'test-phase5-upgrade.ps1')
if ($LASTEXITCODE -ne 0) { throw "Populated Phase 4-to-5 upgrade validation failed (exit $LASTEXITCODE)." }
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'test-phase5-disposable.ps1') -ResetDatabase
if ($LASTEXITCODE -ne 0) { throw "Clean Phase 1-to-5 replay or synthetic integration validation failed (exit $LASTEXITCODE)." }
Write-Host 'Phase 5 integration passed: populated Phase 4 upgrade and clean Phase 1-5 replay with authenticated synthetic regressions.'
