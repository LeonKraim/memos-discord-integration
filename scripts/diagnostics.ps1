# Prints a redacted health snapshot for troubleshooting Memos Notes.
#
#   powershell -ExecutionPolicy Bypass -File scripts\diagnostics.ps1
#
# Shows: core /health, data home file presence (never token or PAT values),
# config summary with secrets redacted, installed runtime + Memos binary,
# Startup launcher, recent core.log tail (redacted), Discord/Vencord paths.
[CmdletBinding()]
param(
    [string]$HomeDir = (Join-Path $env:APPDATA "MemosNotes")
)

$ErrorActionPreference = "Continue"

function Protect-Text([string]$Text) {
    if ($null -eq $Text) { return "" }
    $t = [regex]::Replace($Text, 'memos_pat_[A-Za-z0-9_\-]+', 'memos_pat_<redacted>')
    $t = [regex]::Replace($t, '(?i)Bearer\s+[A-Za-z0-9._\-]+', 'Bearer <redacted>')
    $t = [regex]::Replace($t, '"pat"\s*:\s*"[^"]*"', '"pat": "<redacted>"')
    return $t
}

Write-Host "== Memos Notes diagnostics =="
Write-Host "Time: $(Get-Date -Format o)"
Write-Host "Data home: $HomeDir"

$configFile = Join-Path $HomeDir "config.json"
$port = 5321
if (Test-Path $configFile) {
    try {
        $cfg = Get-Content -Raw -Path $configFile | ConvertFrom-Json
        if ($cfg.port) { $port = [int]$cfg.port }
        Write-Host ""
        Write-Host "== Config (redacted) =="
        $safe = [ordered]@{}
        foreach ($k in @("memosUrl", "memosDataDir", "memosManage", "memosBinary", "username", "backupDir", "retention", "backupIntervalMinutes", "port", "collapseAfterSeconds")) {
            if ($cfg.PSObject.Properties.Name -contains $k) { $safe[$k] = $cfg.$k }
        }
        $safe["pat"] = if ($cfg.pat) { "(configured, hidden)" } else { "(empty)" }
        $safe | ConvertTo-Json | Write-Host
    } catch {
        Write-Host "Could not parse config.json: $($_.Exception.Message)"
    }
} else {
    Write-Host "config.json not found at $configFile"
}

Write-Host ""
Write-Host "== Files =="
foreach ($rel in @("app\src\core\index.ts", "memos\memos.exe", "memos-data\memos_prod.db", "state.db", "logs\core.log")) {
    $p = Join-Path $HomeDir $rel
    if (Test-Path $p) {
        $item = Get-Item $p
        Write-Host ("  [ok]   {0} ({1} bytes, {2})" -f $rel, $item.Length, $item.LastWriteTime.ToString("s"))
    } else {
        Write-Host ("  [miss] {0}" -f $rel)
    }
}
$tokenFile = Join-Path $HomeDir "core-token.txt"
Write-Host ("  core-token.txt: " + $(if (Test-Path $tokenFile) { "present" } else { "missing" }))

$startup = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Startup\MemosNotesCore.vbs"
Write-Host ("  Startup launcher: " + $(if (Test-Path $startup) { $startup } else { "not installed" }))

Write-Host ""
Write-Host "== Core health (127.0.0.1:$port) =="
try {
    $h = Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -TimeoutSec 3
    Write-Host ("  ok={0} app={1} coreVersion={2}" -f $h.ok, $h.app, $h.coreVersion)
} catch {
    Write-Host "  Core is not answering: $($_.Exception.Message)"
}

Write-Host ""
Write-Host "== Discord / Vencord =="
$discordDir = Join-Path $env:LOCALAPPDATA "Discord"
if (Test-Path $discordDir) {
    $apps = Get-ChildItem -Path $discordDir -Directory -Filter "app-*" -ErrorAction SilentlyContinue | Sort-Object Name
    foreach ($a in $apps) { Write-Host ("  Discord app: " + $a.Name) }
}
$vencordDist = Join-Path $env:APPDATA "Vencord\dist\renderer.js"
if (Test-Path $vencordDist) {
    $item = Get-Item $vencordDist
    Write-Host ("  Vencord renderer.js: {0} bytes, modified {1}" -f $item.Length, $item.LastWriteTime.ToString("s"))
    $raw = [System.IO.File]::ReadAllBytes($vencordDist)
    $sha = [System.Security.Cryptography.SHA256]::Create().ComputeHash($raw)
    Write-Host ("  renderer.js sha256: " + ([BitConverter]::ToString($sha) -replace "-", "").ToLowerInvariant())
} else {
    Write-Host "  Vencord dist not found at $vencordDist"
}

Write-Host ""
Write-Host "== Recent core.log (last 30 lines, redacted) =="
$log = Join-Path $HomeDir "logs\core.log"
if (Test-Path $log) {
    $tail = Get-Content -Path $log -Tail 30 -ErrorAction SilentlyContinue
    foreach ($line in $tail) { Write-Host ("  " + (Protect-Text $line)) }
} else {
    Write-Host "  (no log file yet)"
}
