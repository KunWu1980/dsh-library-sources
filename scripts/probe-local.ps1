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

function Invoke-Bounded {
  param([string]$Exe, [string[]]$Arguments, [int]$TimeoutSeconds)
  Write-Output ("> $Exe $($Arguments -join ' ')")
  $process = Start-Process -FilePath $Exe -ArgumentList $Arguments -NoNewWindow -PassThru
  Wait-Process -Id $process.Id -Timeout $TimeoutSeconds -ErrorAction SilentlyContinue
  if (-not $process.HasExited) {
    Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
    throw "$Exe $($Arguments -join ' ') timed out after ${TimeoutSeconds}s and was killed"
  }
  # Start-Process under a hidden scheduled session can report an empty
  # ExitCode even after a clean exit; treat only non-empty non-zero as failure.
  $code = $process.ExitCode
  if ($null -ne $code -and $code -ne 0) {
    throw "$Exe $($Arguments -join ' ') failed with exit code $code"
  }
}

try {
  $node = (Get-Command node -ErrorAction Stop).Source
  Write-Output "=== $(Get-Date -Format o) cn-local source probe ==="

  # Start from the latest main and fail visibly on any pull or probe error.
  Invoke-Checked -Exe 'git' -Arguments @('pull', '--rebase', 'origin', 'main')
  Invoke-Bounded -Exe $node -Arguments @('scripts/validate.mjs') -TimeoutSeconds 60
  # node --test can hang when Task Scheduler runs it in a hidden session; run it
  # with a hard per-test timeout and an outer kill guard. A test failure or hang
  # must not block the weekly probe itself - code quality is gated by validate.yml.
  try {
    Invoke-Bounded -Exe $node -Arguments @('--test', '--test-timeout=60000', '--test-force-exit') -TimeoutSeconds 300
  } catch {
    # Code quality is gated by validate.yml; never block the weekly data probe.
    Write-Warning "test step failed or timed out, continuing with probe: $($_.Exception.Message)"
  }
  Invoke-Bounded -Exe $node -Arguments @('scripts/probe.mjs', '--timeout', '25000', '--concurrency', '4', '--vantage', 'cn-local', '--min-ok', '3') -TimeoutSeconds 900
  Invoke-Bounded -Exe $node -Arguments @('scripts/build-index.mjs') -TimeoutSeconds 60
  Invoke-Bounded -Exe $node -Arguments @('scripts/build-index.mjs', '--check') -TimeoutSeconds 60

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
