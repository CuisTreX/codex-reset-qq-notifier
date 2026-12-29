param(
  [string]$TaskName = 'DSH-CodexResetNotifierWatchdog',
  [string]$NodePath = '',
  [string]$ProjectRoot = ''
)

$ErrorActionPreference = 'Stop'
if (-not $ProjectRoot) {
  $ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
}
if (-not $NodePath) {
  $NodePath = (Get-Command node -ErrorAction Stop).Source
}
$ensureScript = Join-Path $ProjectRoot 'scripts\ensure-running.mjs'
if (-not (Test-Path -LiteralPath $ensureScript)) {
  throw "Missing watchdog script: $ensureScript"
}
if (-not (Test-Path -LiteralPath $NodePath)) {
  throw "Missing Node executable: $NodePath"
}

$backupDir = Join-Path $ProjectRoot 'data\task-backup'
New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing) {
  $backup = Join-Path $backupDir ("{0}-{1}.xml" -f $TaskName, (Get-Date -Format 'yyyyMMdd-HHmmss'))
  Export-ScheduledTask -TaskName $TaskName | Set-Content -LiteralPath $backup -Encoding UTF8
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
} else {
  Set-Content -LiteralPath (Join-Path $backupDir ("{0}.absent" -f $TaskName)) -Value 'No task existed before first installation.' -Encoding ASCII
}

$arguments = '"{0}"' -f $ensureScript
$action = New-ScheduledTaskAction -Execute $NodePath -Argument $arguments -WorkingDirectory $ProjectRoot
$repeatTrigger = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(1)) `
  -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Days 3650)
$logonTrigger = New-ScheduledTaskTrigger -AtLogOn
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType S4U -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($repeatTrigger, $logonTrigger) `
  -Principal $principal -Settings $settings -Description 'Ensure the Codex reset QQ notifier daemon is running.' | Out-Null

$task = Get-ScheduledTask -TaskName $TaskName
[pscustomobject]@{
  TaskName = $task.TaskName
  State = [string]$task.State
  Execute = $NodePath
  Arguments = $arguments
  RepetitionMinutes = 1
} | ConvertTo-Json -Compress
