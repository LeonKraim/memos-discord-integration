# Setup

## Prerequisites

- Windows 10/11 with Discord desktop installed.
- Vencord already installed/patched into your Discord client (so it loads `%APPDATA%\Vencord\dist`).
- Node.js **22.12 or newer** on `PATH` (the core runs TypeScript directly with Node's type stripping).
- A Vencord source checkout with its normal build tooling (`pnpm`, see Vencord's own docs).
- No admin rights are needed for the core: everything installs under `%APPDATA%\MemosNotes`.

## 1. Get the project dependencies and pinned Memos

```powershell
cd "S:\OS Folders\Desktop\memos discord integration"
npm install
node scripts\fetch-memos.mjs
```

`fetch-memos.mjs` downloads the pinned **Memos 26.11.3** binary into `.cache\memos\26.11.3\memos.exe`. The core is only compatible with 26.10.x–26.11.x; the UI reports an unsupported version otherwise.

## 2. Install the Discord plugin

```powershell
node scripts\sync-plugin.mjs <path-to-vencord-checkout>
# or set VENCORD_DIR first:
node scripts\sync-plugin.mjs
```

This copies `src\userplugins\memosNotes` into `<vencord>\src\userplugins\memosNotes` (removing stale files).

Inside the Vencord checkout run `pnpm install` and `pnpm build`, then copy the **contents** of its `dist` folder to `%APPDATA%\Vencord\dist` (overwrite existing files). Restart Discord afterwards. Enable **Memos Notes** in Vencord settings if it is not enabled automatically.

After a Vencord or Discord update, repeat the build/copy step and restart Discord. Notes and settings live outside Discord, so the update does not erase them.

## 3. Install and start the local core

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-core.ps1
```

What it does:

1. Copies the core runtime (`src\core`, `src\shared`, `package.json`, `node_modules\zod`) to `%APPDATA%\MemosNotes\app`.
2. Copies `memos.exe` to `%APPDATA%\MemosNotes\memos\memos.exe` if missing or a different size.
3. Writes a default `config.json` on first run only — it never overwrites existing settings.
4. Writes a Startup-folder launcher `MemosNotesCore.vbs` so the core starts hidden at every logon.
5. Starts the core now and waits for `http://127.0.0.1:5321/health`.

Options:

| Option | Effect |
| --- | --- |
| `-HomeDir <dir>` | Install to a different data home (default `%APPDATA%\MemosNotes`). |
| `-NodeExe <path>` | Use a specific `node.exe` instead of the one on `PATH`. |
| `-NoStartup` | Do not create the Startup-folder launcher. |
| `-NoStart` | Install files but do not start the core now. |
| `-ProjectDir <dir>` | Install from another checkout (defaults to the repo containing `scripts`). |

You can also start the core manually for development with `npm run core` (foreground) after setting `MEMOS_NOTES_HOME` if you use a custom home.

## 4. First run

On the first successful connection the core:

1. Starts the pinned Memos on `http://127.0.0.1:5230` with data in `%APPDATA%\MemosNotes\memos-data` (managed automatically when the URL is loopback and `memosManage` is true).
2. Creates the local Memos owner account (`username`, default `owner`) with a random password.
3. Signs in and mints a Personal Access Token, saving it to `config.json`.
4. Syncs existing notes and schedules the first backup as soon as a backup folder is configured.

In Discord you will see **Memos Notes** in the Direct Messages list with the Discord-style app avatar. Click it like any DM.

> The top-right call / video / invite buttons, the composer attach / gift / GIF / sticker buttons, and unsupported context actions are visual parity with Discord's DM chrome: clicking them shows a native-style toast explaining that the feature is not part of Memos Notes. The title area of the header opens Settings.

## 5. Settings

Open the Memos Notes conversation and click the **Memos Notes** title (header) to open Settings.

| Field | Meaning |
| --- | --- |
| Memos URL | Where Memos runs (default `http://127.0.0.1:5230`). |
| Username | Owner account name created on first run (locked once a token exists). |
| Access token | Optional pasted PAT; leave blank to keep the saved one. Clear-token checkbox sends an empty token. |
| Managed checkbox | When on (default), the core supervises the local `memos.exe` for loopback URLs. Turn off to use an external Memos. |
| Memos data folder | Memos database folder; backups snapshot it. Browse uses the native folder dialog. |
| Memos program | Path to `memos.exe` (used only when managed automatically). |
| Backup folder | Where snapshots are written. Setting it triggers an immediate backup. Must not be inside the Memos data folder. |
| Keep snapshots | Retention count (1–100, default 14). Older snapshots are pruned after a new backup succeeds. |
| Back up every (minutes) | Automatic backup interval (5–10080, default 360). |
| Auto-collapse notes after (sec) | Long notes fold after this delay (15–3600, default 120). |
| Back up now | Runs a backup immediately (disabled until a backup folder is set). |
| Show recent logs | Shows the redacted tail of the core log. |

Save validates all fields; errors are shown inline and the panel stays open. Settings are persisted to `%APPDATA%\MemosNotes\config.json` (owner-only permissions).

## Data locations

| Path | Contents |
| --- | --- |
| `%APPDATA%\MemosNotes\app` | Installed core runtime (recreated by `install-core.ps1`). |
| `%APPDATA%\MemosNotes\config.json` | Core settings including the Memos PAT (secret). |
| `%APPDATA%\MemosNotes\core-token.txt` | Random bearer token for the loopback RPC (secret). |
| `%APPDATA%\MemosNotes\state.db` | Local notes cache/outbox, positions, last sync/backup status. |
| `%APPDATA%\MemosNotes\memos-data` | Memos SQLite database and assets. |
| `%APPDATA%\MemosNotes\memos\memos.exe` | Pinned Memos binary. |
| `%APPDATA%\MemosNotes\logs\core.log` | Rotating core log (1 MiB, redacted by diagnostics). |

## Updating

1. Pull/copy the new project files, run `npm install` if dependencies changed, `node scripts\fetch-memos.mjs` if the pin changed.
2. Re-run `install-core.ps1` (it refreshes the runtime copy and keeps `config.json`, state, notes and Memos data). Then restart the core (log off/on, or stop the `node.exe` process whose command line contains `app\src\core\index.ts` under your home and start it again).
3. Re-run `node scripts\sync-plugin.mjs <vencord>`, rebuild Vencord, copy `dist`, restart Discord.

## Manual verification after setup

Run through [SMOKE-TEST.md](SMOKE-TEST.md). For troubleshooting see [TROUBLESHOOTING.md](TROUBLESHOOTING.md).
