$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$envFile = Join-Path $RepoRoot '.env'
$taskName = 'MeridianFinanceServer'

function Read-EnvValue([string]$Key, [string]$DefaultValue) {
  if (-not (Test-Path $envFile)) {
    return $DefaultValue
  }
  $content = [System.IO.File]::ReadAllText($envFile)
  $matched = $DefaultValue
  foreach ($line in ($content -split "`r?`n")) {
    if ($line -match "^\s*$([regex]::Escape($Key))\s*=\s*(.+?)\s*$") {
      $val = $matches[1].Trim().Trim('"').Trim("'")
      if ($val) {
        $matched = $val
      }
    }
  }
  return $matched
}

$portVal = Read-EnvValue 'PORT' '3001'
$backupDir = Read-EnvValue 'MERIDIAN_BACKUP_DIR' ''
$dbPath = Read-EnvValue 'MERIDIAN_DB_PATH' ''

Write-Host '================================================================'
Write-Host '  Meridian Finance - Safe Stop for LaCie Drive Eject (Windows)'
Write-Host '================================================================'

# 1. Trigger final atomic backup to LaCie drive (best effort)
Write-Host '[1/3] Triggering final drive backup (best effort)...'
try {
  Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$portVal/api/system/backup/drive-now" -TimeoutSec 20 | Out-Null
  Write-Host '      Final backup snapshot saved to LaCie drive.'
} catch {
  Write-Host '      Backup endpoint did not respond (server stopped or locked); continuing safe stop.'
}

# 2. Stop Scheduled Task & node.exe cleanly so SQLite WAL flushes
Write-Host "[2/3] Stopping Scheduled Task '$taskName' and Meridian Node process..."
try {
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
} catch {
  # Ignore if task does not exist
}

$nodeProcs = @(
  Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue | Where-Object {
    $_.CommandLine -and $_.CommandLine -match 'dist[\\/]server[\\/]index\.mjs'
  }
)

foreach ($proc in $nodeProcs) {
  try {
    & taskkill.exe /PID $proc.ProcessId *> $null
  } catch {
    # Ignore
  }
}

# Wait up to 10s for port and process to close cleanly
$portNum = 3001
[int]::TryParse($portVal, [ref]$portNum) | Out-Null

function Test-PortListening([int]$Port) {
  try {
    $client = New-Object System.Net.Sockets.TcpClient
    $iar = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
    $connected = $iar.AsyncWaitHandle.WaitOne(250, $false)
    if ($connected) {
      try { $client.EndConnect($iar) } catch {}
      $client.Close()
      return $true
    }
    $client.Close()
    return $false
  } catch {
    return $false
  }
}

$stoppedCleanly = $false
for ($i = 0; $i -lt 10; $i++) {
  $stillRunning = @(
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue | Where-Object {
      $_.CommandLine -and $_.CommandLine -match 'dist[\\/]server[\\/]index\.mjs'
    }
  )
  if (-not (Test-PortListening $portNum) -and $stillRunning.Count -eq 0) {
    $stoppedCleanly = $true
    break
  }
  Start-Sleep -Seconds 1
}

if (-not $stoppedCleanly) {
  $remaining = @(
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue | Where-Object {
      $_.CommandLine -and $_.CommandLine -match 'dist[\\/]server[\\/]index\.mjs'
    }
  )
  foreach ($proc in $remaining) {
    try {
      Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
    } catch {
      # Ignore
    }
  }
  Start-Sleep -Seconds 1
}

Write-Host '      Meridian server stopped and SQLite handles closed.'

# 3. Flush volume write cache if drive letter is known
Write-Host '[3/3] Flushing drive write cache...'
$driveLetter = $null
foreach ($candidatePath in @($backupDir, $dbPath)) {
  if ($candidatePath -match '^([A-Za-z]):[\\/]') {
    $letter = $matches[1].ToUpperInvariant()
    $sysLetter = ($env:SystemDrive -replace '[:\\]', '').ToUpperInvariant()
    if ($letter -ne $sysLetter) {
      $driveLetter = $letter
      break
    }
  }
}

if ($driveLetter -and (Get-Command Write-VolumeCache -ErrorAction SilentlyContinue)) {
  try {
    Write-VolumeCache -DriveLetter $driveLetter -ErrorAction SilentlyContinue
  } catch {
    # Best effort
  }
}

Write-Host ''
Write-Host '================================================================'
Write-Host '  Meridian Server Stopped Safely!'
Write-Host '================================================================'
if ($driveLetter) {
  Write-Host "You may now eject drive ${driveLetter}:\ using Windows Safely Remove Hardware"
} else {
  Write-Host 'You may now eject your LaCie drive using Windows Safely Remove Hardware'
}
Write-Host '(click the USB / Eject icon in the bottom-right Windows system tray).'
Write-Host ''
Write-Host 'When you plug the drive back in later, restart Meridian with:'
Write-Host "  Start-ScheduledTask -TaskName '$taskName'"
Write-Host '  (Or log back in / reboot.)'
Write-Host '================================================================'
