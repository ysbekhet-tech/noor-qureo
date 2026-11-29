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

function Update-PagesTarget {
  $tokenFile = Join-Path $dataDir 'github-token.txt'
  if (-not (Test-Path $tokenFile) -or -not (Test-Path $urlFile)) { return }
  $token = (Get-Content $tokenFile -Raw).Trim()
  if (-not $token) { return }
  $origin = (Get-Content $urlFile -Raw).Trim()
  if (-not $origin) { return }

  $headers = @{
    Authorization = "Bearer $token"
    Accept = 'application/vnd.github+json'
    'X-GitHub-Api-Version' = '2022-11-28'
  }
  $api = 'https://api.github.com/repos/ysbekhet-tech/noor-qureo/contents/docs/target.js'
  $wanted = "window.NOOR_ORIGIN = '$origin';`nwindow.NOOR_ADMIN_PATH = '/admin-LLcULFeqGQPRhaYX';`n"

  try {
    $existing = Invoke-RestMethod -Uri $api -Headers $headers -TimeoutSec 10 -ErrorAction Stop
    $existingText = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(($existing.content -replace '\s', '')))
    if ($existingText -eq $wanted) { return }
    $payload = @{
      message = 'Update stable link target'
      content = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($wanted))
      sha = $existing.sha
      branch = 'main'
    } | ConvertTo-Json -Compress
    Invoke-RestMethod -Method Put -Uri $api -Headers $headers -Body $payload -ContentType 'application/json' -TimeoutSec 15 -ErrorAction Stop | Out-Null
    Write-Watch "Pages target updated: $origin"
  } catch {
    Write-Watch ('Pages update failed: ' + $_.Exception.Message)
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
    Update-PagesTarget
  } catch {
    Write-Watch ('ERROR: ' + $_.Exception.Message)
  }

  Start-Sleep -Seconds 10
}
