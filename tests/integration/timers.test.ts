/**
 * Integration: background timers (startTimers: true) - automatic and periodic
 * backups, retention, folder changes, restart catch-up, sync retry backoff,
 * periodic reconcile and the BackupScheduler itself. Uses fake timers for the
 * schedule and real I/O (SQLite/files) for the backup engine.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackupScheduler, listSnapshots } from "../../src/core/backup.ts";
import type { BackupResult } from "../../src/shared/protocol.ts";
import { makeApp, makeTempHome, type AppHarness } from "../helpers/core-harness.ts";
import { FakeMemos } from "../helpers/fake-memos.ts";

// Captured before any test installs fake timers so the polling helper can yield
// to the real event loop (file streams and SQLite I/O are not faked).
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const realSetImmediate = globalThis.setImmediate.bind(globalThis);

function yieldReal(ms = 2): Promise<void> {
    return new Promise(resolve => realSetTimeout(resolve, ms));
}

async function poll(predicate: () => boolean | Promise<boolean>, label: string, maxRounds = 400): Promise<void> {
    for (let i = 0; i < maxRounds; i++) {
        if (await predicate()) return;
        await vi.advanceTimersByTimeAsync(0);
        await new Promise(resolve => realSetImmediate(resolve));
        await yieldReal(2);
    }
    throw new Error(`Timed out waiting for: ${label}`);
}

function makeMemosDb(dir: string, rows: Array<[string, string]> = [["m1", "hello"]]): string {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "memos_prod.db");
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE IF NOT EXISTS memo (id TEXT PRIMARY KEY, content TEXT NOT NULL)");
    for (const [id, content] of rows) {
        db.prepare("INSERT OR REPLACE INTO memo (id, content) VALUES (?, ?)").run(id, content);
    }
    db.close();
    return dir;
}

const tempDirs: string[] = [];
function tempDataDir(rows?: Array<[string, string]>): string {
    const root = mkdtempSync(join(tmpdir(), "mn-timers-"));
    tempDirs.push(root);
    return makeMemosDb(join(root, "data"), rows);
}

const harnesses: AppHarness[] = [];
function seededApp(opts: {
    fake: FakeMemos;
    dataDir?: string;
    backupDir?: string;
    config?: Record<string, unknown>;
    app?: Record<string, unknown>;
}): AppHarness {
    const h = makeApp({
        fake: opts.fake,
        seeded: true,
        config: {
            ...(opts.dataDir !== undefined ? { memosDataDir: opts.dataDir } : {}),
            ...(opts.backupDir !== undefined ? { backupDir: opts.backupDir } : {}),
            ...opts.config,
        },
        app: { startTimers: true, ...opts.app },
    });
    harnesses.push(h);
    return h;
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));
});

afterEach(async () => {
    vi.useRealTimers();
    while (harnesses.length) {
        const h = harnesses.pop()!;
        try {
            await h.app.dispose();
        } catch { /* ignore */ }
        h.cleanup();
    }
    while (tempDirs.length) {
        const dir = tempDirs.pop()!;
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
});

// -------------------------------------------------------------------- scheduler

function schedulerWith(initial: {
    backupDir?: string;
    retention?: number;
    backupIntervalMinutes?: number;
    lastRunAt?: string | null;
    startupDelayMs?: number;
}) {
    let cfg = {
        backupDir: initial.backupDir ?? "C:/backups",
        retention: initial.retention ?? 5,
        backupIntervalMinutes: initial.backupIntervalMinutes ?? 10,
        memosDataDir: "C:/data",
    };
    let lastRunAt: string | null = initial.lastRunAt ?? null;
    const runs: Array<{ at: number; backupDir: string }> = [];
    let result: () => Promise<BackupResult> = async () => {
        lastRunAt = new Date().toISOString();
        return { ok: true, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString() };
    };
    const scheduler = new BackupScheduler({
        getConfig: () => cfg,
        getLastRunAt: () => lastRunAt,
        run: async o => {
            runs.push({ at: Date.now(), backupDir: o.backupDir });
            return result();
        },
        startupDelayMs: initial.startupDelayMs ?? 5000,
    });
    return {
        scheduler,
        runs,
        setCfg(patch: Partial<typeof cfg>) { cfg = { ...cfg, ...patch }; },
        setLastRunAt(v: string | null) { lastRunAt = v; },
        setResult(fn: () => Promise<BackupResult>) { result = fn; },
    };
}

