$ErrorActionPreference = 'Stop'

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Set-Location $RepoRoot

Write-Host '================================================================'
Write-Host '  Meridian Finance - Windows + LaCie External Drive Setup'
Write-Host '================================================================'
Write-Host "Repository: $RepoRoot"
Write-Host ''

function Find-NodeExecutable {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) {
    return $cmd.Source
  }
  $candidates = @(
    (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
  )
  foreach ($p in $candidates) {
    if ($p -and (Test-Path $p)) {
      return $p
    }
  }
  return $null
}

function Find-NpmExecutable([string]$NodePath) {
  $nodeDir = Split-Path -Parent $NodePath
  $sibling = Join-Path $nodeDir 'npm.cmd'
  if (Test-Path $sibling) {
    return $sibling
  }
  $cmd = Get-Command npm.cmd -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) {
    return $cmd.Source
  }
  $cmd2 = Get-Command npm -ErrorAction SilentlyContinue
  if ($cmd2 -and $cmd2.Source) {
    return $cmd2.Source
  }
  return $null
}

# 1. Verify Node.js >= 22
$nodeExe = Find-NodeExecutable
if (-not $nodeExe) {
  Write-Host "ERROR: Node.js 22 or newer is required, but 'node' was not found." -ForegroundColor Red
  Write-Host 'Download and install Node.js 22+ from: https://nodejs.org'
  exit 1
}

$nodeVersion = (& $nodeExe -v 2>$null).Trim()
$nodeMajorRaw = (& $nodeExe -p "Number(process.versions.node.split('.')[0])" 2>$null)
$nodeMajor = 0
[int]::TryParse(($nodeMajorRaw | Out-String).Trim(), [ref]$nodeMajor) | Out-Null

if ($nodeMajor -lt 22) {
  Write-Host "ERROR: Meridian requires Node.js >= 22 (for built-in node:sqlite). Found $nodeVersion at $nodeExe." -ForegroundColor Red
  Write-Host 'Please upgrade Node.js from: https://nodejs.org'
  exit 1
}

$npmExe = Find-NpmExecutable $nodeExe
if (-not $npmExe) {
  Write-Host "ERROR: 'npm' was not found alongside Node.js ($nodeExe)." -ForegroundColor Red
  exit 1
}

Write-Host "[1/6] Node.js check passed: $nodeVersion ($nodeExe)"

# 2. Detect external / removable drives via Get-Volume + Get-Disk
$sysLetter = ($env:SystemDrive -replace '[:\\]', '').ToUpperInvariant()
$volumes = Get-Volume -ErrorAction Stop | Where-Object {
  $_.DriveLetter -and
  $_.DriveLetter.ToString().ToUpperInvariant() -ne $sysLetter -and
  $_.DriveType -in @('Fixed', 'Removable') -and
  $_.FileSystemType
}

$candidates = @()
foreach ($vol in $volumes) {
  $letter = $vol.DriveLetter.ToString().ToUpperInvariant()
  $busType = ''
  $friendlyName = ''
  try {
    $part = Get-Partition -DriveLetter $letter -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($part) {
      $disk = Get-Disk -Number $part.DiskNumber -ErrorAction SilentlyContinue
      if ($disk) {
        $busType = [string]$disk.BusType
        $friendlyName = [string]$disk.FriendlyName
      }
    }
  } catch {
    # Ignore WMI/CIM lookup failure on virtual drives
  }

  $label = [string]$vol.FileSystemLabel
  $isLaCie = ($label -match '(?i)lacie') -or ($friendlyName -match '(?i)lacie')
  $isExternal = ($vol.DriveType -eq 'Removable') -or ($busType -eq 'USB')
  $sizeGb = [math]::Round(($vol.Size / 1GB), 1)

  $candidates += [PSCustomObject]@{
    DriveLetter    = $letter
    RootPath       = "${letter}:\"
    Label          = if ($label) { $label } else { '(No Label)' }
    FileSystemType = [string]$vol.FileSystemType
    DriveType      = [string]$vol.DriveType
    BusType        = if ($busType) { $busType } else { 'Unknown' }
    FriendlyName   = $friendlyName
    SizeGB         = $sizeGb
    IsLaCie        = $isLaCie
    IsExternal     = $isExternal
  }
}

$externalOrLaCie = @($candidates | Where-Object { $_.IsLaCie -or $_.IsExternal })
if ($externalOrLaCie.Count -gt 0) {
  $candidates = $externalOrLaCie
}

$candidates = @(
  $candidates | Sort-Object -Property @{ Expression = { -not $_.IsLaCie } }, @{ Expression = { -not $_.IsExternal } }, DriveLetter
)

