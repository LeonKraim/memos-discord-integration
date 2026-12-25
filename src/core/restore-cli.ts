/**
 * Restore a Memos snapshot produced by the backup engine.
 *
 * Usage:
 *   node src/core/restore-cli.ts --list
 *   node src/core/restore-cli.ts [--snapshot <name>] [--backup-dir <dir>] [--memos-data-dir <dir>] [--force]
 *
 * Safety: verifies the snapshot checksum + SQLite integrity before touching
 * the target; refuses to overwrite an existing database without --force;
 * refuses while Memos is answering on the configured URL; keeps the previous
 * database as memos_prod.db.pre-restore-<stamp>.
 */
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, cpSync } from "node:fs";
import { join, resolve } from "node:path";
import { MEMOS_DB_FILE, listSnapshots, verifyDbFile, verifySnapshot } from "./backup.ts";
import { loadConfig, resolvePaths } from "./config.ts";

interface Args {
    list: boolean;
    force: boolean;
    snapshot?: string;
    backupDir?: string;
    memosDataDir?: string;
    help: boolean;
}

function parseArgs(argv: string[]): Args {
    const out: Args = { list: false, force: false, help: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "--list") out.list = true;
        else if (a === "--force") out.force = true;
        else if (a === "--help" || a === "-h") out.help = true;
        else if (a === "--snapshot" || a === "--backup-dir" || a === "--memos-data-dir") {
            const v = argv[i + 1];
            if (!v || v.startsWith("--")) throw new Error(`${a} requires a value`);
            i++;
            if (a === "--snapshot") out.snapshot = v;
            else if (a === "--backup-dir") out.backupDir = v;
            else out.memosDataDir = v;
        } else {
            throw new Error(`Unknown argument: ${a}`);
        }
    }
    return out;
}

function stamp(): string {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

async function memosReachable(url: string): Promise<boolean> {
    try {
        const res = await fetch(url.replace(/\/+$/, "") + "/api/instance/profile", {
            signal: AbortSignal.timeout(1200),
        });
        return res.ok;
    } catch {
        return false;
    }
}

function uniqueName(base: string): string {
    let name = base;
    let n = 1;
    while (existsSync(name)) {
        n++;
        name = `${base}-${n}`;
    }
    return name;
}

async function main(): Promise<void> {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        console.log("Usage: node src/core/restore-cli.ts --list | [--snapshot <name>] [--backup-dir <dir>] [--memos-data-dir <dir>] [--force]");
        process.exit(0);
    }
    const paths = resolvePaths(process.env);
    const cfg = loadConfig(paths);
    const backupDir = args.backupDir ? resolve(args.backupDir) : cfg.backupDir;
    const memosDataDir = args.memosDataDir ? resolve(args.memosDataDir) : cfg.memosDataDir;
    if (!backupDir) throw new Error("No backup folder configured (use --backup-dir or set it in settings)");

    const snaps = listSnapshots(backupDir);
    if (args.list) {
        if (snaps.length === 0) {
            console.log(`No snapshots found in ${backupDir}`);
            process.exit(0);
        }
        for (const s of snaps) {
            const v = await verifySnapshot(s.dir);
            console.log(`${s.name}\t${v.ok ? "ok" : "INVALID: " + v.error}\t${v.manifest?.db.memoCount ?? "?"} memos\t${v.manifest?.createdAt ?? ""}`);
        }
        process.exit(0);
    }

    if (snaps.length === 0) throw new Error(`No snapshots found in ${backupDir}`);
    let snapshotName: string;
    if (args.snapshot) {
        if (!/^backup-\d{8}-\d{6}(?:-\d+)?$/.test(args.snapshot)) throw new Error("Invalid snapshot name");
        snapshotName = args.snapshot;
    } else {
        snapshotName = snaps[0].name;
    }
    const snapshotDir = join(backupDir, snapshotName);
    if (!existsSync(snapshotDir)) throw new Error(`Snapshot not found: ${snapshotName}`);

    const verified = await verifySnapshot(snapshotDir);
    if (!verified.ok || !verified.manifest) throw new Error(`Snapshot failed verification: ${verified.error}`);

    if (await memosReachable(cfg.memosUrl)) {
        throw new Error(
            `Memos is still running at ${cfg.memosUrl}. Stop the Memos Notes core (and Discord) before restoring, ` +
                "or restore to a different --memos-data-dir.",
        );
    }

    mkdirSync(memosDataDir, { recursive: true });
    const target = join(memosDataDir, MEMOS_DB_FILE);
    const previousExists = existsSync(target);
    if (previousExists && !args.force) {
        throw new Error(
            `A Memos database already exists at ${target}. Re-run with --force to replace it ` +
                "(the current database is kept as a .pre-restore backup).",
        );
    }

    // Stage and verify next to the target so the final rename is same-volume.
    const ts = stamp();
    const staging = join(memosDataDir, `${MEMOS_DB_FILE}.restore-${process.pid}`);
    rmSync(staging, { force: true });
    copyFileSync(join(snapshotDir, verified.manifest.db.file), staging);
    const stagedCheck = verifyDbFile(staging);
    if (!stagedCheck.ok) {
        rmSync(staging, { force: true });
        throw new Error(`Staged restore failed verification: ${stagedCheck.error}`);
    }

    let previousBackup: string | undefined;
    if (previousExists) {
        // Move db + its WAL/SHM sidecars together so the old data stays intact.
        const oldBase = uniqueName(join(memosDataDir, `${MEMOS_DB_FILE}.pre-restore-${ts}`));
        for (const suffix of ["", "-wal", "-shm"]) {
            if (existsSync(target + suffix)) renameSync(target + suffix, oldBase + suffix);
        }
        previousBackup = oldBase;
    } else {
        // No old db: stale sidecars from a crashed/partial db must not be replayed onto the restored file.
        for (const suffix of ["-wal", "-shm"]) rmSync(target + suffix, { force: true });
    }

    renameSync(staging, target);

    const assetsSnap = join(snapshotDir, "assets");
    let assetsRestored = 0;
    if (existsSync(assetsSnap)) {
        const assetsTarget = join(memosDataDir, "assets");
        if (existsSync(assetsTarget)) {
            renameSync(assetsTarget, uniqueName(join(memosDataDir, `assets.pre-restore-${ts}`)));
        }
        cpSync(assetsSnap, assetsTarget, { recursive: true });
        assetsRestored = verified.manifest.attachments.count;
    }

    const finalCheck = verifyDbFile(target);
    if (!finalCheck.ok) {
        throw new Error(`Restored database failed verification: ${finalCheck.error}`);
    }

    console.log(
        JSON.stringify(
            {
                ok: true,
                restored: {
                    snapshot: snapshotName,
                    memoCount: finalCheck.memoCount,
                    dbSha256: verified.manifest.db.sha256,
                    target,
                    previousBackup,
                    assetsRestored,
                },
            },
            null,
            2,
        ),
    );
    process.exit(0);
}

main().catch(e => {
    console.error(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }, null, 2));
    process.exit(1);
});