describe("integration: BackupScheduler", () => {
    it("does nothing while no backup folder is configured", async () => {
        const s = schedulerWith({ backupDir: "" });
        s.scheduler.start();
        await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
        expect(s.runs).toHaveLength(0);
        s.scheduler.stop();
    });

    it("runs the first backup after the startup delay when there is no previous run", async () => {
        const s = schedulerWith({ startupDelayMs: 5000 });
        s.scheduler.start();
        await vi.advanceTimersByTimeAsync(4999);
        expect(s.runs).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(s.runs).toHaveLength(1);
        expect(s.runs[0].backupDir).toBe("C:/backups");
        s.scheduler.stop();
    });

    it("runs every interval after the first backup", async () => {
        const s = schedulerWith({ startupDelayMs: 5000, backupIntervalMinutes: 10 });
        s.scheduler.start();
        await vi.advanceTimersByTimeAsync(5000);
        expect(s.runs).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
        expect(s.runs).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(s.runs).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(s.runs).toHaveLength(3);
        expect(s.runs[2].at - s.runs[0].at).toBe(20 * 60_000);
        s.scheduler.stop();
    });

    it("catches up quickly after a restart when the last backup is overdue", async () => {
        const now = Date.parse("2026-06-01T12:00:00.000Z");
        const s = schedulerWith({
            backupIntervalMinutes: 10,
            startupDelayMs: 30_000,
            lastRunAt: new Date(now - 45 * 60_000).toISOString(),
        });
        s.scheduler.start();
        await vi.advanceTimersByTimeAsync(999);
        expect(s.runs).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(s.runs).toHaveLength(1);
        s.scheduler.stop();
    });

    it("waits only the remaining interval when the last backup was recent", async () => {
        const now = Date.parse("2026-06-01T12:00:00.000Z");
        const s = schedulerWith({
            backupIntervalMinutes: 10,
            startupDelayMs: 30_000,
            lastRunAt: new Date(now - 4 * 60_000).toISOString(),
        });
        s.scheduler.start();
        await vi.advanceTimersByTimeAsync(6 * 60_000 - 1);
        expect(s.runs).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(s.runs).toHaveLength(1);
        s.scheduler.stop();
    });

    it("reschedules when settings change and disables itself when the folder is cleared", async () => {
        const s = schedulerWith({ startupDelayMs: 5000, backupIntervalMinutes: 10 });
        s.scheduler.start();
        s.setCfg({ backupIntervalMinutes: 2 });
        s.scheduler.reschedule();
        await vi.advanceTimersByTimeAsync(4999);
        expect(s.runs).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(s.runs).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(2 * 60_000);
        expect(s.runs).toHaveLength(2);

        s.setCfg({ backupDir: "" });
        s.scheduler.reschedule();
        const before = s.runs.length;
        await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
        expect(s.runs).toHaveLength(before);
        s.scheduler.stop();
    });

    it("runNow is single-flight, returns null without a folder, and re-anchors the schedule", async () => {
        const s = schedulerWith({ startupDelayMs: 5000, backupIntervalMinutes: 10 });
        const noFolder = schedulerWith({ backupDir: "" });
        expect(await noFolder.scheduler.runNow()).toBeNull();
        noFolder.scheduler.stop();

        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        s.setResult(async () => {
            await gate;
            s.setLastRunAt(new Date().toISOString());
            return { ok: true, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString() };
        });
        s.scheduler.start();
        await vi.advanceTimersByTimeAsync(1000);
        const p1 = s.scheduler.runNow();
        const p2 = s.scheduler.runNow();
        expect(p1).toBe(p2);
        expect(s.runs).toHaveLength(1);
        release();
        await p1;
        expect(s.runs).toHaveLength(1);
        // The startup timer (t=5000) was replaced by an interval from the manual run.
        await vi.advanceTimersByTimeAsync(4000);
        expect(s.runs).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(10 * 60_000 - 4000);
        expect(s.runs).toHaveLength(2);
        s.scheduler.stop();
    });

    it("keeps rescheduling after a failed backup and stops cleanly on stop()", async () => {
        const s = schedulerWith({ startupDelayMs: 1000, backupIntervalMinutes: 1 });
        s.setResult(async () => {
            s.setLastRunAt(new Date().toISOString());
            return {
                ok: false,
                error: "disk full",
                startedAt: new Date().toISOString(),
                finishedAt: new Date().toISOString(),
            };
        });
        s.scheduler.start();
        await vi.advanceTimersByTimeAsync(1000);
        expect(s.runs).toHaveLength(1);
        expect(s.runs[0]).toBeDefined();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(s.runs).toHaveLength(2);
        s.scheduler.stop();
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(s.runs).toHaveLength(2);
    });

    it("survives a throwing run implementation and retries after the startup delay", async () => {
        const s = schedulerWith({ startupDelayMs: 1000, backupIntervalMinutes: 1 });
        let fail = true;
        s.setResult(async () => {
            if (fail) throw new Error("boom");
            s.setLastRunAt(new Date().toISOString());
            return { ok: true, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString() };
        });
        s.scheduler.start();
        await vi.advanceTimersByTimeAsync(1000);
        expect(s.runs).toHaveLength(1);
        // No run timestamp was recorded, so the scheduler retries after the delay.
        await vi.advanceTimersByTimeAsync(1000);
        expect(s.runs).toHaveLength(2);
        fail = false;
        await vi.advanceTimersByTimeAsync(1000);
        expect(s.runs).toHaveLength(3);
        // Now that a run succeeded, the next run waits the full interval.
        await vi.advanceTimersByTimeAsync(60_000 - 1);
        expect(s.runs).toHaveLength(3);
        await vi.advanceTimersByTimeAsync(1);
        expect(s.runs).toHaveLength(4);
        s.scheduler.stop();
    });
});

