# Lists or restores a Memos snapshot via the core restore CLI.
#
#   powershell -ExecutionPolicy Bypass -File scripts\restore.ps1 -List
#   powershell -ExecutionPolicy Bypass -File scripts\restore.ps1 -Snapshot backup-20261224-200000
#
# Stop Discord and the Memos Notes core first when restoring over the live
# database (the CLI refuses while Memos is answering). The previous database is
# kept as memos_prod.db.pre-restore-<stamp>. Pass -Force to overwrite an existing
# database, -BackupDir / -MemosDataDir to restore elsewhere.
[CmdletBinding()]
param(
    [string]$ProjectDir = "",
    [string]$HomeDir = (Join-Path $env:APPDATA "MemosNotes"),
    [string]$NodeExe = "",
    [switch]$List,
    [string]$Snapshot = "",
    [string]$BackupDir = "",
    [string]$MemosDataDir = "",
    [switch]$Force
)

$ErrorActionPreference = "Stop"
if (-not $ProjectDir) { $ProjectDir = Split-Path -Parent $PSScriptRoot }
if (-not $NodeExe) {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $cmd) { throw "Node.js (>= 22.12) is required on PATH." }
    $NodeExe = $cmd.Source
}

$entry = Join-Path $HomeDir "app\src\core\restore-cli.ts"
if (-not (Test-Path $entry)) { $entry = Join-Path $ProjectDir "src\core\restore-cli.ts" }
if (-not (Test-Path $entry)) { throw "restore-cli.ts not found (is the core installed at $HomeDir?)" }

$cliArgs = @($entry)
if ($List) { $cliArgs += "--list" }
if ($Snapshot) { $cliArgs += @("--snapshot", $Snapshot) }
if ($BackupDir) { $cliArgs += @("--backup-dir", $BackupDir) }
if ($MemosDataDir) { $cliArgs += @("--memos-data-dir", $MemosDataDir) }
if ($Force) { $cliArgs += "--force" }

$env:MEMOS_NOTES_HOME = $HomeDir
& $NodeExe @cliArgs
exit $LASTEXITCODE
