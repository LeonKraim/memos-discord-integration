/**
 * One-shot backup CLI: node src/core/backup-cli.ts [--now]
 * Uses the saved core config (MEMOS_NOTES_HOME overrides the home folder).
 */
import { runBackup } from "./backup.ts";
import { loadConfig, resolvePaths } from "./config.ts";

async function main(): Promise<void> {
    const args = process.argv.slice(2);
    if (args.includes("--help") || args.includes("-h")) {
        console.log("Usage: node src/core/backup-cli.ts [--now]");
        console.log("Runs a Memos snapshot backup using the configured backup folder and retention.");
        process.exit(0);
    }
    const paths = resolvePaths(process.env);
    let cfg;
    try {
        cfg = loadConfig(paths);
    } catch (e) {
        console.error(`Could not load config: ${e instanceof Error ? e.message : String(e)}`);
        process.exit(1);
        return;
    }
    if (!cfg.backupDir) {
        console.error("No backup folder is configured. Set it in Memos Notes settings first.");
        process.exit(1);
        return;
    }
    const res = await runBackup({
        memosDataDir: cfg.memosDataDir,
        backupDir: cfg.backupDir,
        retention: cfg.retention,
    });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
}

void main();
