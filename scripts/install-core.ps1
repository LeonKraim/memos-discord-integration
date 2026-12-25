# Installs the Memos Notes local core into %APPDATA%\MemosNotes and starts it.
#
#   powershell -ExecutionPolicy Bypass -File scripts\install-core.ps1
#
# What it does (no admin rights required):
#   1. Copies the core runtime (src\shared, src\core, zod) to <HomeDir>\app
#   2. Copies the pinned memos.exe to <HomeDir>\memos\memos.exe (if missing)
#   3. Writes a default <HomeDir>\config.json on first run (never overwrites)
#   4. Creates a Startup-folder launcher so the core starts at every logon
#   5. Starts the core now (unless -NoStart) and waits for /health
#
# Parameters:
#   -HomeDir <dir>   override data home (default %APPDATA%\MemosNotes)
#   -NoStartup       do not create the Startup-folder launcher
#   -NoStart         do not start the core now
[CmdletBinding()]
param(
    [string]$ProjectDir = "",
    [string]$HomeDir = (Join-Path $env:APPDATA "MemosNotes"),
    [string]$NodeExe = "",
    [switch]$NoStartup,
    [switch]$NoStart
)

$ErrorActionPreference = "Stop"
if (-not $ProjectDir) { $ProjectDir = Split-Path -Parent $PSScriptRoot }

function Write-Utf8NoBom([string]$Path, [string]$Text) {
    [System.IO.File]::WriteAllText($Path, $Text, [System.Text.UTF8Encoding]::new($false))
}

if (-not $NodeExe) {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $cmd) { throw "Node.js (>= 22.12) is required on PATH." }
    $NodeExe = $cmd.Source
}
if (-not (Test-Path $NodeExe)) { throw "Node.js not found at $NodeExe" }

$appDir = Join-Path $HomeDir "app"
$memosExe = Join-Path $HomeDir "memos\memos.exe"
$memosData = Join-Path $HomeDir "memos-data"
$logsDir = Join-Path $HomeDir "logs"
$configFile = Join-Path $HomeDir "config.json"
$coreEntry = Join-Path $appDir "src\core\index.ts"

New-Item -ItemType Directory -Force -Path $appDir, (Join-Path $HomeDir "memos"), $memosData, $logsDir | Out-Null

# --- 1. runtime files -------------------------------------------------------
foreach ($part in @("shared", "core")) {
    $src = Join-Path $ProjectDir "src\$part"
    if (-not (Test-Path $src)) { throw "Missing $src" }
    $dst = Join-Path $appDir "src\$part"
    if (Test-Path $dst) { Remove-Item -Recurse -Force $dst }
    New-Item -ItemType Directory -Force -Path $dst | Out-Null
    Copy-Item -Recurse -Force (Join-Path $src "*") $dst
}
Copy-Item -Force (Join-Path $ProjectDir "package.json") (Join-Path $appDir "package.json")

$zodSrc = Join-Path $ProjectDir "node_modules\zod"
if (-not (Test-Path $zodSrc)) { throw "Missing $zodSrc (run npm install in $ProjectDir first)" }
$zodDst = Join-Path $appDir "node_modules\zod"
if (Test-Path $zodDst) { Remove-Item -Recurse -Force $zodDst }
New-Item -ItemType Directory -Force -Path (Join-Path $appDir "node_modules") | Out-Null
Copy-Item -Recurse -Force $zodSrc $zodDst

# --- 2. Memos binary --------------------------------------------------------
$memosSource = Join-Path $ProjectDir ".cache\memos\26.11.3\memos.exe"
if (-not (Test-Path $memosSource)) {
    throw "Pinned Memos 26.11.3 binary missing at $memosSource. Run: node scripts\fetch-memos.mjs"
}
$needCopy = $true
if (Test-Path $memosExe) {
    $needCopy = (Get-Item $memosExe).Length -ne (Get-Item $memosSource).Length
}
if ($needCopy) {
    Write-Host "Copying memos.exe to $memosExe ..."
    Copy-Item -Force $memosSource $memosExe
}

# --- 3. default config ------------------------------------------------------
if (-not (Test-Path $configFile)) {
    $cfg = [ordered]@{
        memosUrl               = "http://127.0.0.1:5230"
        memosDataDir           = $memosData
        memosManage            = $true
        memosBinary            = $memosExe
        username               = "owner"
        pat                    = ""
        backupDir              = ""
        retention              = 14
        backupIntervalMinutes  = 360
        port                   = 5321
        collapseAfterSeconds   = 120
    }
    Write-Utf8NoBom $configFile ($cfg | ConvertTo-Json)
    Write-Host "Wrote default config: $configFile"
}

# --- 4. startup launcher ----------------------------------------------------
if (-not $NoStartup) {
    $startup = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup"
    New-Item -ItemType Directory -Force -Path $startup | Out-Null
    $vbs = Join-Path $startup "MemosNotesCore.vbs"
    $vbsText = @"
' Starts the Memos Notes local core at logon (no console window).
Set sh = CreateObject("WScript.Shell")
sh.Environment("PROCESS")("MEMOS_NOTES_HOME") = "$HomeDir"
sh.CurrentDirectory = "$appDir"
sh.Run """$NodeExe"" ""$coreEntry""", 0, False
"@
    Write-Utf8NoBom $vbs $vbsText
    Write-Host "Startup launcher: $vbs"
}

# --- 5. start now + health check -------------------------------------------
$port = 5321
try {
    $cfgObj = Get-Content -Raw -Path $configFile | ConvertFrom-Json
    if ($cfgObj.port) { $port = [int]$cfgObj.port }
} catch { }

function Test-Health {
    try {
        $r = Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -TimeoutSec 2
        return ($r.ok -eq $true -and $r.app -eq "MemosNotes")
    } catch { return $false }
}

if (-not $NoStart) {
    if (-not (Test-Health)) {
        Write-Host "Starting core: $NodeExe $coreEntry"
        # The spawned core resolves its home from MEMOS_NOTES_HOME, so honor -HomeDir.
        $env:MEMOS_NOTES_HOME = $HomeDir
        Start-Process -FilePath $NodeExe -ArgumentList @($coreEntry) -WorkingDirectory $appDir -WindowStyle Hidden | Out-Null
        $ok = $false
        for ($i = 0; $i -lt 40; $i++) {
            Start-Sleep -Milliseconds 250
            if (Test-Health) { $ok = $true; break }
        }
        if (-not $ok) { throw "Core did not become healthy on port $port. Check $logsDir\core.log" }
    } else {
        Write-Host "Core already healthy on port $port."
    }
}

Write-Host "Memos Notes core installed at $HomeDir (port $port)."
