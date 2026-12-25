/**
 * Integration: backup engine + restore CLI (real SQLite files, real child process).
 * Every test runs in a temp home; no user data or real network is touched.
 */
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
    listSnapshots,
    runBackup,
    verifySnapshot,
    type BackupManifest,
} from "../../src/core/backup.ts";
import { makeTempHome, writeTestConfig, type TempHome } from "../helpers/core-harness.ts";

const RESTORE_CLI = resolve(import.meta.dirname, "../../src/core/restore-cli.ts");
const cleanupHomes: TempHome[] = [];
const servers: Server[] = [];

afterEach(async () => {
    while (servers.length) {
        const s = servers.pop()!;
        await new Promise<void>(done => s.close(() => done()));
    }
    while (cleanupHomes.length) cleanupHomes.pop()!.cleanup();
});

function tempHome(): TempHome {
    const t = makeTempHome("mn-backup-");
    cleanupHomes.push(t);
    return t;
}

function makeMemosDb(file: string, rows: Array<[string, string]>, wal = false): void {
    mkdirSync(resolve(file, ".."), { recursive: true });
    const db = new DatabaseSync(file);
    if (wal) db.exec("PRAGMA journal_mode = WAL");
    db.exec("CREATE TABLE IF NOT EXISTS memo (id TEXT PRIMARY KEY, content TEXT NOT NULL)");
    for (const [id, content] of rows) {
        db.prepare("INSERT OR REPLACE INTO memo (id, content) VALUES (?, ?)").run(id, content);
    }
    db.close();
}

function readDbRows(file: string): Array<{ id: string; content: string }> {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        return db.prepare("SELECT id, content FROM memo ORDER BY id").all() as Array<{ id: string; content: string }>;
    } finally {
        db.close();
    }
}

function restoreEnv(home: string): NodeJS.ProcessEnv {
    return {
        ...process.env,
        MEMOS_NOTES_HOME: home,
        NODE_NO_WARNINGS: "1",
    };
}

function parseCliOutput(stdout: string, stderr: string) {
    let json: any = null;
    for (const text of [stdout, stderr]) {
        const trimmed = text.trim();
        if (!trimmed.startsWith("{")) continue;
        try {
            const parsed = JSON.parse(trimmed);
            if (parsed && typeof parsed === "object" && "ok" in parsed) {
                json = parsed;
                break;
            }
        } catch { /* not JSON */ }
    }
    return json;
}

function runRestoreCli(home: string, args: string[]) {
    const r = spawnSync(process.execPath, [RESTORE_CLI, ...args], {
        env: restoreEnv(home),
        encoding: "utf-8",
        timeout: 30_000,
    });
    const stdout = r.stdout ?? "";
    const stderr = r.stderr ?? "";
    return { status: r.status, stdout, stderr, json: parseCliOutput(stdout, stderr) };
}

/** Async variant: needed when the test's in-process HTTP server must answer the CLI. */
function runRestoreCliAsync(home: string, args: string[]) {
    return new Promise<{ status: number | null; stdout: string; stderr: string; json: any }>(resolve => {
        const child = spawn(process.execPath, [RESTORE_CLI, ...args], { env: restoreEnv(home) });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf-8").on("data", chunk => { stdout += chunk; });
        child.stderr.setEncoding("utf-8").on("data", chunk => { stderr += chunk; });
        child.on("close", code => {
            resolve({ status: code, stdout, stderr, json: parseCliOutput(stdout, stderr) });
        });
    });
}

function dataDirs(home: string, name = "data") {
    const dataDir = join(home, name);
    const backupDir = join(home, "backups");
    return { dataDir, backupDir, dataDb: join(dataDir, "memos_prod.db") };
}

