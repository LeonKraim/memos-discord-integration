/**
 * Integration: operational scripts (install/uninstall/diagnostics/backup-now/
 * restore PowerShell wrappers + sync-plugin.mjs). Every test runs against
 * temp home/APPDATA folders so the real installation is never touched.
 * PowerShell tests are Windows-only.
 */
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../..");
const PS = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

const cleanup: string[] = [];
const spawnedHomes: string[] = [];

function tempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    cleanup.push(dir);
    return dir;
}

afterEach(() => {
    // Kill any core started by install-core.ps1 tests (only processes whose
    // command line references a temp home created by this suite).
    if (process.platform === "win32" && spawnedHomes.length) {
        for (const home of spawnedHomes.splice(0)) {
            const entry = join(home, "app", "src", "core", "index.ts");
            const script = [
                `Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |`,
                `Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf('${entry.replace(/'/g, "''")}', [StringComparison]::OrdinalIgnoreCase) -ge 0 } |`,
                `ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop } catch {} }`,
            ].join(" ");
            spawnSync(PS, ["-NoProfile", "-NoLogo", "-NonInteractive", "-Command", script], { encoding: "utf-8", timeout: 20_000 });
        }
    }
});

afterAll(() => {
    for (const dir of cleanup.splice(0)) {
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
});

function runPs(script: string, args: string[], extraEnv: Record<string, string> = {}): SpawnSyncReturns<string> {
    return spawnSync(PS, ["-NoProfile", "-NoLogo", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(ROOT, "scripts", script), ...args], {
        encoding: "utf-8",
        timeout: 90_000,
        env: { ...process.env, ...extraEnv },
    });
}

function parseJsonOutput(text: string): any {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
        try { return JSON.parse(text.slice(start, end + 1)); } catch { /* fall through */ }
    }
    return null;
}

function writeConfig(home: string, patch: Record<string, unknown> = {}): Record<string, unknown> {
    const dataDir = join(home, "memos-data");
    mkdirSync(dataDir, { recursive: true });
    const cfg = {
        memosUrl: "http://127.0.0.1:59996",
        memosDataDir: dataDir,
        memosManage: false,
        memosBinary: join(home, "memos", "memos.exe"),
        username: "owner",
        pat: "",
        backupDir: "",
        retention: 5,
        backupIntervalMinutes: 60,
        port: 54411,
        collapseAfterSeconds: 120,
        ...patch,
    };
    writeFileSync(join(home, "config.json"), JSON.stringify(cfg, null, 2), "utf-8");
    return cfg;
}

function makeMemosDb(dataDir: string, rows: Array<[string, string]>): void {
    mkdirSync(dataDir, { recursive: true });
    const db = new DatabaseSync(join(dataDir, "memos_prod.db"));
    db.exec("CREATE TABLE IF NOT EXISTS memo (id TEXT PRIMARY KEY, content TEXT NOT NULL)");
    for (const [id, content] of rows) {
        db.prepare("INSERT OR REPLACE INTO memo (id, content) VALUES (?, ?)").run(id, content);
    }
    db.close();
}

function freePort(): Promise<number> {
    return new Promise((resolvePort, reject) => {
        const srv = createServer();
        srv.once("error", reject);
        srv.listen(0, "127.0.0.1", () => {
            const addr = srv.address();
            const port = typeof addr === "object" && addr ? addr.port : 0;
            srv.close(() => resolvePort(port));
        });
    });
}

let fixtureProject = "";
beforeAll(() => {
    if (process.platform !== "win32") return;
    const root = mkdtempSync(join(tmpdir(), "mn-scriptfixture-"));
    cleanup.push(root);
    fixtureProject = join(root, "project");
    mkdirSync(join(fixtureProject, "src"), { recursive: true });
    cpSync(join(ROOT, "src", "shared"), join(fixtureProject, "src", "shared"), { recursive: true });
    cpSync(join(ROOT, "src", "core"), join(fixtureProject, "src", "core"), { recursive: true });
    cpSync(join(ROOT, "package.json"), join(fixtureProject, "package.json"));
    mkdirSync(join(fixtureProject, "node_modules"), { recursive: true });
    cpSync(join(ROOT, "node_modules", "zod"), join(fixtureProject, "node_modules", "zod"), { recursive: true });
    mkdirSync(join(fixtureProject, ".cache", "memos", "26.11.3"), { recursive: true });
    writeFileSync(join(fixtureProject, ".cache", "memos", "26.11.3", "memos.exe"), "fixture-memos-binary");
});