if ($candidates.Count -eq 0) {
  Write-Host ''
  Write-Host 'ERROR: No external or secondary drive detected.' -ForegroundColor Red
  Write-Host 'Plug in your LaCie drive, confirm it has a drive letter in File Explorer, and re-run setup-windows.bat.'
  exit 1
}

$lacieMatches = @($candidates | Where-Object { $_.IsLaCie })
$selected = $null

if ($lacieMatches.Count -eq 1) {
  $selected = $lacieMatches[0]
  Write-Host "[2/6] Detected LaCie drive: $($selected.RootPath) [$($selected.Label), $($selected.FileSystemType), $($selected.SizeGB) GB]"
} elseif ($candidates.Count -eq 1) {
  $selected = $candidates[0]
  Write-Host "[2/6] Detected external drive: $($selected.RootPath) [$($selected.Label), $($selected.FileSystemType), $($selected.SizeGB) GB]"
} else {
  Write-Host ''
  Write-Host '[2/6] Multiple drives detected:'
  for ($i = 0; $i -lt $candidates.Count; $i++) {
    $c = $candidates[$i]
    $tag = if ($c.IsLaCie) { ' [LaCie]' } else { '' }
    Write-Host ("  {0}) {1}  {2} ({3}, {4} GB, Bus: {5}){6}" -f ($i + 1), $c.RootPath, $c.Label, $c.FileSystemType, $c.SizeGB, $c.BusType, $tag)
  }

  while ($true) {
    $rawChoice = Read-Host 'Select drive number [1]'
    if ([string]::IsNullOrWhiteSpace($rawChoice)) {
      $rawChoice = '1'
    }
    $num = 0
    if ([int]::TryParse($rawChoice.Trim(), [ref]$num) -and $num -ge 1 -and $num -le $candidates.Count) {
      $selected = $candidates[$num - 1]
      break
    }
    Write-Host "Please enter a number between 1 and $($candidates.Count)."
  }
  Write-Host "Selected drive: $($selected.RootPath) [$($selected.Label)]"
}