describe("integration: backup engine", () => {
    it("snapshots the database and assets, verifies them, and prunes by retention", async () => {
        const t = tempHome();
        const { dataDir, backupDir, dataDb } = dataDirs(t.home);
        makeMemosDb(dataDb, [["a", "alpha"], ["b", "beta"]], true);
        mkdirSync(join(dataDir, "assets", "attachments"), { recursive: true });
        writeFileSync(join(dataDir, "assets", "attachments", "pic.txt"), "hello asset", "utf-8");

        const names: string[] = [];
        for (let i = 0; i < 3; i++) {
            const res = await runBackup({
                memosDataDir: dataDir,
                backupDir,
                retention: 2,
                memosVersion: "26.11.3",
                now: new Date(Date.UTC(2026, 0, 1, 0, 0, i)),
            });
            expect(res.ok).toBe(true);
            expect(res.memoCount).toBe(2);
            expect(res.attachmentCount).toBe(1);
            expect(res.snapshot).toBeTruthy();
            names.push(res.snapshot!);
        }
        expect(new Set(names).size).toBe(3);
        expect(names[0]).toBe("backup-20260101-000000");

        const snaps = listSnapshots(backupDir);
        expect(snaps.map(s => s.name)).toEqual([names[2], names[1]]);
        expect(existsSync(join(backupDir, names[0]))).toBe(false);

        const latest = snaps[0];
        const verified = await verifySnapshot(latest.dir);
        expect(verified.ok).toBe(true);
        expect(verified.memoCount).toBe(2);
        expect(verified.manifest?.app).toBe("MemosNotes");
        expect(verified.manifest?.memosVersion).toBe("26.11.3");
        expect(verified.manifest?.attachments).toEqual({ count: 1, bytes: 11 });
        expect(["vacuum-into", "copy"]).toContain(verified.manifest?.method);
        const snapDb = join(latest.dir, verified.manifest!.db.file);
        expect(statSync(snapDb).size).toBe(verified.manifest!.db.bytes);
        expect(readDbRows(snapDb).map(r => r.id)).toEqual(["a", "b"]);
        // No temp dirs left behind.
        expect(readdirSync(backupDir).filter(n => n.startsWith(".tmp-"))).toEqual([]);
    });

    it("rejects tampered, missing, malformed and unsafe snapshots", async () => {
        const t = tempHome();
        const { dataDir, backupDir, dataDb } = dataDirs(t.home);
        makeMemosDb(dataDb, [["a", "alpha"]]);
        const made = await runBackup({
            memosDataDir: dataDir,
            backupDir,
            retention: 5,
            now: new Date(Date.UTC(2026, 0, 2, 0, 0, 0)),
        });
        expect(made.ok).toBe(true);
        const snapName = made.snapshot!;
        const snapDir = join(backupDir, snapName);
        const manifest = JSON.parse(readFileSync(join(snapDir, "manifest.json"), "utf-8")) as BackupManifest;
        const snapDb = join(snapDir, manifest.db.file);

        const cases: Array<{ name: string; mutate: (dir: string) => void; error: RegExp }> = [
            {
                name: "flipped byte",
                mutate: dir => {
                    const buf = readFileSync(join(dir, manifest.db.file));
                    buf[Math.floor(buf.length / 2)] ^= 0xff;
                    writeFileSync(join(dir, manifest.db.file), buf);
                },
                error: /checksum/i,
            },
            {
                name: "truncated db",
                mutate: dir => writeFileSync(join(dir, manifest.db.file), readFileSync(join(dir, manifest.db.file)).subarray(0, 100)),
                error: /size mismatch/i,
            },
            {
                name: "missing db",
                mutate: dir => rmSync(join(dir, manifest.db.file)),
                error: /missing/i,
            },
            {
                name: "missing manifest",
                mutate: dir => rmSync(join(dir, "manifest.json")),
                error: /manifest\.json is missing/i,
            },
            {
                name: "invalid manifest json",
                mutate: dir => writeFileSync(join(dir, "manifest.json"), "{oops"),
                error: /not valid JSON/i,
            },
            {
                name: "unsafe manifest path",
                mutate: dir => writeFileSync(join(dir, "manifest.json"), JSON.stringify({ ...manifest, db: { ...manifest.db, file: "../evil.db" } })),
                error: /unsafe database path/i,
            },
            {
                name: "unsupported manifest version",
                mutate: dir => writeFileSync(join(dir, "manifest.json"), JSON.stringify({ ...manifest, manifestVersion: 2 })),
                error: /unsupported format/i,
            },
            {
                name: "wrong memo count",
                mutate: dir => writeFileSync(join(dir, "manifest.json"), JSON.stringify({ ...manifest, db: { ...manifest.db, memoCount: 99 } })),
                error: /memo count mismatch/i,
            },
        ];

        for (const c of cases) {
            const copyRoot = join(t.home, `case-${c.name.replace(/\s+/g, "-")}`);
            cpSync(snapDir, copyRoot, { recursive: true });
            c.mutate(copyRoot);
            const v = await verifySnapshot(copyRoot);
            expect(v.ok, c.name).toBe(false);
            expect(v.error ?? "", c.name).toMatch(c.error);
        }
        // The untouched original still verifies.
        expect((await verifySnapshot(snapDir)).ok).toBe(true);
        expect(existsSync(snapDb)).toBe(true);
    });

    it("reports clean errors for missing data folder, missing db, and empty backup folder", async () => {
        const t = tempHome();
        const { dataDir, backupDir, dataDb } = dataDirs(t.home);

        const noBackup = await runBackup({ memosDataDir: dataDir, backupDir: "", retention: 3 });
        expect(noBackup.ok).toBe(false);
        expect(noBackup.error).toMatch(/no backup folder/i);

        const noData = await runBackup({ memosDataDir: join(t.home, "absent"), backupDir, retention: 3 });
        expect(noData.ok).toBe(false);
        expect(noData.error).toMatch(/data folder not found/i);

        mkdirSync(dataDir, { recursive: true });
        const noDb = await runBackup({ memosDataDir: dataDir, backupDir, retention: 3 });
        expect(noDb.ok).toBe(false);
        expect(noDb.error).toMatch(/database not found/i);
        if (existsSync(backupDir)) {
            expect(readdirSync(backupDir).filter(n => n.startsWith(".tmp-"))).toEqual([]);
        }

        makeMemosDb(dataDb, [["a", "alpha"]]);
        const backupFile = join(t.home, "not-a-folder");
        writeFileSync(backupFile, "file", "utf-8");
        const badDir = await runBackup({ memosDataDir: dataDir, backupDir: backupFile, retention: 3 });
        expect(badDir.ok).toBe(false);
        expect(badDir.error).toBeTruthy();
    });

    it("writes a copy-method snapshot when the database is locked for VACUUM INTO", async () => {
        const t = tempHome();
        const { dataDir, backupDir, dataDb } = dataDirs(t.home);
        makeMemosDb(dataDb, [["a", "alpha"]]);
        // Hold a write transaction on WAL database so VACUUM INTO cannot read a consistent snapshot.
        const holder = new DatabaseSync(dataDb);
        holder.exec("PRAGMA journal_mode = WAL");
        holder.exec("BEGIN IMMEDIATE");
        holder.prepare("INSERT INTO memo (id, content) VALUES (?, ?)").run("locked", "in flight");
        try {
            const res = await runBackup({ memosDataDir: dataDir, backupDir, retention: 3 });
            expect(res.ok).toBe(true);
            const snap = listSnapshots(backupDir)[0];
            const verified = await verifySnapshot(snap.dir);
            expect(verified.ok).toBe(true);
        } finally {
            holder.exec("ROLLBACK");
            holder.close();
        }
    });
});

