param()

$ErrorActionPreference = 'SilentlyContinue'

$root = Split-Path -Parent $PSScriptRoot
$logsDir = Join-Path $root 'logs'
$dataDir = Join-Path $root 'data'
New-Item -ItemType Directory -Path $logsDir -Force | Out-Null
New-Item -ItemType Directory -Path $dataDir -Force | Out-Null

$watchLog = Join-Path $logsDir 'watchdog.log'
$serverOut = Join-Path $logsDir 'server.out.log'
$serverErr = Join-Path $logsDir 'server.err.log'
$tunnelOut = Join-Path $logsDir 'cloudflared.out.log'
$tunnelErr = Join-Path $logsDir 'cloudflared.err.log'
$urlFile = Join-Path $dataDir 'tunnel-url.txt'

$localAppData = [Environment]::GetFolderPath('LocalApplicationData')
$binDir = Join-Path $localAppData 'NoorKeepOnline'
New-Item -ItemType Directory -Path $binDir -Force | Out-Null
$cloudflared = Join-Path $binDir 'cloudflared.exe'
$tempSource = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Temp\opencode\cloudflared.exe'
if (-not (Test-Path $cloudflared) -and (Test-Path $tempSource)) {
  Copy-Item -Path $tempSource -Destination $cloudflared -Force
}
if (-not (Test-Path $cloudflared)) {
  $found = Get-Command cloudflared -ErrorAction SilentlyContinue
  if ($found) { $cloudflared = $found.Source }
}

function Write-Watch($message) {
  $line = '{0} {1}' -f (Get-Date -Format 'o'), $message
  Add-Content -Path $watchLog -Value $line -ErrorAction SilentlyContinue
}

function Test-Server {
  try {
    $response = Invoke-WebRequest -Uri 'http://127.0.0.1:3000/api/config' -UseBasicParsing -TimeoutSec 5 -ErrorAction Stop
    return ($response.StatusCode -eq 200)
  } catch {
    return $false
  }
}

function Test-Tunnel {
  return [bool](Get-Process -Name 'cloudflared' -ErrorAction SilentlyContinue)
}

function Start-ServerProcess {
  $env:TRUST_PROXY = '1'
  $env:COOKIE_SECURE = '1'
  Start-Process -FilePath 'node' -ArgumentList 'server.js' -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $serverOut -RedirectStandardError $serverErr -PassThru | Out-Null
}

function Start-TunnelProcess {
  if (-not (Test-Path $cloudflared)) {
    Write-Watch 'cloudflared.exe not found'
    return
  }
  Start-Process -FilePath $cloudflared -ArgumentList @('tunnel', '--no-autoupdate', '--url', 'http://localhost:3000') -WorkingDirectory $root -WindowStyle Hidden -RedirectStandardOutput $tunnelOut -RedirectStandardError $tunnelErr -PassThru | Out-Null
}

function Update-UrlFile {
  if (-not (Test-Path $tunnelErr)) { return }
  $match = Select-String -Path $tunnelErr -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -ErrorAction SilentlyContinue | Select-Object -Last 1
  if (-not $match) { return }
  $url = $match.Matches[0].Value
  $current = ''
  if (Test-Path $urlFile) { $current = (Get-Content $urlFile -Raw).Trim() }
  if ($current -ne $url) {
    Set-Content -Path $urlFile -Value $url -NoNewline -Encoding ascii
    Write-Watch "Tunnel URL: $url"
  }
}

Write-Watch 'Watchdog started'

while ($true) {
  try {
    if (-not (Test-Server)) {
      $owners = @(Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $_.OwningProcess } | Where-Object { $_ -and $_ -ne $PID } | Sort-Object -Unique)
      foreach ($id in $owners) {
        Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
      }
      Start-Sleep -Seconds 1
      Start-ServerProcess
      Write-Watch 'Server restarted'
      Start-Sleep -Seconds 3
    }

    if (-not (Test-Tunnel)) {
      Start-TunnelProcess
      Write-Watch 'Tunnel restarted'
      Start-Sleep -Seconds 5
    }

    Update-UrlFile
  } catch {
    Write-Watch ('ERROR: ' + $_.Exception.Message)
  }

  Start-Sleep -Seconds 10
}
