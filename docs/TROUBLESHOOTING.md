# Troubleshooting and uninstall

## First diagnostic step

```powershell
powershell -ExecutionPolicy Bypass -File scripts\diagnostics.ps1
```

It prints the data home, a **redacted** config summary (`pat` is shown only as configured/empty), which files exist, whether the core answers on `/health`, the installed Discord/Vencord paths, and the last 30 lines of `logs\core.log` with PATs, `Bearer` headers and `"pat"` fields redacted.

The Settings panel also has **Show recent logs** (redacted tail).

If you installed to a custom home, pass `-HomeDir <dir>` to `diagnostics.ps1`, `uninstall-core.ps1`, `backup-now.ps1` and `restore.ps1`.

## Common problems

### "Can't reach the Memos Notes core" / core offline banner

- The local core is not running or did not start. Run:

  ```powershell
  powershell -ExecutionPolicy Bypass -File scripts\install-core.ps1
  ```

  It starts the core and waits for `/health` (it will say "Core already healthy" if it is already up).
- Check `<home>\logs\core.log`. A corrupt `config.json` is reported and the core starts from defaults; save Settings once to repair the file.
- "Node.js (>= 22.12) is required on PATH": install Node 22.12+ or pass `-NodeExe <path>` to `install-core.ps1`.
- Port 5321 already in use by another program: edit `port` in `config.json` (and note the plugin discovers the core port from the installed `config.json`; if you change it, keep the file next to the token so the plugin can read it — or stop the conflicting program). The log line says which port was in use.
- Startup didn't happen: check that `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\MemosNotesCore.vbs` exists, or re-run `install-core.ps1` without `-NoStartup`.

### "Memos starting…" / Memos is not reachable / unsupported version

- The core starts the pinned `memos.exe` on `http://127.0.0.1:5230`. First launch can take a few seconds.
- If `memos.exe` is missing, run `node scripts\fetch-memos.mjs` in the project and re-run `install-core.ps1`, or check the **Memos program** path in Settings.
- If you run your own Memos instead: turn off the managed checkbox in Settings and set **Memos URL** + **Memos data folder**; paste a Personal Access Token. Supported versions are 26.10.x–26.11.x.
- If Memos itself is down, the core log shows spawn errors; fix the binary/port conflict and the supervisor retries with backoff.

### "Setting up Memos…" or "No Memos access token configured"

- On first run the core creates the owner account and mints a PAT automatically. If Memos already has a user but no PAT is saved, open Settings and paste a PAT (create one in Memos under Settings → Access Tokens). Username is locked once a Memos account exists.
- If Memos rejected the token (401), queued notes show "Not saved: Memos rejected the access token…" and a Retry link. Paste a fresh PAT in Settings and save.

### "Sync issue" / notes stuck as "Saving…" or "Not saved"

- The core retries automatically with exponential backoff (1.5 s, 3 s, 6 s… capped at 15 s) and every 2 minutes in the background. Notes are saved locally first, so nothing typed is lost while Memos is unreachable.
- Use the **Retry** link on the note, the offline banner Retry, or `retrySync` to force a cycle.
- Check that Memos is up and the token is valid via diagnostics. Non-JSON 2xx responses (for example a proxy/login page) are treated as sync errors and never delete local notes.

### Backups

- "No backup folder is configured" / Back up now disabled: choose a Backup folder in Settings. It must be an absolute path and must not be inside the Memos data folder.
- "Memos data folder not found" / "Memos database not found": check **Memos data folder** in Settings and that Memos has been started at least once.
- Backup failed (disk full, permission denied): `status.backup.lastError` / diagnostics show the message; free space or choose another folder and save/Back up now. The schedule keeps running.
- Old snapshots not being removed: retention is the number of snapshot folders kept (1–100); pruning happens after a successful new backup. It never deletes the snapshot just written.
- A snapshot is reported `INVALID`: verify reason from `restore.ps1 -List`; restore refuses invalid snapshots. Take a fresh backup and investigate disk errors before relying on old ones.

### Restore problems

- "Memos is still running at …": stop Discord and the core first, and make sure no Memos is listening at the configured URL. Alternatively restore to a different `-MemosDataDir`.
- "A Memos database already exists … Re-run with --force": pass `-Force` (the current database is kept as `memos_prod.db.pre-restore-<stamp>`).
- "Invalid snapshot name" / "Snapshot not found": use the exact folder name from `restore.ps1 -List` (format `backup-YYYYMMDD-HHMMSS`, optionally `-N`).
- After a restore, start the core again; local `state.db` may still hold queued edits from before the restore — use **Retry**/let sync reconcile (one-sided changes are adopted; two-sided conflicts keep local text).

### UI / Discord plugin