describe("scripts: sync-plugin.mjs", () => {
    function runSync(args: string[], env: Record<string, string> = {}) {
        return spawnSync(process.execPath, [join(ROOT, "scripts", "sync-plugin.mjs"), ...args], {
            encoding: "utf-8",
            timeout: 30_000,
            env: { ...process.env, ...env },
        });
    }

    it("copies the userplugin into a Vencord checkout and removes stale files", () => {
        const vencord = tempDir("mn-vencord-");
        const dest = join(vencord, "src", "userplugins", "memosNotes");
        mkdirSync(dest, { recursive: true });
        writeFileSync(join(dest, "stale-old-file.txt"), "old");

        const r = runSync([vencord]);
        expect(r.status).toBe(0);
        expect(r.stdout).toContain("Synced");
        for (const f of ["index.tsx", "native.ts", "portal.tsx", "styles.css", "types.ts", "util.ts", "dmOrder.ts"]) {
            expect(existsSync(join(dest, f)), f).toBe(true);
        }
        expect(existsSync(join(dest, "ui", "MemosChatView.tsx"))).toBe(true);
        expect(existsSync(join(dest, "stale-old-file.txt"))).toBe(false);
        // Copied content matches the source plugin.
        expect(readFileSync(join(dest, "index.tsx"), "utf-8")).toBe(readFileSync(join(ROOT, "src", "userplugins", "memosNotes", "index.tsx"), "utf-8"));
    });

    it("honors VENCORD_DIR and fails clearly for a missing checkout", () => {
        const vencord = tempDir("mn-vencord-env-");
        const r = runSync([], { VENCORD_DIR: vencord });
        expect(r.status).toBe(0);
        expect(existsSync(join(vencord, "src", "userplugins", "memosNotes", "index.tsx"))).toBe(true);

        const missing = join(tempDir("mn-vencord-missing-"), "does-not-exist");
        const bad = runSync([missing]);
        expect(bad.status).toBe(1);
        expect(bad.stderr).toContain("Vencord checkout not found");
    });
});