// --------------------------------------------------------------------- CoreApp timers

describe("integration: CoreApp background timers", () => {
    it("takes one initial backup when the first sync succeeds, then periodic backups, pruning by retention", async () => {
        const fake = new FakeMemos();
        const dataDir = tempDataDir([["m1", "hello"], ["m2", "world"]]);
        const backupDir = join(dataDir, "..", "backups");
        const h = seededApp({
            fake,
            dataDir,
            backupDir,
            config: { backupIntervalMinutes: 10, retention: 2 },
            app: { schedulerStartupDelayMs: 5000 },
        });

        h.app.start();
        await poll(() => listSnapshots(backupDir).length === 1, "initial backup");
        const first = listSnapshots(backupDir)[0].name;

        // The startup-delay timer must not fire a duplicate backup at t=5s.
        await vi.advanceTimersByTimeAsync(5000);
        await poll(async () => (await h.app.rpc("status", {})) !== null, "settle");
        await yieldReal(20);
        expect(listSnapshots(backupDir)).toHaveLength(1);

        // Advance to the next interval (10 minutes after the initial backup).
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        await poll(() => listSnapshots(backupDir).length === 2, "second backup");

        // Third backup prunes the oldest (retention 2).
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        await poll(() => listSnapshots(backupDir).length === 2 && !listSnapshots(backupDir).some(s => s.name === first), "third backup + prune");

        const snaps = listSnapshots(backupDir);
        expect(snaps).toHaveLength(2);
        expect(existsSync(join(snaps[0].dir, "manifest.json"))).toBe(true);

        const status = (await h.app.rpc("status", {})) as { backup: { snapshots: number; lastOk?: boolean; lastSnapshot?: string; lastRunAt?: string } };
        expect(status.backup.snapshots).toBe(2);
        expect(status.backup.lastOk).toBe(true);
        expect(status.backup.lastSnapshot).toBe(snaps[0].name);
        expect(typeof status.backup.lastRunAt).toBe("string");
    });

    it("a backup folder chosen in settings triggers an immediate backup and later ones follow the folder", async () => {
        const fake = new FakeMemos();
        const dataDir = tempDataDir();
        const backupDir1 = join(tempDirs[tempDirs.length - 1], "b1");
        const backupDir2 = join(tempDirs[tempDirs.length - 1], "b2");
        const h = seededApp({ fake, dataDir, config: { backupIntervalMinutes: 5, retention: 5 } });

        h.app.start();
        await poll(async () => (h.app.state.getJsonKv<{ ok?: boolean } | null>("sync.last", null)?.ok ?? false) === true, "initial sync");
        // No backup folder yet: nothing is written.
        expect(listSnapshots(backupDir1)).toHaveLength(0);

        await h.app.rpc("saveSettings", { backupDir: backupDir1 });
        await poll(() => listSnapshots(backupDir1).length === 1, "backup after choosing folder");

        await h.app.rpc("saveSettings", { backupDir: backupDir2 });
        await poll(() => listSnapshots(backupDir2).length === 1, "backup after switching folder");
        expect(listSnapshots(backupDir1)).toHaveLength(1);

        // Periodic backups continue in the new folder.
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        await poll(() => listSnapshots(backupDir2).length === 2, "periodic backup in new folder");
        expect(listSnapshots(backupDir1)).toHaveLength(1);
    });

    it("catches up an overdue backup shortly after restart instead of waiting a full interval", async () => {
        const fake = new FakeMemos();
        const dataDir = tempDataDir();
        const backupDir = join(dataDir, "..", "backups");
        const h = seededApp({
            fake,
            dataDir,
            backupDir,
            config: { backupIntervalMinutes: 10, retention: 3 },
            app: { schedulerStartupDelayMs: 2000 },
        });
        const now = Date.parse("2026-06-01T12:00:00.000Z");
        h.app.state.setJsonKv("backup.last", {
            runAt: new Date(now - 35 * 60_000).toISOString(),
            ok: true,
            snapshot: "backup-old",
        });

        h.app.start();
        await vi.advanceTimersByTimeAsync(999);
        expect(listSnapshots(backupDir)).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        await poll(() => listSnapshots(backupDir).length === 1, "catch-up backup");
    });

    it("background backup failures are recorded in status without stopping the schedule", async () => {
        const fake = new FakeMemos();
        const dataDir = tempDataDir();
        const backupDir = join(dataDir, "..", "backups");
        const h = seededApp({
            fake,
            dataDir,
            backupDir,
            config: { backupIntervalMinutes: 5, retention: 2 },
            app: { schedulerStartupDelayMs: 1000 },
        });
        const fakeData = join(dataDir, "..", "missing-data");

        h.app.start();
        await poll(() => listSnapshots(backupDir).length === 1, "initial backup");
        // Point at a missing data dir: future runs fail cleanly.
        await h.app.rpc("saveSettings", { memosDataDir: fakeData });
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        await poll(() => (h.app.state.getJsonKv<{ ok?: boolean } | null>("backup.last", null)?.ok ?? true) === false, "failed backup recorded");
        const status = (await h.app.rpc("status", {})) as { backup: { lastOk?: boolean; lastError?: string } };
        expect(status.backup.lastOk).toBe(false);
        expect(status.backup.lastError).toMatch(/data folder not found|database not found/i);

        // Restore the real data dir; the next scheduled run succeeds again.
        await h.app.rpc("saveSettings", { memosDataDir: dataDir });
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        await poll(() => (h.app.state.getJsonKv<{ ok?: boolean } | null>("backup.last", null)?.ok ?? false) === true, "recovered backup");
    });
});

