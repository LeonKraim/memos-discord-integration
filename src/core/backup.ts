/**
 * Backup engine: consistent snapshots of the Memos SQLite database plus assets.
 *
 * The snapshot is produced with `VACUUM INTO` (safe while Memos is running and
 * WAL is active), falling back to a raw db+wal copy that gets checkpointed.
 * Every snapshot is verified (sha256, PRAGMA integrity_check, memo count) and
 * written via temp-dir + atomic rename. Old snapshots are pruned by retention.
 */
import { createHash } from "node:crypto";
import {
    copyFileSync,
    cpSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    renameSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { APP_NAME, type BackupResult } from "../shared/protocol.ts";
import { log } from "./logger.ts";

export const MEMOS_DB_FILE = "memos_prod.db";
export const MANIFEST_FILE = "manifest.json";
export const SNAPSHOT_RE = /^backup-\d{8}-\d{6}(?:-\d+)?$/;

export interface BackupManifest {
    manifestVersion: 1;
    app: string;
    createdAt: string;
    memosVersion?: string;
    sourceDataDir: string;
    method: "vacuum-into" | "copy";
    db: { file: string; bytes: number; sha256: string; memoCount: number };
    attachments: { count: number; bytes: number };
}

export interface BackupOptions {
    memosDataDir: string;
    backupDir: string;
    retention: number;
    memosVersion?: string;
    now?: Date;
}

export interface SnapshotInfo {
    name: string;
    dir: string;
}

export interface VerifyResult {
    ok: boolean;
    error?: string;
    manifest?: BackupManifest;
    memoCount?: number;
}

// Real timers captured at module load: retries around filesystem operations
// must still wait when a caller fakes global timers (unit/integration tests).
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
function sleep(ms: number): Promise<void> {
    return new Promise(resolve => realSetTimeout(resolve, ms));
}

const TRANSIENT_FS_CODES = new Set(["EPERM", "EACCES", "EBUSY", "ENOTEMPTY"]);

function fsErrorCode(e: unknown): string | undefined {
    return (e as { code?: string } | null)?.code;
}

/**
 * Move a completed snapshot directory into its final name.
 *
 * On Windows a directory rename can transiently fail with EPERM/EACCES/EBUSY
 * while antivirus/indexing holds a freshly written file open, so retry with
 * backoff before giving up. Other errors (missing dir, cross-device) are real
 * and fail immediately.
 */
async function renameSnapshotWithRetry(from: string, to: string): Promise<void> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 10; attempt++) {
        try {
            renameSync(from, to);
            return;
        } catch (e) {
            lastErr = e;
            const code = fsErrorCode(e);
            if (!code || !TRANSIENT_FS_CODES.has(code)) break;
            await sleep(Math.min(400, 25 * 2 ** attempt));
        }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function rmSnapshotWithRetry(dir: string): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            rmSync(dir, { recursive: true, force: true });
            return;
        } catch (e) {
            const code = fsErrorCode(e);
            if (!code || !TRANSIENT_FS_CODES.has(code) || attempt === 4) throw e;
            await sleep(50 * (attempt + 1));
        }
    }
}

/** Copy the assets folder, retrying transient Windows sharing/lock errors. */
async function copyDirWithRetry(from: string, to: string): Promise<void> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 6; attempt++) {
        try {
            cpSync(from, to, { recursive: true });
            return;
        } catch (e) {
            lastErr = e;
            const code = fsErrorCode(e);
            if (!code || !TRANSIENT_FS_CODES.has(code) || attempt === 5) break;
            try { rmSync(to, { recursive: true, force: true }); } catch { /* ignore */ }
            await sleep(50 * 2 ** attempt);
        }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function formatStamp(d: Date): string {
    const p = (n: number) => String(n).padStart(2, "0");
    return (
        `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
        `-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`
    );
}

export function listSnapshots(backupDir: string): SnapshotInfo[] {
    if (!backupDir || !existsSync(backupDir)) return [];
    let entries: string[];
    try {
        entries = readdirSync(backupDir);
    } catch {
        return [];
    }
    return entries
        .filter(name => SNAPSHOT_RE.test(name))
        .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
        .map(name => ({ name, dir: join(backupDir, name) }));
}

function hashFile(file: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const hash = createHash("sha256");
        // Streamed so large databases don't need to fit in memory.
        import("node:fs").then(({ createReadStream }) => {
            const stream = createReadStream(file);
            stream.on("data", chunk => hash.update(chunk));
            stream.on("error", reject);
            stream.on("end", () => resolve(hash.digest("hex")));
        }, reject);
    });
}

function sqlQuote(path: string): string {
    return `'${path.replace(/'/g, "''")}'`;
}

