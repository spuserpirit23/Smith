# Mitra one-click launcher (Windows PowerShell 5.1+).
#
#   .\start_mitra.ps1          start everything, then show a status screen
#   .\start_mitra.ps1 -Status  only show the status screen
#   .\start_mitra.ps1 -Stop    stop the Mitra services (Ollama and the Tailscale tunnel stay up)
#
# Or double-click Start-Mitra.bat. Each service runs in its own window titled "Mitra - ...".
param([switch]$Stop, [switch]$Status)

$ErrorActionPreference = "Stop"
$Root      = $PSScriptRoot
$Backend   = Join-Path $Root "backend"
$BackPy    = Join-Path $Backend ".venv\Scripts\python.exe"
$WhisperPy = Join-Path $env:LOCALAPPDATA "mitra\whisper-venv\Scripts\python.exe"
$Mosquitto = "C:\Program Files\mosquitto\mosquitto.exe"
$MosqConf  = Join-Path $env:LOCALAPPDATA "mitra\mosquitto\mosquitto.conf"
$Ollama    = Join-Path $env:LOCALAPPDATA "Programs\Ollama\ollama.exe"
$Tailscale = "C:\Program Files\Tailscale\tailscale.exe"

function Write-Step($text) { Write-Host "  $text" -ForegroundColor Cyan }
function Write-Ok($text)   { Write-Host "  [OK]   $text" -ForegroundColor Green }
function Write-Bad($text)  { Write-Host "  [FAIL] $text" -ForegroundColor Red }
function Write-Note($text) { Write-Host "         $text" -ForegroundColor DarkGray }

function Test-Port($port) {
    return [bool](Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
}

function Test-Url($url, $timeoutSec = 5) {
    try {
        $r = Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec $timeoutSec
        return ($r.StatusCode -ge 200 -and $r.StatusCode -lt 300)
    } catch { return $false }
}

function Wait-Until($what, [scriptblock]$check, $seconds) {
    $deadline = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $deadline) {
        if (& $check) { return $true }
        Start-Sleep -Seconds 2
    }
    return $false
}

function Get-EnvValue($name) {
    $line = Select-String -Path (Join-Path $Backend ".env") -Pattern "^$name=(.*)$" -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($null -eq $line) { return "" }
    return $line.Matches[0].Groups[1].Value.Trim().Trim('"')
}

function Start-ServiceWindow($title, $workDir, $command) {
    # A visible window per service: easy to show and to read logs during a demo.
    $full = "`$Host.UI.RawUI.WindowTitle = '$title'; Set-Location '$workDir'; $command"
    Start-Process powershell -ArgumentList @("-NoExit", "-NoProfile", "-Command", $full) -WindowStyle Minimized | Out-Null
}

function Get-MitraProcesses {
    Get-CimInstance Win32_Process | Where-Object {
        $_.CommandLine -match "mitra\.serve|whisper_server\.py|mitra\\mosquitto\\mosquitto\.conf|mitra/mosquitto/mosquitto\.conf"
    }
}

# ------------------------------------------------------------------------------------------ stop
if ($Stop) {
    Write-Host "`nStopping Mitra services..." -ForegroundColor Yellow
    $procs = @(Get-MitraProcesses)
    foreach ($p in $procs) {
        try { Stop-Process -Id $p.ProcessId -Force -Confirm:$false; Write-Ok "stopped $($p.Name) (pid $($p.ProcessId))" }
        catch { Write-Bad "could not stop pid $($p.ProcessId)" }
    }
    if ($procs.Count -eq 0) { Write-Note "nothing was running" }
    Write-Note "Ollama and the Tailscale tunnel were left running."
    exit 0
}