describe.skipIf(process.platform !== "win32")("scripts: PowerShell operations", () => {
    it("install-core.ps1 lays down runtime, pinned binary, default config and dirs without starting", () => {
        const home = tempDir("mn-install-home-");
        const appData = tempDir("mn-install-appdata-");
        const r = runPs("install-core.ps1", [
            "-ProjectDir", fixtureProject,
            "-HomeDir", home,
            "-NodeExe", process.execPath,
            "-NoStartup",
            "-NoStart",
        ], { APPDATA: appData });
        expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
        expect(r.stdout).toContain("Memos Notes core installed");

        expect(existsSync(join(home, "app", "src", "core", "index.ts"))).toBe(true);
        expect(existsSync(join(home, "app", "src", "core", "backup.ts"))).toBe(true);
        expect(existsSync(join(home, "app", "src", "shared", "protocol.ts"))).toBe(true);
        expect(existsSync(join(home, "app", "package.json"))).toBe(true);
        expect(existsSync(join(home, "app", "node_modules", "zod", "package.json"))).toBe(true);
        expect(readFileSync(join(home, "memos", "memos.exe"), "utf-8")).toBe("fixture-memos-binary");
        expect(existsSync(join(home, "memos-data"))).toBe(true);
        expect(existsSync(join(home, "logs"))).toBe(true);

        const cfg = JSON.parse(readFileSync(join(home, "config.json"), "utf-8"));
        expect(cfg.memosUrl).toBe("http://127.0.0.1:5230");
        expect(cfg.memosDataDir).toBe(join(home, "memos-data"));
        expect(cfg.memosManage).toBe(true);
        expect(cfg.memosBinary).toBe(join(home, "memos", "memos.exe"));
        expect(cfg.username).toBe("owner");
        expect(cfg.pat).toBe("");
        expect(cfg.backupDir).toBe("");
        expect(cfg.retention).toBe(14);
        expect(cfg.backupIntervalMinutes).toBe(360);
        expect(cfg.port).toBe(5321);
        expect(cfg.collapseAfterSeconds).toBe(120);

        // -NoStartup: no launcher in the (temp) Startup folder.
        expect(existsSync(join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "MemosNotesCore.vbs"))).toBe(false);
    });

    it("install-core.ps1 keeps an existing config, replaces the runtime cleanly, and writes the Startup launcher", () => {
        const home = tempDir("mn-reinstall-home-");
        const appData = tempDir("mn-reinstall-appdata-");
        const backupDir = tempDir("mn-reinstall-backups-");
        writeConfig(home, { backupDir, retention: 3, port: 54412 });
        const original = readFileSync(join(home, "config.json"), "utf-8");
        mkdirSync(join(home, "app", "src", "core"), { recursive: true });
        writeFileSync(join(home, "app", "src", "core", "stale.ts"), "old");

        const r = runPs("install-core.ps1", [
            "-ProjectDir", fixtureProject,
            "-HomeDir", home,
            "-NodeExe", process.execPath,
            "-NoStart",
        ], { APPDATA: appData });
        expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
        expect(readFileSync(join(home, "config.json"), "utf-8")).toBe(original);
        expect(existsSync(join(home, "app", "src", "core", "stale.ts"))).toBe(false);
        expect(existsSync(join(home, "app", "src", "core", "index.ts"))).toBe(true);

        const vbs = join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "MemosNotesCore.vbs");
        expect(existsSync(vbs)).toBe(true);
        const text = readFileSync(vbs, "utf-8");
        expect(text).toContain("MEMOS_NOTES_HOME");
        expect(text).toContain(home);
        expect(text).toContain(join(home, "app", "src", "core", "index.ts"));
        expect(text).toContain(process.execPath);
    });

    it("install-core.ps1 starts the core on a custom home and waits for /health", async () => {
        const home = tempDir("mn-start-home-");
        const appData = tempDir("mn-start-appdata-");
        const port = await freePort();
        writeConfig(home, { port });
        spawnedHomes.push(home);

        const r = runPs("install-core.ps1", [
            "-ProjectDir", fixtureProject,
            "-HomeDir", home,
            "-NodeExe", process.execPath,
            "-NoStartup",
        ], { APPDATA: appData });
        expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
        expect(r.stdout).toContain("Starting core");
        expect(r.stdout).toContain("Memos Notes core installed");

        const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3000) });
        expect(res.ok).toBe(true);
        const body = (await res.json()) as { ok: boolean; app: string; coreVersion: string };
        expect(body.ok).toBe(true);
        expect(body.app).toBe("MemosNotes");
        expect(typeof body.coreVersion).toBe("string");
        // It resolved its home from MEMOS_NOTES_HOME: logs/config live under the temp home.
        expect(existsSync(join(home, "logs", "core.log"))).toBe(true);
        expect(existsSync(join(home, "core-token.txt"))).toBe(true);
    });

    it("uninstall-core.ps1 stops only the core from its own home, removes runtime + launcher, and keeps notes/data", () => {
        const home = tempDir("mn-uninstall-home-");
        const appData = tempDir("mn-uninstall-appdata-");
        const externalBackup = tempDir("mn-uninstall-backup-");
        writeConfig(home);
        mkdirSync(join(home, "app", "src", "core"), { recursive: true });
        writeFileSync(join(home, "app", "src", "core", "index.ts"), "runtime");
        writeFileSync(join(home, "core-token.txt"), "token");
        writeFileSync(join(home, "state.db"), "state");
        writeFileSync(join(home, "memos-data", "memos_prod.db"), "db");
        mkdirSync(join(home, "logs"), { recursive: true });
        writeFileSync(join(home, "logs", "core.log"), "log");
        mkdirSync(join(home, "memos"), { recursive: true });
        writeFileSync(join(home, "memos", "memos.exe"), "bin");
        mkdirSync(join(externalBackup, "backup-20260101-000000"), { recursive: true });
        writeFileSync(join(externalBackup, "backup-20260101-000000", "manifest.json"), "{}");
        const startupDir = join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
        mkdirSync(startupDir, { recursive: true });
        const launcher = join(startupDir, "MemosNotesCore.vbs");
        writeFileSync(launcher, "' launcher");
        writeFileSync(join(appData, "keep-other.vbs"), "other");

        const r = runPs("uninstall-core.ps1", ["-HomeDir", home], { APPDATA: appData });
        expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
        expect(r.stdout).toContain("Removed startup launcher");
        expect(r.stdout).toContain("Removed runtime");
        expect(r.stdout).toContain("Kept data");

        expect(existsSync(join(home, "app"))).toBe(false);
        expect(existsSync(launcher)).toBe(false);
        expect(existsSync(join(appData, "keep-other.vbs"))).toBe(true);
        expect(existsSync(join(home, "config.json"))).toBe(true);
        expect(existsSync(join(home, "core-token.txt"))).toBe(true);
        expect(existsSync(join(home, "state.db"))).toBe(true);
        expect(existsSync(join(home, "memos-data", "memos_prod.db"))).toBe(true);
        expect(existsSync(join(home, "logs", "core.log"))).toBe(true);
        expect(existsSync(join(home, "memos", "memos.exe"))).toBe(true);
        expect(existsSync(join(externalBackup, "backup-20260101-000000", "manifest.json"))).toBe(true);

        // Second run with -RemoveData deletes the data home but never the external backup folder.
        mkdirSync(join(home, "app"), { recursive: true });
        const r2 = runPs("uninstall-core.ps1", ["-HomeDir", home, "-RemoveData"], { APPDATA: appData });
        expect(r2.status, `${r2.stdout}\n${r2.stderr}`).toBe(0);
        expect(r2.stdout).toContain("Removed data home");
        expect(existsSync(home)).toBe(false);
        expect(existsSync(join(externalBackup, "backup-20260101-000000", "manifest.json"))).toBe(true);
    });

    it("uninstall-core.ps1 only stops the core from its own home and leaves other cores alone", () => {
        const home = tempDir("mn-uninstall-scope-");
        const appData = tempDir("mn-uninstall-scope-appdata-");
        writeConfig(home);
        mkdirSync(join(home, "app"), { recursive: true });
        const otherHome = tempDir("mn-other-home-");
        const marker = join(otherHome, "keep-alive.txt");
        const sleeper = join(otherHome, "sleep.js");
        writeFileSync(sleeper, "setTimeout(() => {}, 60000);");
        const otherEntry = join(otherHome, "app", "src", "core", "index.ts");
        mkdirSync(join(otherHome, "app", "src", "core"), { recursive: true });
        const startOther = spawnSync(PS, [
            "-NoProfile", "-NoLogo", "-NonInteractive", "-Command",
            `$p = Start-Process -FilePath '${process.execPath.replace(/'/g, "''")}' -ArgumentList @('${sleeper.replace(/'/g, "''")}', '${otherEntry.replace(/'/g, "''")}') -WorkingDirectory '${otherHome.replace(/'/g, "''")}' -WindowStyle Hidden -PassThru; Set-Content -Path '${marker.replace(/'/g, "''")}' -Value $p.Id`,
        ], { encoding: "utf-8", timeout: 20_000, env: { ...process.env, APPDATA: appData } });
        expect(startOther.status, startOther.stderr).toBe(0);
        const otherPid = Number(readFileSync(marker, "utf-8").trim());
        try {
            const r = runPs("uninstall-core.ps1", ["-HomeDir", home], { APPDATA: appData });
            expect(r.status, `${r.stdout}
${r.stderr}`).toBe(0);
            expect(r.stdout).not.toContain("Stopped 1 running core");
            const alive = spawnSync(PS, [
                "-NoProfile", "-NoLogo", "-NonInteractive", "-Command",
                `if (Get-Process -Id ${otherPid} -ErrorAction SilentlyContinue) { 'alive' } else { 'gone' }`,
            ], { encoding: "utf-8", timeout: 15_000 });
            expect(alive.stdout.trim()).toBe("alive");
        } finally {
            spawnSync(PS, ["-NoProfile", "-NoLogo", "-NonInteractive", "-Command", `Stop-Process -Id ${otherPid} -Force -ErrorAction SilentlyContinue`], { encoding: "utf-8", timeout: 15_000 });
        }
    });

    it("backup-now.ps1 writes a verified snapshot using the saved config", () => {
        const home = tempDir("mn-backupnow-home-");
        const backupDir = tempDir("mn-backupnow-out-");
        const dataDir = join(home, "memos-data");
        makeMemosDb(dataDir, [["m1", "hello"], ["m2", "world"]]);
        writeConfig(home, { backupDir, memosDataDir: dataDir });

        const r = runPs("backup-now.ps1", [
            "-ProjectDir", ROOT,
            "-HomeDir", home,
            "-NodeExe", process.execPath,
        ], { APPDATA: tempDir("mn-backupnow-appdata-") });
        expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
        const json = parseJsonOutput(r.stdout);
        expect(json?.ok).toBe(true);
        expect(json?.memoCount).toBe(2);
        expect(typeof json?.snapshot).toBe("string");
        expect(existsSync(join(backupDir, json.snapshot, "manifest.json"))).toBe(true);
        expect(existsSync(join(backupDir, json.snapshot, "memos_prod.db"))).toBe(true);

        const second = runPs("backup-now.ps1", ["-ProjectDir", ROOT, "-HomeDir", home, "-NodeExe", process.execPath], { APPDATA: tempDir("mn-backupnow-appdata2-") });
        expect(second.status, `${second.stdout}\n${second.stderr}`).toBe(0);
        const json2 = parseJsonOutput(second.stdout);
        expect(json2?.ok).toBe(true);
        expect(json2?.snapshot).not.toBe(json?.snapshot);
    });

    it("backup-now.ps1 fails clearly when no backup folder is configured", () => {
        const home = tempDir("mn-backupnow-noconf-");
        writeConfig(home);
        const r = runPs("backup-now.ps1", ["-ProjectDir", ROOT, "-HomeDir", home, "-NodeExe", process.execPath], { APPDATA: tempDir("mn-bn-appdata-") });
        expect(r.status).toBe(1);
        expect(`${r.stdout}\n${r.stderr}`).toContain("No backup folder is configured");
    });

    it("restore.ps1 lists snapshots and restores one into a fresh data folder", () => {
        const home = tempDir("mn-restore-home-");
        const backupDir = tempDir("mn-restore-backups-");
        const dataDir = join(home, "memos-data");
        makeMemosDb(dataDir, [["m1", "hello"], ["m2", "world"], ["m3", "three"]]);
        writeConfig(home, { backupDir, memosDataDir: dataDir });
        const appData = tempDir("mn-restore-appdata-");
        const backed = runPs("backup-now.ps1", ["-ProjectDir", ROOT, "-HomeDir", home, "-NodeExe", process.execPath], { APPDATA: appData });
        expect(backed.status, backed.stderr).toBe(0);
        const snap = parseJsonOutput(backed.stdout).snapshot as string;

        const list = runPs("restore.ps1", ["-ProjectDir", ROOT, "-HomeDir", home, "-NodeExe", process.execPath, "-List"], { APPDATA: appData });
        expect(list.status, `${list.stdout}\n${list.stderr}`).toBe(0);
        expect(list.stdout).toContain(snap);
        expect(list.stdout).toContain("ok");
        expect(list.stdout).toContain("3 memos");

        const targetDir = join(tempDir("mn-restore-target-"), "memos-data");
        const restore = runPs("restore.ps1", [
            "-ProjectDir", ROOT,
            "-HomeDir", home,
            "-NodeExe", process.execPath,
            "-Snapshot", snap,
            "-MemosDataDir", targetDir,
        ], { APPDATA: appData });
        expect(restore.status, `${restore.stdout}\n${restore.stderr}`).toBe(0);
        const json = parseJsonOutput(restore.stdout);
        expect(json?.ok).toBe(true);
        expect(json?.restored?.snapshot).toBe(snap);
        expect(json?.restored?.memoCount).toBe(3);
        expect(existsSync(join(targetDir, "memos_prod.db"))).toBe(true);
    });

    it("diagnostics.ps1 reports health/files and redacts tokens, PATs and bearer headers", () => {
        const home = tempDir("mn-diag-home-");
        const appData = tempDir("mn-diag-appdata-");
        const backupDir = tempDir("mn-diag-backups-");
        writeConfig(home, { port: 59995, pat: "memos_pat_SUPERSECRETVALUE123", backupDir });
        writeFileSync(join(home, "core-token.txt"), "CORE_TOKEN_SECRET_ABC");
        mkdirSync(join(home, "logs"), { recursive: true });
        writeFileSync(
            join(home, "logs", "core.log"),
            [
                "normal line: core started",
                "auth header Bearer LEAKBEARER456 used with memos_pat_LEAKME123",
                'config dump {"pat":"LEAKJSON789"}',
            ].join("\n"),
        );

        const r = runPs("diagnostics.ps1", ["-HomeDir", home], { APPDATA: appData });
        expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
        const out = `${r.stdout}\n${r.stderr}`;
        expect(out).toContain("== Memos Notes diagnostics ==");
        expect(out).toContain("Data home: " + home);
        expect(out).toContain("(configured, hidden)");
        expect(out).toContain("core-token.txt: present");
        expect(out).toContain("normal line: core started");
        expect(out).toContain("memos_pat_<redacted>");
        expect(out).toContain("Bearer <redacted>");
        expect(out).toContain('"pat": "<redacted>"');
        expect(out).toContain("Core is not answering");
        for (const secret of ["SUPERSECRETVALUE123", "CORE_TOKEN_SECRET_ABC", "LEAKME123", "LEAKBEARER456", "LEAKJSON789"]) {
            expect(out).not.toContain(secret);
        }
    });
});