function countAndCheckDb(dbFile: string): { memoCount: number } {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
        const integrity = db.prepare("PRAGMA integrity_check").get() as Record<string, unknown> | undefined;
        const value = integrity ? Object.values(integrity)[0] : undefined;
        if (String(value).toLowerCase() !== "ok") {
            throw new Error(`Snapshot integrity check failed: ${String(value)}`);
        }
        const row = db.prepare("SELECT COUNT(*) AS c FROM memo").get() as Record<string, unknown> | undefined;
        return { memoCount: Number(row?.c ?? 0) };
    } finally {
        try { db.close(); } catch { /* ignore */ }
    }
}

/** Open a database read-only and check integrity + memo count. */
export function verifyDbFile(file: string): { ok: boolean; memoCount?: number; error?: string } {
    try {
        if (!existsSync(file)) return { ok: false, error: "Database file is missing" };
        const { memoCount } = countAndCheckDb(file);
        return { ok: true, memoCount };
    } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
}

async function vacuumInto(sourceDb: string, targetDb: string): Promise<void> {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
        if (existsSync(targetDb)) rmSync(targetDb, { force: true });
        let db: DatabaseSync | null = null;
        try {
            db = new DatabaseSync(sourceDb, { readOnly: true });
            db.exec(`VACUUM INTO ${sqlQuote(targetDb)}`);
            return;
        } catch (e) {
            lastErr = e;
        } finally {
            try { db?.close(); } catch { /* ignore */ }
        }
        await sleep(150 * (attempt + 1));
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function copyFallback(sourceDb: string, targetDb: string): Promise<void> {
    copyFileSync(sourceDb, targetDb);
    for (const suffix of ["-wal", "-shm"]) {
        if (existsSync(sourceDb + suffix)) copyFileSync(sourceDb + suffix, targetDb + suffix);
    }
    // Fold the copied WAL into the copied database, then drop sidecar files.
    const db = new DatabaseSync(targetDb);
    try {
        try {
            db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        } catch { /* if checkpoint fails, integrity check below decides */ }
    } finally {
        try { db.close(); } catch { /* ignore */ }
    }
    for (const suffix of ["-wal", "-shm"]) {
        if (existsSync(targetDb + suffix)) rmSync(targetDb + suffix, { force: true });
    }
}

function measureDir(dir: string): { count: number; bytes: number } {
    let count = 0;
    let bytes = 0;
    if (!existsSync(dir)) return { count, bytes };
    const entries = readdirSync(dir, { recursive: true, withFileTypes: true });
    for (const e of entries) {
        if (e.isFile()) {
            count++;
            try { bytes += statSync(join(e.parentPath, e.name)).size; } catch { /* ignore */ }
        }
    }
    return { count, bytes };
}

function uniqueSnapshotName(backupDir: string, base: string): string {
    let name = base;
    let n = 1;
    while (existsSync(join(backupDir, name))) {
        n++;
        name = `${base}-${n}`;
    }
    return name;
}

export async function runBackup(opts: BackupOptions): Promise<BackupResult> {
    const startedAt = new Date();
    const now = opts.now ?? startedAt;
    const result: BackupResult = { ok: false, startedAt: startedAt.toISOString(), finishedAt: startedAt.toISOString() };
    let tmpDir = "";
    try {
        if (!opts.backupDir || !opts.backupDir.trim()) throw new Error("No backup folder is configured");
        if (!opts.memosDataDir || !existsSync(opts.memosDataDir)) {
            throw new Error(`Memos data folder not found: ${opts.memosDataDir}`);
        }
        const sourceDb = join(opts.memosDataDir, MEMOS_DB_FILE);
        if (!existsSync(sourceDb)) {
            throw new Error(`Memos database not found at ${sourceDb} (has Memos been started yet?)`);
        }
        mkdirSync(opts.backupDir, { recursive: true });

        const stamp = formatStamp(now);
        tmpDir = join(opts.backupDir, `.tmp-${stamp}-${process.pid}-${Math.floor(Math.random() * 1e6)}`);
        mkdirSync(tmpDir, { recursive: true });
        const snapDb = join(tmpDir, MEMOS_DB_FILE);

        let method: BackupManifest["method"] = "vacuum-into";
        try {
            await vacuumInto(sourceDb, snapDb);
        } catch (e) {
            log("warn", `VACUUM INTO failed, using copy fallback: ${e instanceof Error ? e.message : String(e)}`);
            method = "copy";
            await copyFallback(sourceDb, snapDb);
        }

        const { memoCount: vacuumCount } = countAndCheckDb(snapDb);

        const assetsSrc = join(opts.memosDataDir, "assets");
        let attachmentStats = { count: 0, bytes: 0 };
        if (existsSync(assetsSrc)) {
            try {
                await copyDirWithRetry(assetsSrc, join(tmpDir, "assets"));
                attachmentStats = measureDir(join(tmpDir, "assets"));
            } catch (e) {
                throw new Error(`Could not copy Memos assets: ${e instanceof Error ? e.message : String(e)}`);
            }
        }

        const sha256 = await hashFile(snapDb);
        const dbBytes = statSync(snapDb).size;
        const manifest: BackupManifest = {
            manifestVersion: 1,
            app: APP_NAME,
            createdAt: now.toISOString(),
            memosVersion: opts.memosVersion,
            sourceDataDir: opts.memosDataDir,
            method,
            db: { file: MEMOS_DB_FILE, bytes: dbBytes, sha256, memoCount: vacuumCount },
            attachments: attachmentStats,
        };
        writeFileSync(join(tmpDir, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + "\n", "utf-8");

        const finalName = uniqueSnapshotName(opts.backupDir, `backup-${stamp}`);
        await renameSnapshotWithRetry(tmpDir, join(opts.backupDir, finalName));
        tmpDir = "";

        // Retention pruning (never touches the snapshot just written).
        const pruned: string[] = [];
        const keep = Math.max(1, Math.floor(opts.retention));
        const snaps = listSnapshots(opts.backupDir);
        for (const s of snaps.slice(keep)) {
            if (s.name === finalName) continue;
            try {
                await rmSnapshotWithRetry(s.dir);
                pruned.push(s.name);
            } catch (e) {
                log("warn", `Could not prune old snapshot ${s.name}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }

        Object.assign(result, {
            ok: true,
            snapshot: finalName,
            dbSha256: sha256,
            bytes: dbBytes,
            memoCount: vacuumCount,
            attachmentCount: attachmentStats.count,
            attachmentBytes: attachmentStats.bytes,
            pruned,
            finishedAt: new Date().toISOString(),
        });
        log("info", `Backup complete: ${finalName} (${vacuumCount} memos, ${dbBytes} bytes)${pruned.length ? `, pruned ${pruned.length}` : ""}`);
        return result;
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        result.error = message;
        result.finishedAt = new Date().toISOString();
        log("error", `Backup failed: ${message}`);
        if (tmpDir) {
            try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
        }
        return result;
    }
}

/** Verify a snapshot directory's manifest, hash, SQLite integrity and memo count. */
export async function verifySnapshot(snapshotDir: string): Promise<VerifyResult> {
    try {
        const manifestPath = join(snapshotDir, MANIFEST_FILE);
        if (!existsSync(manifestPath)) return { ok: false, error: "manifest.json is missing" };
        let manifest: BackupManifest;
        try {
            manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as BackupManifest;
        } catch {
            return { ok: false, error: "manifest.json is not valid JSON" };
        }
        if (!manifest || manifest.manifestVersion !== 1 || !manifest.db || typeof manifest.db.file !== "string") {
            return { ok: false, error: "manifest.json has an unsupported format" };
        }
        if (manifest.db.file.includes("/") || manifest.db.file.includes("\\") || manifest.db.file.includes("..")) {
            return { ok: false, error: "manifest.json names an unsafe database path" };
        }
        const dbPath = join(snapshotDir, manifest.db.file);
        if (!existsSync(dbPath)) return { ok: false, error: `Snapshot database ${manifest.db.file} is missing` };
        const bytes = statSync(dbPath).size;
        if (manifest.db.bytes !== undefined && bytes !== manifest.db.bytes) {
            return { ok: false, error: `Snapshot database size mismatch (${bytes} vs ${manifest.db.bytes})`, manifest };
        }
        const sha = await hashFile(dbPath);
        if (manifest.db.sha256 && sha !== manifest.db.sha256) {
            return { ok: false, error: "Snapshot database checksum mismatch", manifest };
        }
        const { memoCount } = countAndCheckDb(dbPath);
        if (typeof manifest.db.memoCount === "number" && manifest.db.memoCount !== memoCount) {
            return { ok: false, error: `Snapshot memo count mismatch (${memoCount} vs ${manifest.db.memoCount})`, manifest };
        }
        return { ok: true, manifest, memoCount };
    } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
}

export interface SchedulerOptions {
    getConfig: () => { backupDir: string; retention: number; backupIntervalMinutes: number; memosDataDir: string };
    getLastRunAt: () => string | null;
    run: (opts: BackupOptions) => Promise<BackupResult>;
    startupDelayMs?: number;
    now?: () => Date;
}

/** Runs backups every `backupIntervalMinutes`; reschedules on config changes. */
export class BackupScheduler {
    private readonly opts: SchedulerOptions;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private running: Promise<BackupResult | null> | null = null;
    private stopped = false;

    constructor(opts: SchedulerOptions) {
        this.opts = opts;
    }

    start(): void {
        this.stopped = false;
        this.scheduleNext();
    }

    stop(): void {
        this.stopped = true;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
    }

    /** Re-evaluate the schedule after settings changed. */
    reschedule(): void {
        if (this.stopped) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.scheduleNext();
    }

    private nextDelay(): number | null {
        const cfg = this.opts.getConfig();
        if (!cfg.backupDir || !cfg.backupDir.trim()) return null;
        const intervalMs = Math.max(1, cfg.backupIntervalMinutes) * 60_000;
        const last = this.opts.getLastRunAt();
        if (!last) return this.opts.startupDelayMs ?? 2000;
        const lastMs = Date.parse(last);
        if (Number.isNaN(lastMs)) return this.opts.startupDelayMs ?? 2000;
        const elapsed = (this.opts.now ? this.opts.now() : new Date()).getTime() - lastMs;
        return Math.max(1000, Math.min(intervalMs, intervalMs - elapsed));
    }

    private scheduleNext(): void {
        if (this.stopped) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        const delay = this.nextDelay();
        if (delay === null) return;
        this.timer = setTimeout(() => {
            this.timer = null;
            void this.runNow().finally(() => this.scheduleNext());
        }, delay);
        // Don't keep a test process alive just for the timer.
        if (typeof this.timer === "object" && this.timer && "unref" in this.timer) {
            (this.timer as { unref: () => void }).unref();
        }
    }

    /** Run a backup immediately (single-flight) and reschedule afterwards. */
    runNow(memosVersion?: string): Promise<BackupResult | null> {
        if (this.running) return this.running;
        const cfg = this.opts.getConfig();
        if (!cfg.backupDir || !cfg.backupDir.trim()) {
            return Promise.resolve(null);
        }
        this.running = this.opts
            .run({
                memosDataDir: cfg.memosDataDir,
                backupDir: cfg.backupDir,
                retention: cfg.retention,
                memosVersion,
            })
            .catch(e => ({
                ok: false,
                error: e instanceof Error ? e.message : String(e),
                startedAt: new Date().toISOString(),
                finishedAt: new Date().toISOString(),
            }))
            .finally(() => {
                this.running = null;
                // A manual/first-run backup moves the schedule anchor; re-arm so the
                // next automatic backup is one interval from this run (and any pending
                // startup timer is replaced instead of firing a duplicate backup).
                if (!this.stopped) this.scheduleNext();
            });
        return this.running;
    }
}
