# Weekly cn-local probe for Windows Task Scheduler.
# Runs validation/tests, probes from the local Chinese network, rebuilds the
# index, commits changed artifacts and pushes to main. All output goes to
# .git\dsh-library-probe.log (not tracked). Exit code is non-zero on failure.
#
# Register once in an elevated-or-normal PowerShell that can create a task:
#   $script = (Resolve-Path '.\scripts\probe-local.ps1').Path
#   $arg = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`""
#   $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg
#   $trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Monday -At 10:30
#   $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
#   Register-ScheduledTask -TaskName 'DSH Library Sources Weekly Probe' -Action $action -Trigger $trigger -Settings $settings
$ErrorActionPreference = 'Stop'
$env:GIT_TERMINAL_PROMPT = '0'
$env:GCM_INTERACTIVE = 'never'

$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root
$log = Join-Path $root '.git\dsh-library-probe.log'
$transcript = $false
try {
  Start-Transcript -Path $log -Append | Out-Null
  $transcript = $true
} catch { }

function Invoke-Checked {
  param([string]$Exe, [string[]]$Arguments)
  & $Exe @Arguments
  if ($LASTEXITCODE -ne 0) {
    throw "$Exe $($Arguments -join ' ') failed with exit code $LASTEXITCODE"
  }
}

try {
  $node = (Get-Command node -ErrorAction Stop).Source
  Write-Output "=== $(Get-Date -Format o) cn-local source probe ==="

  # Start from the latest main and fail visibly on any pull or probe error.
  Invoke-Checked -Exe 'git' -Arguments @('pull', '--rebase', 'origin', 'main')
  Invoke-Checked -Exe $node -Arguments @('scripts/validate.mjs')
  Invoke-Checked -Exe $node -Arguments @('--test')
  Invoke-Checked -Exe $node -Arguments @('scripts/probe.mjs', '--timeout', '25000', '--concurrency', '4', '--vantage', 'cn-local', '--min-ok', '3')
  Invoke-Checked -Exe $node -Arguments @('scripts/build-index.mjs')
  Invoke-Checked -Exe $node -Arguments @('scripts/build-index.mjs', '--check')

  Invoke-Checked -Exe 'git' -Arguments @('add', '--', 'status.json', 'probe-history.json', 'dist/sources.json')
  & git diff --cached --quiet
  $diffCode = $LASTEXITCODE
  if ($diffCode -eq 0) {
    Write-Output 'No changes to commit.'
    exit 0
  }
  if ($diffCode -ne 1) { throw "git diff --cached --quiet exited with $diffCode" }

  $stamp = Get-Date -Format 'yyyy-MM-dd'
  Invoke-Checked -Exe 'git' -Arguments @('commit', '-m', "chore: cn-local source probe $stamp")
  Invoke-Checked -Exe 'git' -Arguments @('push', 'origin', 'main')
  Write-Output 'cn-local probe committed and pushed.'
} catch {
  Write-Error $_.Exception.Message
  exit 1
} finally {
  if ($transcript) {
    try { Stop-Transcript | Out-Null } catch { }
  }
}