# Verify drive is writable
$probeFile = Join-Path $selected.RootPath ".meridian-write-test-$PID.tmp"
try {
  [System.IO.File]::WriteAllText($probeFile, 'ok')
  Remove-Item -Path $probeFile -Force -ErrorAction SilentlyContinue
} catch {
  Write-Host ''
  Write-Host "ERROR: Selected drive $($selected.RootPath) is not writable: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}

# 3. Inspect FileSystemType: NTFS -> Native Mode, exFAT / FAT32 -> Safe Hybrid Mode
$fsUpper = $selected.FileSystemType.ToUpperInvariant()
$localMeridianDir = Join-Path $env:LOCALAPPDATA 'Meridian'
$backupDir = "$($selected.DriveLetter):\MeridianBackups"
$storageMode = ''

if ($fsUpper -eq 'NTFS') {
  $storageMode = "Native Mode ($($selected.FileSystemType))"
  $dataDir = "$($selected.DriveLetter):\MeridianData"
  $dbPath = Join-Path $dataDir 'meridian.sqlite'
  $keyPath = Join-Path $dataDir '.meridian-key'
  New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
  New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
  Write-Host "[3/6] Filesystem NTFS supports full Windows file locking -> Native Mode"
  Write-Host "      Live SQLite DB + vault key + daily backups will reside on $($selected.RootPath)."
} elseif ($fsUpper -eq 'EXFAT' -or $fsUpper -eq 'FAT32') {
  $storageMode = "Safe Hybrid Mode ($($selected.FileSystemType))"
  $dbPath = Join-Path $localMeridianDir 'meridian.sqlite'
  $keyPath = Join-Path $localMeridianDir '.meridian-key'
  New-Item -ItemType Directory -Path $localMeridianDir -Force | Out-Null
  New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
  Write-Host "[3/6] Filesystem $($selected.FileSystemType) detected -> Safe Hybrid Mode (automatic)"
  Write-Host '      Why: Live SQLite WAL requires file-locking and durability semantics that exFAT/FAT32'
  Write-Host '      do not guarantee, risking database corruption if the drive sleeps or is unplugged.'
  Write-Host "      Solution: Live WAL database runs safely in '$localMeridianDir', while daily"
  Write-Host "      atomic SQLite snapshots + vault key backup copy straight to '$backupDir'."
} else {
  $storageMode = "Safe Hybrid Mode ($($selected.FileSystemType))"
  $dbPath = Join-Path $localMeridianDir 'meridian.sqlite'
  $keyPath = Join-Path $localMeridianDir '.meridian-key'
  New-Item -ItemType Directory -Path $localMeridianDir -Force | Out-Null
  New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
  Write-Host "[3/6] Filesystem $($selected.FileSystemType) detected -> Safe Hybrid Mode"
  Write-Host "      Live WAL DB runs in '$localMeridianDir'; snapshots copy to '$backupDir'."
}

# Ensure local meridian dir exists for logs & scheduled task runner script
New-Item -ItemType Directory -Path $localMeridianDir -Force | Out-Null

# 4. Update or create .env cleanly while preserving user secrets/keys
$envFile = Join-Path $RepoRoot '.env'
$envExample = Join-Path $RepoRoot '.env.example'
if (-not (Test-Path $envFile)) {
  if (Test-Path $envExample) {
    Copy-Item -Path $envExample -Destination $envFile
  } else {
    New-Item -ItemType File -Path $envFile -Force | Out-Null
  }
}

$updates = [ordered]@{
  'MERIDIAN_HOST'        = '0.0.0.0'
  'MERIDIAN_DB_PATH'     = $dbPath
  'MERIDIAN_KEY_PATH'    = $keyPath
  'MERIDIAN_BACKUP_DIR'  = $backupDir
  'MERIDIAN_BACKUP_KEEP' = '14'
}

# Format env values without double-quotes on Windows so backslashes are preserved verbatim by Node --env-file-if-exists
function Format-WinEnvValue([string]$val) {
  if ($val.Contains('#')) {
    return "'$val'"
  }
  return $val
}

$existingContent = [System.IO.File]::ReadAllText($envFile)
$lines = if ([string]::IsNullOrEmpty($existingContent)) {
  @()
} else {
  @($existingContent -split "`r?`n")
}
if ($lines.Count -gt 0 -and $lines[$lines.Count - 1] -eq '') {
  if ($lines.Count -eq 1) {
    $lines = @()
  } else {
    $lines = $lines[0..($lines.Count - 2)]
  }
}

$seenKeys = New-Object 'System.Collections.Generic.HashSet[string]'
$updatedLines = New-Object 'System.Collections.Generic.List[string]'
foreach ($line in $lines) {
  if ($line -match '^(\s*)(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=') {
    $indent = $matches[1]
    $key = $matches[2]
    if ($updates.Contains($key)) {
      [void]$seenKeys.Add($key)
      $updatedLines.Add("${indent}${key}=$(Format-WinEnvValue $updates[$key])")
      continue
    }
  }
  $updatedLines.Add($line)
}

foreach ($key in $updates.Keys) {
  if (-not $seenKeys.Contains($key)) {
    $updatedLines.Add("${key}=$(Format-WinEnvValue $updates[$key])")
  }
}

[System.IO.File]::WriteAllText($envFile, (($updatedLines -join "`r`n") + "`r`n"), (New-Object System.Text.UTF8Encoding($false)))

$portVal = '3001'
foreach ($line in $updatedLines) {
  if ($line -match '^\s*PORT\s*=\s*(.+?)\s*$') {
    $candidatePort = $matches[1].Trim().Trim('"').Trim("'")
    if ($candidatePort -match '^\d+$') {
      $portVal = $candidatePort
    }
  }
}

Write-Host '[4/6] Updated .env (preserved existing Plaid/SnapTrade/auth/vault keys)'

# 5. Run npm install & npm run build
Write-Host '[5/6] Running npm install and npm run build...'
$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
& $npmExe install
$installRc = $LASTEXITCODE
if ($installRc -ne 0) {
  $ErrorActionPreference = $prevEap
  throw "npm install failed with exit code $installRc"
}
& $npmExe run build
$buildRc = $LASTEXITCODE
$ErrorActionPreference = $prevEap
if ($buildRc -ne 0) {
  throw "npm run build failed with exit code $buildRc"
}

# 6. Register & start Windows Scheduled Task MeridianFinanceServer
$taskName = 'MeridianFinanceServer'
$logPath = Join-Path $localMeridianDir 'meridian-finance.log'
$runnerScript = Join-Path $localMeridianDir 'launch-meridian-server.ps1'

function Escape-PsSingleQuote([string]$s) {
  return $s.Replace("'", "''")
}

$runnerBody = @"
`$ErrorActionPreference = 'Continue'
`$logFile = '$(Escape-PsSingleQuote $logPath)'
if ((Test-Path `$logFile) -and ((Get-Item `$logFile).Length -gt 10485760)) {
  Move-Item -Path `$logFile -Destination "`$logFile.old" -Force -ErrorAction SilentlyContinue
}
Set-Location '$(Escape-PsSingleQuote $RepoRoot)'
& '$(Escape-PsSingleQuote $nodeExe)' '--env-file-if-exists=.env' '$(Escape-PsSingleQuote (Join-Path $RepoRoot 'dist\server\index.mjs'))' *>> `$logFile
"@

[System.IO.File]::WriteAllText($runnerScript, $runnerBody, (New-Object System.Text.UTF8Encoding($false)))

# Stop existing task / server processes before updating
try {
  Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
} catch {
  # Task may not exist yet
}

$existingProcs = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue | Where-Object {
  $_.CommandLine -and $_.CommandLine -match 'dist[\\/]server[\\/]index\.mjs'
}
foreach ($p in $existingProcs) {
  try {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  } catch {
    # Ignore
  }
}

$currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$principalObj = New-Object Security.Principal.WindowsPrincipal([System.Security.Principal.WindowsIdentity]::GetCurrent())
$isAdmin = $principalObj.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

$taskAction = New-ScheduledTaskAction `
  -Execute 'powershell.exe' `
  -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$runnerScript`"" `
  -WorkingDirectory $RepoRoot

$triggers = @(New-ScheduledTaskTrigger -AtLogOn -User $currentUser)
if ($isAdmin) {
  $triggers += (New-ScheduledTaskTrigger -AtStartup)
}

$taskPrincipal = if ($isAdmin) {
  New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Highest
} else {
  New-ScheduledTaskPrincipal -UserId $currentUser -LogonType Interactive -RunLevel Limited
}

$taskSettings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -StartWhenAvailable `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -MultipleInstances IgnoreNew

