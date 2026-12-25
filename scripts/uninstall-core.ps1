# Removes the Memos Notes core startup launcher and runtime, keeping your notes.
#
#   powershell -ExecutionPolicy Bypass -File scripts\uninstall-core.ps1
#
# What it does:
#   1. Stops the running local core process (node ... app\src\core\index.ts)
#   2. Removes the Startup-folder launcher MemosNotesCore.vbs
#   3. Removes <HomeDir>\app (runtime copy only)
#   4. Keeps config.json, core-token.txt, state.db, memos-data\, memos\memos.exe, logs\
#      and all snapshots in your chosen backup folder, so reinstalling or restoring
#      is lossless. Pass -RemoveData to delete the whole data home (never touches an
#      external backup folder).
#
# Parameters:
#   -HomeDir <dir>   override data home (default %APPDATA%\MemosNotes)
#   -RemoveData      also delete everything under the data home (your notes, config, token)
[CmdletBinding()]
param(
    [string]$HomeDir = (Join-Path $env:APPDATA "MemosNotes"),
    [switch]$RemoveData
)

$ErrorActionPreference = "Stop"
$appDir = Join-Path $HomeDir "app"
$configFile = Join-Path $HomeDir "config.json"
$startup = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup\MemosNotesCore.vbs"

# --- 1. stop running core -----------------------------------------------
# Only stop the core installed under THIS HomeDir (command line references
# <HomeDir>\app\src\core\index.ts) so other installs/tests are never touched.
$coreEntryWin = [IO.Path]::GetFullPath((Join-Path $appDir "src\core\index.ts"))
$coreEntryPosix = $coreEntryWin.Replace('\', '/')
$stopped = 0
try {
    $procs = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
        Where-Object {
            $cl = $_.CommandLine
            if (-not $cl) { return $false }
            if ($cl.IndexOf($coreEntryWin, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true }
$coreEntryPosix = $coreEntryWin.Replace('\', '/')
            return $false
        }
    foreach ($p in $procs) {
        try {
            Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop
            $stopped++
        } catch { }
    }
} catch { }
if ($stopped -gt 0) { Write-Host "Stopped $stopped running core process(es)." }

# --- 2. startup launcher ------------------------------------------------
if (Test-Path $startup) {
    Remove-Item -Force $startup
    Write-Host "Removed startup launcher: $startup"
} else {
    Write-Host "Startup launcher not present."
}

# --- 3. runtime + optional data ----------------------------------------
if ($RemoveData) {
    if (Test-Path $HomeDir) {
        Remove-Item -Recurse -Force $HomeDir
        Write-Host "Removed data home: $HomeDir"
    }
} else {
    if (Test-Path $appDir) {
        Remove-Item -Recurse -Force $appDir
        Write-Host "Removed runtime: $appDir"
    }
    Write-Host "Kept data in $HomeDir (config, token, state.db, memos-data, logs)."
    Write-Host "Snapshots in your configured backup folder were not touched."
}

# --- 4. Discord plugin reminder ----------------------------------------
Write-Host "To remove the Discord plugin too, delete memosNotes from your Vencord userplugins and rebuild Vencord."