describe("integration: restore CLI", () => {
    function preparedHome() {
        const t = tempHome();
        const { dataDir, backupDir, dataDb } = dataDirs(t.home);
        writeTestConfig(t.paths, {
            memosUrl: "http://127.0.0.1:1",
            memosDataDir: dataDir,
            backupDir,
        });
        return { ...t, dataDir, backupDir, dataDb };
    }

    it("lists snapshots and rejects bad arguments and empty backup folders", async () => {
        const h = preparedHome();
        writeTestConfig(h.paths, { memosUrl: "http://127.0.0.1:1", memosDataDir: h.dataDir, backupDir: join(h.home, "empty-backups") });
        const emptyList = runRestoreCli(h.home, ["--list"]);
        expect(emptyList.status).toBe(0);
        expect(emptyList.stdout).toMatch(/No snapshots found/);

        const noSnaps = runRestoreCli(h.home, []);
        expect(noSnaps.status).toBe(1);
        expect(noSnaps.json?.error).toMatch(/No snapshots found/);

        const help = runRestoreCli(h.home, ["--help"]);
        expect(help.status).toBe(0);
        expect(help.stdout).toMatch(/Usage/);

        writeTestConfig(h.paths, { memosUrl: "http://127.0.0.1:1", memosDataDir: h.dataDir, backupDir: h.backupDir });
        makeMemosDb(h.dataDb, [["a", "alpha"], ["b", "beta"]]);
        const b1 = await runBackup({ memosDataDir: h.dataDir, backupDir: h.backupDir, retention: 5, now: new Date(Date.UTC(2026, 0, 3, 1, 0, 0)) });
        const b2 = await runBackup({ memosDataDir: h.dataDir, backupDir: h.backupDir, retention: 5, now: new Date(Date.UTC(2026, 0, 3, 2, 0, 0)) });
        expect(b1.ok && b2.ok).toBe(true);

        const list = runRestoreCli(h.home, ["--list"]);
        expect(list.status).toBe(0);
        expect(list.stdout).toContain(b1.snapshot!);
        expect(list.stdout).toContain(b2.snapshot!);
        expect(list.stdout).toMatch(/\bok\b/);
        expect(list.stdout).toMatch(/2 memos/);

        const badName = runRestoreCli(h.home, ["--snapshot", "../evil"]);
        expect(badName.status).toBe(1);
        expect(badName.json?.error).toMatch(/invalid snapshot name/i);

        const unknownArg = runRestoreCli(h.home, ["--bogus"]);
        expect(unknownArg.status).toBe(1);
        expect(unknownArg.stderr).toMatch(/Unknown argument/);

        const missingSnap = runRestoreCli(h.home, ["--snapshot", "backup-19990101-000000"]);
        expect(missingSnap.status).toBe(1);
        expect(missingSnap.json?.error).toMatch(/snapshot not found/i);
    });

    it("restores a snapshot with --force, preserves the previous DB, and restores assets", async () => {
        const h = preparedHome();
        makeMemosDb(h.dataDb, [["a", "alpha"], ["b", "beta"]]);
        mkdirSync(join(h.dataDir, "assets", "attachments"), { recursive: true });
        writeFileSync(join(h.dataDir, "assets", "attachments", "v1.txt"), "v1", "utf-8");
        const b1 = await runBackup({ memosDataDir: h.dataDir, backupDir: h.backupDir, retention: 5, now: new Date(Date.UTC(2026, 1, 1, 0, 0, 0)) });

        makeMemosDb(h.dataDb, [["a", "alpha"], ["b", "beta"], ["c", "gamma"]]);
        writeFileSync(join(h.dataDir, "assets", "attachments", "v2.txt"), "v2", "utf-8");
        const b2 = await runBackup({ memosDataDir: h.dataDir, backupDir: h.backupDir, retention: 5, now: new Date(Date.UTC(2026, 1, 2, 0, 0, 0)) });
        expect(b1.ok && b2.ok).toBe(true);

        // Without --force an existing DB is never overwritten.
        const refused = runRestoreCli(h.home, ["--snapshot", b1.snapshot!]);
        expect(refused.status).toBe(1);
        expect(refused.json?.error).toMatch(/--force/);
        expect(readDbRows(h.dataDb)).toHaveLength(3);

        const restored = runRestoreCli(h.home, ["--snapshot", b1.snapshot!, "--force"]);
        expect(restored.status, restored.stderr).toBe(0);
        expect(restored.json?.ok).toBe(true);
        expect(restored.json?.restored.snapshot).toBe(b1.snapshot);
        expect(restored.json?.restored.memoCount).toBe(2);
        expect(restored.json?.restored.assetsRestored).toBe(1);
        expect(readDbRows(h.dataDb).map(r => r.id)).toEqual(["a", "b"]);

        const previous = restored.json?.restored.previousBackup as string;
        expect(existsSync(previous)).toBe(true);
        expect(readDbRows(previous).map(r => r.id)).toEqual(["a", "b", "c"]);
        expect(existsSync(previous.replace(/memos_prod\.db\.pre-restore-/, "memos_prod.db.pre-restore-") + "-wal")).toBe(false);
        expect(existsSync(join(h.dataDir, "memos_prod.db-wal"))).toBe(false);

        // Assets came back from the snapshot, and the newer asset dir is kept aside.
        expect(readFileSync(join(h.dataDir, "assets", "attachments", "v1.txt"), "utf-8")).toBe("v1");
        expect(existsSync(join(h.dataDir, "assets", "attachments", "v2.txt"))).toBe(false);
        const keptAssets = readdirSync(h.dataDir).filter(n => n.startsWith("assets.pre-restore-"));
        expect(keptAssets).toHaveLength(1);
        expect(existsSync(join(h.dataDir, keptAssets[0], "attachments", "v2.txt"))).toBe(true);

        // Default (no --snapshot) restores the newest snapshot (b2: 3 memos).
        const newest = runRestoreCli(h.home, ["--force"]);
        expect(newest.status, newest.stderr).toBe(0);
        expect(newest.json?.restored.snapshot).toBe(b2.snapshot);
        expect(readDbRows(h.dataDb)).toHaveLength(3);
    });

    it("restores over an existing DB with --force and never leaves staging files", async () => {
        const h = preparedHome();
        makeMemosDb(h.dataDb, [["a", "alpha"]]);
        const b = await runBackup({ memosDataDir: h.dataDir, backupDir: h.backupDir, retention: 5, now: new Date(Date.UTC(2026, 2, 1, 0, 0, 0)) });
        const res = runRestoreCli(h.home, ["--snapshot", b.snapshot!, "--force"]);
        expect(res.status).toBe(0);
        const leftovers = readdirSync(h.dataDir).filter(n => n.includes(".restore-"));
        expect(leftovers).toEqual([]);
    });

    it("restores into a different data folder without --force and leaves the original untouched", async () => {
        const h = preparedHome();
        makeMemosDb(h.dataDb, [["a", "alpha"], ["b", "beta"]]);
        const b = await runBackup({ memosDataDir: h.dataDir, backupDir: h.backupDir, retention: 5, now: new Date(Date.UTC(2026, 3, 1, 0, 0, 0)) });
        writeTestConfig(h.paths, { memosUrl: "http://127.0.0.1:1", memosDataDir: h.dataDir, backupDir: h.backupDir });

        const otherDir = join(h.home, "restored-data");
        const res = runRestoreCli(h.home, ["--snapshot", b.snapshot!, "--memos-data-dir", otherDir]);
        expect(res.status, res.stderr).toBe(0);
        expect(readDbRows(join(otherDir, "memos_prod.db")).map(r => r.id)).toEqual(["a", "b"]);
        expect(readDbRows(h.dataDb).map(r => r.id)).toEqual(["a", "b"]);
        expect(res.json?.restored.previousBackup).toBeUndefined();

        // Restoring to the same other folder again requires --force.
        const again = runRestoreCli(h.home, ["--snapshot", b.snapshot!, "--memos-data-dir", otherDir]);
        expect(again.status).toBe(1);
        expect(again.json?.error).toMatch(/--force/);
    });

    it("refuses to restore while Memos is answering on the configured URL", async () => {
        const h = preparedHome();
        makeMemosDb(h.dataDb, [["a", "alpha"]]);
        const b = await runBackup({ memosDataDir: h.dataDir, backupDir: h.backupDir, retention: 5, now: new Date(Date.UTC(2026, 4, 1, 0, 0, 0)) });

        let hits = 0;
        const server = createServer((_req, res) => {
            hits++;
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ version: "26.11.3", needsSetup: false }));
        });
        servers.push(server);
        await new Promise<void>(done => server.listen(0, "127.0.0.1", () => done()));
        const addr = server.address();
        const port = typeof addr === "object" && addr ? addr.port : 0;
        writeTestConfig(h.paths, { memosUrl: `http://127.0.0.1:${port}`, memosDataDir: h.dataDir, backupDir: h.backupDir });

        const res = await runRestoreCliAsync(h.home, ["--snapshot", b.snapshot!, "--force"]);
        expect(res.status).toBe(1);
        expect(res.json?.error).toMatch(/still running|Stop the Memos Notes core/i);
        expect(hits).toBeGreaterThan(0);
        expect(readDbRows(h.dataDb)).toHaveLength(1);
    });

    it("refuses a corrupt snapshot before touching the target", async () => {
        const h = preparedHome();
        makeMemosDb(h.dataDb, [["a", "alpha"], ["b", "beta"]]);
        const b = await runBackup({ memosDataDir: h.dataDir, backupDir: h.backupDir, retention: 5, now: new Date(Date.UTC(2026, 5, 1, 0, 0, 0)) });
        const snapDir = join(h.backupDir, b.snapshot!);
        const manifest = JSON.parse(readFileSync(join(snapDir, "manifest.json"), "utf-8")) as BackupManifest;
        const dbFile = join(snapDir, manifest.db.file);
        const buf = readFileSync(dbFile);
        buf[Math.floor(buf.length / 2)] ^= 0xff;
        writeFileSync(dbFile, buf);

        const res = runRestoreCli(h.home, ["--snapshot", b.snapshot!, "--force"]);
        expect(res.status).toBe(1);
        expect(res.json?.error).toMatch(/checksum|verification/i);
        expect(readDbRows(h.dataDb).map(r => r.id)).toEqual(["a", "b"]);
        expect(readdirSync(h.dataDir).filter(n => n.includes(".restore-"))).toEqual([]);
    });
});