describe("integration: background sync timers", () => {
    it("reconciles periodically without any user action", async () => {
        const fake = new FakeMemos();
        const h = seededApp({ fake });
        h.app.start();
        await poll(() => (h.app.state.getJsonKv<{ ok?: boolean; at?: string } | null>("sync.last", null)?.ok ?? false) === true, "initial sync");
        const before = h.app.state.getJsonKv<{ at: string }>("sync.last", { at: "" });

        await vi.advanceTimersByTimeAsync(119_999);
        expect(h.app.state.getJsonKv<{ at: string }>("sync.last", { at: "" }).at).toBe(before.at);
        await vi.advanceTimersByTimeAsync(1);
        await poll(() => h.app.state.getJsonKv<{ at: string }>("sync.last", { at: "" }).at !== before.at, "periodic sync");
        expect(fake.requests.length).toBeGreaterThan(0);
    });

    it("retries a failed sync with exponential backoff and recovers when Memos returns", async () => {
        const fake = new FakeMemos();
        fake.setOffline(true);
        const h = seededApp({ fake });
        h.app.start();
        await poll(() => (h.app.state.getJsonKv<{ ok?: boolean } | null>("sync.last", null)?.ok ?? true) === false, "first failed sync");
        const failedAt = h.app.state.getJsonKv<{ at: string }>("sync.last", { at: "" }).at;
        const requestsAfterFirst = fake.requests.length;

        // Retry 1 at 1500ms.
        await vi.advanceTimersByTimeAsync(1499);
        expect(fake.requests.length).toBe(requestsAfterFirst);
        await vi.advanceTimersByTimeAsync(1);
        await poll(() => fake.requests.length > requestsAfterFirst, "first retry");
        const afterRetry1 = fake.requests.length;

        // Retry 2 at 3000ms (not sooner).
        await poll(() => h.app.state.getJsonKv<{ at: string }>("sync.last", { at: "" }).at !== failedAt, "retry report");
        await vi.advanceTimersByTimeAsync(2999);
        expect(fake.requests.length).toBe(afterRetry1);
        await vi.advanceTimersByTimeAsync(1);
        await poll(() => fake.requests.length > afterRetry1, "second retry");
        const afterRetry2 = fake.requests.length;

        // Retry 3 at 6000ms.
        await vi.advanceTimersByTimeAsync(5999);
        expect(fake.requests.length).toBe(afterRetry2);
        await vi.advanceTimersByTimeAsync(1);
        await poll(() => fake.requests.length > afterRetry2, "third retry");

        // Memos comes back: a retry (within the capped 15s backoff) succeeds and stops retrying.
        fake.setOffline(false);
        await vi.advanceTimersByTimeAsync(15_000);
        await poll(() => (h.app.state.getJsonKv<{ ok?: boolean } | null>("sync.last", null)?.ok ?? false) === true, "recovered sync");
        const settledRequests = fake.requests.length;
        await vi.advanceTimersByTimeAsync(20_000);
        expect(fake.requests.length).toBe(settledRequests);
    });

    it("flushes queued notes automatically once Memos is reachable again", async () => {
        const fake = new FakeMemos();
        fake.setOffline(true);
        const h = seededApp({ fake });
        h.app.start();
        await poll(() => (h.app.state.getJsonKv<{ ok?: boolean } | null>("sync.last", null)?.ok ?? true) === false, "offline sync");

        const created = (await h.app.rpc("createNote", { content: "queued while offline #tag" })) as { note: { id: string } };
        expect(fake.getMemoDirect(created.note.id)).toBeUndefined();

        fake.setOffline(false);
        await vi.advanceTimersByTimeAsync(15_000);
        await poll(() => fake.getMemoDirect(created.note.id) !== undefined, "queued note pushed by retry timer");
        expect(fake.getMemoDirect(created.note.id)?.content).toBe("queued while offline #tag");
        const rows = fake.requests.filter(r => r.path.includes("/api/memos"));
        expect(rows.length).toBeGreaterThan(0);
    });
});

