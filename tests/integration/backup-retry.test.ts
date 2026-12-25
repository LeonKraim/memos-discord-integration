/**
 * Integration: transient filesystem failure retries around backup snapshots.
 * The node:fs renaming/removal/copy calls are wrapped so EPERM/EACCES/BUSY
 * failures can be injected deterministically, then passed through to the real
 * filesystem. Real timers are used by the retry helpers.
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runBackup, verifySnapshot } from "../../src/core/backup.ts";
import { makeTempHome, type TempHome } from "../helpers/core-harness.ts";

interface Fault {
    match: string;
    code: string;
    times: number;
}

const hooks = vi.hoisted(() => ({
    rename: [] as Fault[],
    rm: [] as Fault[],
    cp: [] as Fault[],
}));

function takeFault(list: Fault[], value: string): Fault | null {
    const idx = list.findIndex(f => value.includes(f.match) && f.times > 0);
    if (idx === -1) return null;
    const fault = list[idx];
    fault.times--;
    if (fault.times <= 0) list.splice(idx, 1);
    return fault;
}

vi.mock("node:fs", async importOriginal => {
    const actual = await importOriginal<typeof import("node:fs")>();
    return {
        ...actual,
        renameSync: (from: Parameters<typeof actual.renameSync>[0], to: Parameters<typeof actual.renameSync>[1]) => {
            for (const value of [String(from), String(to)]) {
                const fault = takeFault(hooks.rename, value);
                if (fault) {
                    const err = new Error(`${fault.code}: injected rename failure`) as NodeJS.ErrnoException;
                    err.code = fault.code;
                    throw err;
                }
            }
            return actual.renameSync(from, to);
        },
        rmSync: (path: Parameters<typeof actual.rmSync>[0], opts?: Parameters<typeof actual.rmSync>[1]) => {
            const fault = takeFault(hooks.rm, String(path));
            if (fault) {
                const err = new Error(`${fault.code}: injected remove failure`) as NodeJS.ErrnoException;
                err.code = fault.code;
                throw err;
            }
            return actual.rmSync(path, opts);
        },
        cpSync: (src: Parameters<typeof actual.cpSync>[0], dest: Parameters<typeof actual.cpSync>[1], opts?: Parameters<typeof actual.cpSync>[2]) => {
            for (const value of [String(src), String(dest)]) {
                const fault = takeFault(hooks.cp, value);
                if (fault) {
                    const err = new Error(`${fault.code}: injected copy failure`) as NodeJS.ErrnoException;
                    err.code = fault.code;
                    throw err;
                }
            }
            return actual.cpSync(src, dest, opts);
        },
    };
});

const cleanupHomes: TempHome[] = [];

beforeEach(() => {
    hooks.rename.length = 0;
    hooks.rm.length = 0;
    hooks.cp.length = 0;
});

afterEach(() => {
    vi.restoreAllMocks();
    while (cleanupHomes.length) cleanupHomes.pop()!.cleanup();
});

function setup(withAssets = false) {
    const t = makeTempHome("mn-backup-retry-");
    cleanupHomes.push(t);
    const dataDir = join(t.home, "data");
    const backupDir = join(t.home, "backups");
    mkdirSync(dataDir, { recursive: true });
    const db = new DatabaseSync(join(dataDir, "memos_prod.db"));
    db.exec("CREATE TABLE memo (id TEXT PRIMARY KEY, content TEXT NOT NULL)");
    db.prepare("INSERT INTO memo (id, content) VALUES (?, ?)").run("a", "alpha");
    db.close();
    if (withAssets) {
        mkdirSync(join(dataDir, "assets", "attachments"), { recursive: true });
        writeFileSync(join(dataDir, "assets", "attachments", "pic.txt"), "hello asset", "utf-8");
    }
    return { t, dataDir, backupDir };
}

function opts(dataDir: string, backupDir: string, retention = 3) {
    return { memosDataDir: dataDir, backupDir, retention, memosVersion: "26.11.3" };
}

describe("integration: backup filesystem retries", () => {
    it("retries transient EPERM and EACCES rename failures until the snapshot commits", async () => {
        const { dataDir, backupDir } = setup();
        hooks.rename.push({ match: ".tmp-", code: "EPERM", times: 1 });
        hooks.rename.push({ match: ".tmp-", code: "EACCES", times: 1 });
        const res = await runBackup(opts(dataDir, backupDir));
        expect(res.ok).toBe(true);
        expect(res.snapshot).toMatch(/^backup-\d{8}-\d{6}$/);
        expect(hooks.rename).toHaveLength(0);
        const entries = readdirSync(backupDir);
        expect(entries).toEqual([res.snapshot]);
        const verified = await verifySnapshot(join(backupDir, res.snapshot!));
        expect(verified.ok).toBe(true);
    });

    it("fails without leaving a temp directory when a non-transient rename error occurs", async () => {
        const { dataDir, backupDir } = setup();
        hooks.rename.push({ match: ".tmp-", code: "ENOENT", times: 1 });
        const res = await runBackup(opts(dataDir, backupDir));
        expect(res.ok).toBe(false);
        expect(res.error).toContain("ENOENT");
        expect(readdirSync(backupDir)).toEqual([]);
    });

    it("retries transient EPERM/EACCES failures while pruning old snapshots", async () => {
        const { dataDir, backupDir } = setup();
        const oldName = "backup-20260101-000000";
        mkdirSync(join(backupDir, oldName), { recursive: true });
        writeFileSync(join(backupDir, oldName, "keep.txt"), "old", "utf-8");
        hooks.rm.push({ match: oldName, code: "EPERM", times: 1 });
        hooks.rm.push({ match: oldName, code: "EACCES", times: 1 });
        const res = await runBackup(opts(dataDir, backupDir, 1));
        expect(res.ok).toBe(true);
        expect(existsSync(join(backupDir, oldName))).toBe(false);
        expect(res.pruned).toEqual([oldName]);
        expect(hooks.rm).toHaveLength(0);
    });

    it("retries transient asset copy failures and includes the assets", async () => {
        const { dataDir, backupDir } = setup(true);
        hooks.cp.push({ match: ".tmp-", code: "EPERM", times: 1 });
        hooks.cp.push({ match: ".tmp-", code: "EBUSY", times: 1 });
        const res = await runBackup(opts(dataDir, backupDir));
        expect(res.ok).toBe(true);
        expect(res.attachmentCount).toBe(1);
        expect(res.attachmentBytes).toBe("hello asset".length);
        expect(hooks.cp).toHaveLength(0);
        const verified = await verifySnapshot(join(backupDir, res.snapshot!));
        expect(verified.ok).toBe(true);
        expect(verified.manifest?.attachments).toEqual({ count: 1, bytes: "hello asset".length });
    });

    it("fails the backup instead of silently omitting assets when the copy keeps failing", async () => {
        const { dataDir, backupDir } = setup(true);
        hooks.cp.push({ match: ".tmp-", code: "EACCES", times: 10 });
        const res = await runBackup(opts(dataDir, backupDir));
        expect(res.ok).toBe(false);
        expect(res.error).toContain("Could not copy Memos assets");
        expect(readdirSync(backupDir)).toEqual([]);
    });

    it("fails immediately on a non-transient asset copy error", async () => {
        const { dataDir, backupDir } = setup(true);
        hooks.cp.push({ match: ".tmp-", code: "ENOSPC", times: 1 });
        const res = await runBackup(opts(dataDir, backupDir));
        expect(res.ok).toBe(false);
        expect(res.error).toContain("Could not copy Memos assets");
        expect(readdirSync(backupDir)).toEqual([]);
    });
});
