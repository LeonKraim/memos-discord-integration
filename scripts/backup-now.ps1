# Runs a Memos snapshot backup now using the installed core and saved config.
#
#   powershell -ExecutionPolicy Bypass -File scripts\backup-now.ps1
#
# Uses the same CLI as `npm run core:backup-now` against the installed core
# (or the project checkout when -ProjectDir is given). Requires a backup folder
# configured in Memos Notes settings or <HomeDir>\config.json.
[CmdletBinding()]
param(
    [string]$ProjectDir = "",
    [string]$HomeDir = (Join-Path $env:APPDATA "MemosNotes"),
    [string]$NodeExe = ""
)

$ErrorActionPreference = "Stop"
if (-not $ProjectDir) { $ProjectDir = Split-Path -Parent $PSScriptRoot }
if (-not $NodeExe) {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $cmd) { throw "Node.js (>= 22.12) is required on PATH." }
    $NodeExe = $cmd.Source
}

$entry = Join-Path $HomeDir "app\src\core\backup-cli.ts"
if (-not (Test-Path $entry)) { $entry = Join-Path $ProjectDir "src\core\backup-cli.ts" }
if (-not (Test-Path $entry)) { throw "backup-cli.ts not found (is the core installed at $HomeDir?)" }

$env:MEMOS_NOTES_HOME = $HomeDir
& $NodeExe $entry --now
exit $LASTEXITCODE
