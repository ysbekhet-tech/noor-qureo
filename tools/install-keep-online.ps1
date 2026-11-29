$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$script = Join-Path $root 'tools\keep-online.ps1'

$startupDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
New-Item -ItemType Directory -Path $startupDir -Force | Out-Null
$launcher = Join-Path $startupDir 'NoorKeepOnline.vbs'

$command = 'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}"' -f $script
$escaped = $command -replace '"', '""'
$text = 'Set ws = CreateObject("WScript.Shell")' + "`r`n" + ('ws.Run "{0}", 0, False' -f $escaped)
Set-Content -Path $launcher -Value $text -Encoding ascii -Force

Write-Host ("Startup launcher: " + $launcher)
