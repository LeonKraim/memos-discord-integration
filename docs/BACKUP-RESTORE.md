# Backup and restore

Memos Notes protects your notes by snapshotting the **Memos database and assets** into a folder you choose. Snapshots are independent of Discord and of the core's `state.db`, so they survive plugin updates, core reinstalls and Discord updates.

## Where backups go

Set **Backup folder** in Memos Notes Settings (or `backupDir` in `config.json`). It must be an absolute path and must **not** be the same folder as, or inside, the Memos data folder. A typical choice is `D:\MemosNotesBackups` or a synced/cloud folder.

Changing the backup folder to a non-empty value triggers an immediate backup, and later backups follow the new folder. Setting an empty folder disables automatic backups without deleting existing snapshots.

## What a snapshot contains

Each snapshot is a folder named `backup-YYYYMMDD-HHMMSS` (UTC, with `-2`, `-3`… if several run in the same second):

```
backup-20261224-200000/
  manifest.json          # app, timestamps, Memos version, method, db sha256/bytes/memoCount, attachments summary
  memos_prod.db          # consistent copy of the Memos SQLite database
  assets/                # Memos attachment files (when the data folder has them)
```

How it is produced:

1. `VACUUM INTO` creates a consistent copy of the live database (safe while Memos is running and WAL is active). If that fails (for example the database is locked), the engine falls back to copying `memos_prod.db` plus WAL/SHM sidecars, checkpointing them, and removing the sidecars.
2. The snapshot database is checked with `PRAGMA integrity_check` and a memo count.
3. `assets` is copied recursively when present.
4. The database sha256 is computed and recorded in the manifest.
5. The snapshot is written to a hidden `.tmp-…` folder first and atomically renamed into place, so a crash or full disk never leaves a half-written snapshot under a real name.
6. Old snapshots beyond **Keep snapshots** (retention) are pruned, newest kept; the snapshot just written is never pruned.

Snapshots are written directly to the chosen folder; use a folder on a disk with room for `retention × database size`.

## When backups run

- **First backup**: after the first successful sync, if a backup folder is configured and no previous run is recorded.
- **Automatic schedule**: every *Back up every (minutes)* (default 360, range 5–10080). After a core restart, an overdue backup runs about 1 second after start; otherwise the remaining time until the next interval is honored. The schedule is re-evaluated when settings change.
- **Manual**: the **Back up now** button in Settings, or:

  ```powershell
  powershell -ExecutionPolicy Bypass -File scripts\backup-now.ps1
  # from a checkout instead of the installed core:
  powershell -ExecutionPolicy Bypass -File scripts\backup-now.ps1 -ProjectDir <checkout>
  # or: npm run core:backup-now
  ```

- Backups are single-flight: clicking **Back up now** while a backup runs joins the running one.
- A failed backup (for example disk full, missing data folder, no folder configured) is recorded in `status.backup.lastOk` / `lastError` and shown via diagnostics; the schedule keeps running and the next run is attempted normally.

## Verifying a backup

- The Settings status/diagnostics show the last run time, result, and snapshot name.
- `scripts\restore.ps1 -List` verifies each snapshot (manifest format, safe path, size, sha256, SQLite integrity, memo count) and prints `ok` or `INVALID: <reason>` for each.
- A snapshot fails verification if `manifest.json` is missing/malformed, the database is missing, its size/sha256/memo count differ from the manifest, the database fails integrity checks, or the manifest names an unsafe path.

## Restoring

Restoring replaces the Memos database (and assets) with a snapshot.

1. **Stop everything using Memos**: close Discord (or at least disable Memos Notes) and stop the Memos Notes core, and make sure Memos itself is not running. The restore CLI refuses while Memos answers at the configured URL, so a running instance is never overwritten.
2. List snapshots:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\restore.ps1 -List
   ```

3. Restore a snapshot:

   ```powershell
   # restore the newest snapshot into the configured Memos data folder
   powershell -ExecutionPolicy Bypass -File scripts\restore.ps1

   # restore a specific snapshot
   powershell -ExecutionPolicy Bypass -File scripts\restore.ps1 -Snapshot backup-20261224-200000
   ```

   - If a database already exists in the target folder, you must pass `-Force`. The previous database (and its `-wal`/`-shm` sidecars) is kept as `memos_prod.db.pre-restore-<stamp>`; previous assets are kept as `assets.pre-restore-<stamp>`.
   - Restore into a fresh/alternate folder with `-MemosDataDir <dir>` (no `-Force` needed there), and/or choose a different source with `-BackupDir <dir>`.
   - The snapshot is verified **before** the target is touched; the restore is staged in the same folder, verified, then renamed into place. Staging files are cleaned up on failure.

4. Start the core again (for example log off/on, or run the installed core) and check the Memos Notes conversation.

The CLI can also be called directly with the same flags: `node src\core\restore-cli.ts --list`, or `npm run core:restore -- --list`.

## Disaster recovery / moving to another machine

1. Install the project/core on the new machine (`npm install`, `node scripts\fetch-memos.mjs`, `scripts\install-core.ps1`; see [SETUP.md](SETUP.md)).
2. Copy your backup folder to the new machine.
3. Stop the new core and Memos, then restore the desired snapshot into the Memos data folder:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\restore.ps1 -BackupDir <copied-backups> -Snapshot <name> -MemosDataDir "%APPDATA%\MemosNotes\memos-data" -Force
   ```

4. Start the core. If the Memos URL/port or folder paths differ on the new machine, update them in Settings. If you also want your detached-bubble positions, keep the old `state.db` (optional; notes themselves live in Memos and are restored from the snapshot).
