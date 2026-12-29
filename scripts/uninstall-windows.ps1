param(
  [string]$TaskName = 'DSH-CodexResetNotifierWatchdog',
  [switch]$StopDaemon
)

$ErrorActionPreference = 'Stop'
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}
if ($StopDaemon) {
  $projectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
  $lock = Join-Path $projectRoot 'data\daemon.lock'
  if (Test-Path -LiteralPath $lock) {
    $owner = Get-Content -LiteralPath $lock -Raw | ConvertFrom-Json
    if ($owner.pid) {
      Stop-Process -Id ([int]$owner.pid) -Force -ErrorAction SilentlyContinue
    }
  }
}
Write-Output ("Task {0} removed={1}" -f $TaskName, (-not (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)))