# ------------------------------------------------------------------------------------------ start
if (-not $Status) {
    Write-Host "`n=== Starting Mitra ===`n" -ForegroundColor Yellow
    foreach ($path in @($BackPy, $WhisperPy, $Mosquitto, $MosqConf)) {
        if (-not (Test-Path $path)) { Write-Bad "missing: $path"; exit 1 }
    }

    # 1. Ollama (local AI models)
    if (Test-Port 11434) { Write-Ok "Ollama already running" }
    elseif (Test-Path $Ollama) {
        Write-Step "starting Ollama..."
        Start-ServiceWindow "Mitra - Ollama" $Root "& '$Ollama' serve"
    } else { Write-Bad "Ollama not installed ($Ollama)" }

    # 2. Whisper (speech-to-text). HF_HUB_OFFLINE skips the slow online model check.
    if (Test-Port 8000) { Write-Ok "Whisper already running" }
    else {
        Write-Step "starting Whisper (speech-to-text)..."
        Start-ServiceWindow "Mitra - Whisper" $Root "`$env:HF_HUB_OFFLINE='1'; & '$WhisperPy' tools\whisper_server.py"
    }

    # 3. Backend (Mitra's brain). Started before the broker: at startup it rewrites the broker's
    #    password file, and the broker must read the finished file (it can't reload on Windows).
    if (Test-Port 8080) { Write-Ok "Backend already running" }
    else {
        Write-Step "starting the backend..."
        Start-ServiceWindow "Mitra - Backend" $Backend "& '$BackPy' -m mitra.serve"
    }
    [void](Wait-Until "Backend" { Test-Url "http://127.0.0.1:8080/healthz" } 120)

    # 4. Mosquitto (camera messaging): always restarted so it loads the current device passwords.
    #    The backend reconnects to it by itself.
    if ((Test-Port 1884) -or (Test-Port 9001)) {
        Write-Step "restarting the broker so it loads current device passwords..."
        Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match "mitra.mosquitto.mosquitto\.conf" } |
            ForEach-Object { Stop-Process -Id $_.ProcessId -Force -Confirm:$false }
        Start-Sleep -Seconds 1
    } else { Write-Step "starting the broker (camera messaging)..." }
    Start-ServiceWindow "Mitra - Broker" $Root "& '$Mosquitto' -c '$MosqConf'"

    # 5. Tailscale tunnel (public HTTPS address)
    if (Test-Path $Tailscale) {
        & $Tailscale funnel --bg 8080 *> $null
    }

    Write-Host "`n  Waiting for everything to come up (first start can take a minute)..." -ForegroundColor DarkGray
    [void](Wait-Until "Broker" { Test-Port 1884 } 30)
    [void](Wait-Until "Whisper" { Test-Url "http://127.0.0.1:8000/v1/models" } 180)
}

# ------------------------------------------------------------------------------------------ status
$public = Get-EnvValue "MITRA_PUBLIC_BASE_URL"
Write-Host "`n=== Mitra status ===`n" -ForegroundColor Yellow
if (Test-Port 11434) { Write-Ok "Ollama (AI models)" } else { Write-Bad "Ollama (AI models) not running" }
if (Test-Url "http://127.0.0.1:8000/v1/models") { Write-Ok "Whisper (speech-to-text)" } else { Write-Bad "Whisper not ready" }
if (Test-Port 1884) { Write-Ok "Broker (camera messaging)" } else { Write-Bad "Broker not running" }
if (Test-Url "http://127.0.0.1:8080/healthz") { Write-Ok "Backend (Mitra's brain)" } else { Write-Bad "Backend not ready" }
if ($public -and (Test-Url "$public/healthz" 15)) { Write-Ok "Public address  $public" }
else { Write-Bad "Public address $public not reachable (is Tailscale running?)" }

# Devices (the boards reconnect by themselves within ~30 s of the backend starting)
$token = Get-EnvValue "MITRA_ADMIN_TOKEN"
if ($token) {
    [void](Wait-Until "devices" {
        try {
            $d = Invoke-RestMethod -Uri "http://127.0.0.1:8080/v1/admin/devices" -Headers @{ Authorization = "Bearer $token" } -TimeoutSec 5
            # Wait for every robot and camera (the phone app connects only when opened).
            $boards = @($d | Where-Object { $_.id -notlike "phone*" })
            return ($boards.Count -gt 0 -and @($boards | Where-Object { -not $_.online }).Count -eq 0)
        } catch { return $false }
    } 75)
    try {
        $devices = Invoke-RestMethod -Uri "http://127.0.0.1:8080/v1/admin/devices" -Headers @{ Authorization = "Bearer $token" } -TimeoutSec 5
        Write-Host ""
        foreach ($d in $devices) {
            $label = switch -Regex ($d.id) { "^cam" { "Camera" } "^phone" { "Phone app" } default { "Robot" } }
            if ($d.online) { Write-Ok ("{0,-10} {1}  online" -f $label, $d.id) }
            elseif ($d.id -like "phone*") { Write-Note ("{0,-10} {1}  (connects when the app is opened)" -f $label, $d.id) }
            else { Write-Bad ("{0,-10} {1}  offline (powered on? Wi-Fi in range?)" -f $label, $d.id) }
        }
    } catch { Write-Bad "could not read device list" }
}

Write-Host ""
Write-Host "  Robot:  say 'Smith', wait for the listening face, then ask." -ForegroundColor White
Write-Host "  Phone:  open your saved Mitra link ($public/app/)" -ForegroundColor White
Write-Host "  Stop:   .\start_mitra.ps1 -Stop" -ForegroundColor DarkGray
Write-Host ""