- **Memos Notes row missing from the DM list**: make sure the Vencord plugin is enabled and Discord was fully restarted after copying `dist` (tray icon → Quit, then reopen). In Discord's DM list the row appears under **Direct Messages** (above/between conversations according to activity).
- **Row or pane looks stale / icons wrong after an update**: the installed `%APPDATA%\Vencord\dist` may be from an older build. Re-run `node scripts\sync-plugin.mjs <vencord>`, rebuild Vencord, copy `dist`, restart Discord.
- **Notes pane still visible in another channel**: the pane hides on channel switches; if a Discord update changes its internals, the pane may remain. Update the plugin build (the portal adapts the DM list defensively and falls back if native rows can't be cloned).
- **Bubble clipped or stuck off-screen**: dragged/dropped notes are clamped to the visible conversation viewport with 8 px padding; saved floating positions are content coordinates and are never rewritten by resize, aspect-ratio changes, member-list toggles, scrolling or new notes. If a stored position sits outside your current layout, use **Put back in conversation** on the bubble (or the Put back icon) and save/reopen; positions are stored in `state.db` (`ui.notePositions`).
- **Dragging starts from buttons/links or while editing**: interactive elements and the edit box are marked non-drag targets; dragging starts from the bubble body only.
- **Top-right call/video/invite or composer gift buttons**: these are intentionally Discord-chrome parity; they show a toast that the feature is not part of Memos Notes. They do not call Discord APIs. Composer attach/GIF/sticker/emoji/draw/record buttons are implemented locally: files/GIFs are stored only in your local core (`uploads/`) and handed to Memos on sync; GIF browsing lists results via Discord's GIF REST proxy; the picked GIF is downloaded by the local core (`fetchRemoteImage`), because Discord's page CSP blocks renderer fetches to GIF CDNs, then staged in `uploads/`.
- **Attachment upload fails / stays pending**: files are limited to 10 MB each and 10 per note; a failed chip has **Retry** and blocks sending until you retry or remove it. Uploads need the local core running (an offline core shows the offline screen). Finished uploads are pruned after 24 hours if never sent.
- **Image/video/audio preview won't load**: server attachments are fetched through the core from your local Memos (`GET /file/attachments/<uid>`); make sure Memos is reachable. Local pending uploads are served from `uploads/` until the note syncs. Linked images opened with **Edit with markup** are also downloaded through the core (`fetchRemoteImage`), so browser CORS errors do not apply; a failed or non-image link leaves the lightbox open with an error banner.
- **Microphone recording unavailable**: the desktop runtime must allow `getUserMedia` and `MediaRecorder`. Denied permission shows "Microphone permission was denied"; unsupported runtimes show "Voice recording isn't supported here". Nothing is uploaded unless you press **Stop**.
- **Drawing editor blank or save fails**: the editor is Memos' own markup canvas. Saving an edited image attachment replaces that attachment in place in Memos (same attachment UID, no pending composer chip, preview refreshes); saving a linked image or blank drawing attaches a new PNG chip. Exports of edited images use no padding/upscale and clear the background image's default stroke margin, so there is no white paper border. If export or replacement fails, the error is shown inline and nothing is changed; use the magnifier toggle for a zoomed loupe while editing large images.
- **Settings won't save**: invalid fields are explained inline; common causes are a relative path, backup folder inside data folder, interval outside 5–10080 minutes, retention outside 1–100, collapse outside 15–3600 seconds.

### Search / tags / notes missing

- Search and tag filters combine (AND). Press Escape or Clear to reset; the tag bar is always visible and shows filter chips only (no top-right **# Add tag** button) and the hint "No tags yet — add #tag to a note" when no note has tags yet. Deleted notes are tombstones until Memos confirms, then removed.
- If an external Memos client edited a note, the next sync adopts one-sided changes; if both sides changed, the local text wins and is pushed.

## Reset, reinstall, and uninstall

### Reinstall just the core runtime (keeps everything)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-core.ps1
```

Stops nothing; refreshes `app`, keeps `config.json`, token, `state.db`, data, logs, and backups.

### Uninstall the core but keep notes and data

```powershell
powershell -ExecutionPolicy Bypass -File scripts\uninstall-core.ps1
```

- Stops only the core process installed under that home (`<HomeDir>\app\src\core\index.ts`); other Node processes are left alone.
- Removes the Startup launcher and `<HomeDir>\app`.
- Keeps `config.json`, `core-token.txt`, `state.db`, `memos-data\`, `memos\memos.exe`, `logs\`, and any snapshots in your backup folder.

### Remove everything

```powershell
powershell -ExecutionPolicy Bypass -File scripts\uninstall-core.ps1 -RemoveData
```

Deletes the whole data home. An external backup folder is **never** touched.

### Remove the Discord plugin

Delete `memosNotes` from your Vencord `src\userplugins`, rebuild Vencord, copy `dist` to `%APPDATA%\Vencord\dist`, and restart Discord. To also remove old plugin settings, delete the `memosNotes` entry from Vencord's settings storage if present.

### Full clean reset (start over as first run)

1. Stop the core (`uninstall-core.ps1 -RemoveData`, or delete `%APPDATA%\MemosNotes` after making sure the core isn't running).
2. Re-run `install-core.ps1`. A fresh `config.json`, owner account and PAT are created on first run.
3. Snapshots in your backup folder can be restored later with `restore.ps1` if needed.