Register-ScheduledTask `
  -TaskName $taskName `
  -Action $taskAction `
  -Trigger $triggers `
  -Principal $taskPrincipal `
  -Settings $taskSettings `
  -Description 'Meridian Personal Finance & Portfolio Server (auto-starts in background)' `
  -Force | Out-Null

Start-ScheduledTask -TaskName $taskName
Write-Host "[6/6] Registered and started Scheduled Task '$taskName' (no terminal window required)"

# Wait briefly for health endpoint
for ($i = 0; $i -lt 8; $i++) {
  try {
    $resp = Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:$portVal/api/health" -TimeoutSec 1 -ErrorAction Stop
    if ($resp.ok) { break }
  } catch {
    Start-Sleep -Seconds 1
  }
}

# Check Tailscale CLI
$tailscaleCmd = Get-Command tailscale -ErrorAction SilentlyContinue
$tailscaleExe = if ($tailscaleCmd -and $tailscaleCmd.Source) {
  $tailscaleCmd.Source
} elseif (Test-Path (Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe')) {
  Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
} else {
  $null
}

$tailscaleUrl = ''
$tailscaleMsg = ''
if ($tailscaleExe) {
  try {
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $tailscaleExe serve --bg $portVal *> $null
    $tsServeRc = $LASTEXITCODE
    $statusJson = (& $tailscaleExe status --json 2>$null | Out-String)
    $ErrorActionPreference = $prevEap

    if ($tsServeRc -eq 0) {
      if ($statusJson) {
        $parsed = $statusJson | ConvertFrom-Json
        if ($parsed.Self -and $parsed.Self.DNSName) {
          $dns = ([string]$parsed.Self.DNSName).TrimEnd('.')
          if ($dns) {
            $tailscaleUrl = "https://$dns"
          }
        }
      }
      if (-not $tailscaleUrl) {
        $tailscaleMsg = "Tailscale Serve enabled on port $portVal. Run 'tailscale serve status' to view your https://...ts.net URL."
      }
    } else {
      $tailscaleMsg = "Tailscale CLI found, but 'tailscale serve --bg $portVal' did not succeed. Sign in to Tailscale, then run: tailscale serve --bg $portVal"
    }
  } catch {
    $tailscaleMsg = "Tailscale CLI found, but Serve configuration failed. Run manually after signing in: tailscale serve --bg $portVal"
  }
} else {
  $tailscaleMsg = @"
Tailscale CLI not found. To access privately from your phone anywhere (`$0/mo):
  1. Install Tailscale from https://tailscale.com/download/windows and sign in.
  2. Run: tailscale serve --bg $portVal
"@
}

Write-Host ''
Write-Host '================================================================'
Write-Host '  Meridian Setup Complete!'
Write-Host '================================================================'
Write-Host "Storage Mode:   $storageMode"
Write-Host "Database Path:  $dbPath"
Write-Host "Vault Key Path: $keyPath"
Write-Host "LaCie Backups:  $backupDir (keep 14 daily snapshots)"
Write-Host "Scheduled Task: $taskName"
Write-Host "Server Log:     $logPath"
Write-Host ''
Write-Host "Local URL:      http://localhost:$portVal"
if ($tailscaleUrl) {
  Write-Host "Tailscale URL:  $tailscaleUrl  (private HTTPS for iPhone/Android PWA)"
} else {
  Write-Host $tailscaleMsg
}
Write-Host ''
Write-Host 'Safe Eject Instructions:'
Write-Host '  BEFORE unplugging your LaCie drive, double-click:'
Write-Host "    $RepoRoot\scripts\lacie\safe-stop-windows.bat"
Write-Host '  Then click Safely Remove Hardware in the Windows taskbar tray.'
Write-Host '================================================================'
