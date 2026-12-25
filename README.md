# Memos Notes — Discord × Memos
<img width="1818" height="1001" alt="image" src="https://github.com/user-attachments/assets/b7c7c752-8737-4ccc-b166-121dc8e4f460" />

<img width="1888" height="920" alt="image" src="https://github.com/user-attachments/assets/7fff4d6c-d98d-4960-a436-50cffb156e6d" />

A Vencord userplugin plus a small local service that turns a private Discord DM-style conversation into **Memos** notes.

- Every message you send becomes a Memos note (local-first, synced to your own pinned Memos 26.11.3 instance).
- Notes live in a **Memos Notes** row in Discord's Direct Messages list, ordered like a normal conversation (it sinks below conversations with newer messages).
- Notes are editable, taggable (`#tag`), pinnable, copyable, searchable, filterable and deletable.
- Attachments work like Discord: pick/paste/drop files (images, GIFs, video, audio, documents up to 10 MB, 10 per note), pick GIFs (KLIPY via Discord's GIF service; the picked GIF is downloaded through the local core, so Discord's page CSP never blocks it), stickers and emoji, draw with the Memos markup canvas, or record voice notes — every upload is staged in the local core and handed to Memos when the note syncs. Images open in a lightbox; videos and audio play inline; everything is downloadable. Any image — an attachment or a linked preview — can be opened in the lightbox and sent to the Memos markup canvas as a locked background via **Edit with markup**, so you can annotate it. Saving an edited image attachment replaces that attachment in place (same attachment/UID, no extra composer chip, exported pixels only with no white padding border); saving a linked image or a blank drawing lands as a new PNG attachment. The drawing editor includes a magnifier loupe toggle for zooming into large images; linked images are fetched through the local core so browser CORS never blocks editing.
- Links in notes are clickable and preview media like Discord: direct image links show inline previews (click for the lightbox), direct video/audio links show inline players, and YouTube links show a thumbnail card that opens an inline player. Media never autoplays (only GIFs animate on their own).
- Bubbles can be dragged around with a floaty spring feel and stay exactly where you put them across resizes, member-list toggles, polling and new notes. They can be put back into the conversation; dragging only previews pushes against other detached bubbles and never triggers an automatic rearranging pass. When notes are floating, a newly sent note spawns at the lowest free point below every rendered note (10 px gap) so it never overlaps or lands far below the conversation; with no floating notes it appends in the normal timeline.
- Snapshots of the Memos database (plus assets) are written automatically to a backup folder you choose, verified and pruned by retention.
- The local core runs at logon and starts Memos automatically; settings, notes, positions, tokens and backups survive restarts and Discord updates.

> Nothing in the plugin posts to Discord servers. Notes are stored in your local Memos instance and in the local core's SQLite state database.

## Install on your Discord client (Windows + Vencord)

Your Discord desktop client is patched by Vencord and loads plugins from `%APPDATA%\Vencord\dist`. The plugin itself is a Vencord userplugin in `src\userplugins\memosNotes`, and the local core is a separate Node service that runs at logon and manages the pinned Memos binary.

**Prerequisites:** Windows 10/11 with Discord desktop, Vencord already installed/patched into your Discord client (so it loads `%APPDATA%\Vencord\dist`), a Vencord source checkout on the machine with `pnpm`, Node.js 22.12 or newer on `PATH`, and PowerShell.

1. **Install project dependencies and the pinned Memos binary** (run in the project folder):

   ```powershell
   cd "S:\OS Folders\Desktop\memos discord integration"
   npm install
   node scripts\fetch-memos.mjs
   ```

   This downloads pinned **Memos 26.11.3** to `.cache\memos\26.11.3\memos.exe`.

2. **Sync the plugin into Vencord and build it**:

   ```powershell
   node scripts\sync-plugin.mjs C:\path\to\your\Vencord
   cd C:\path\to\your\Vencord
   pnpm install
   pnpm build
   ```

   Copy the **contents** of the Vencord checkout's `dist` folder into `%APPDATA%\Vencord\dist` (overwrite existing files, including `patcher.js`, `preload.js`, `vencordDesktopMain.js`, `vencordDesktopPreload.js`, `vencordDesktopRenderer.js`, `renderer.js` and their `.css` files). Keep the folder shape flat — the files go directly in `%APPDATA%\Vencord\dist`. Vencord has no runtime plugin folder: the synced plugin is compiled into these files by the build.

3. **Install and start the local core** (from the project folder):

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\install-core.ps1
   ```

   This copies the core runtime to `%APPDATA%\MemosNotes\app`, installs the pinned `memos.exe`, creates `config.json` on first run, registers a Startup launcher (`MemosNotesCore.vbs`) so the core starts hidden at every logon, starts it now, and waits for `http://127.0.0.1:5321/health`. No admin rights are needed.

4. **Fully restart Discord**: quit Discord from the tray icon (not just closing the window), then reopen it. Enable **Memos Notes** in Vencord settings if it is not already enabled.

5. **First run**: open **Memos Notes** in the Direct Messages list (it appears like a normal DM with the Memos app avatar). The core creates the local Memos owner account and token automatically. Click the **Memos Notes** title in the header to open Settings and choose a **Backup folder**; snapshots are written there automatically and pruned by retention.

**Updating after a plugin or Vencord change:** re-run `node scripts\sync-plugin.mjs <vencord>`, rebuild Vencord with `pnpm build`, copy all `dist` files to `%APPDATA%\Vencord\dist`, then fully restart Discord. Core updates: re-run `scripts\install-core.ps1` (it refreshes the runtime while keeping `config.json`, state, notes, Memos data and backups) after stopping the running core.

Data and secrets live under `%APPDATA%\MemosNotes` (`config.json`, `core-token.txt`, `state.db`, `memos-data`, `uploads`, `logs`), so Discord or Vencord updates do not erase notes. Full reference: [docs/SETUP.md](docs/SETUP.md), [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).

## Architecture

```
Discord desktop + Vencord
  └─ userplugin memosNotes (src/userplugins/memosNotes)
       ├─ UI: React view styled as a native Discord DM (portal.tsx, ui/)
       ├─ native bridge (native.ts): folder picker + token file reads
       └─ HTTP to 127.0.0.1:5321 (bearer token in core-token.txt)
Local core (src/core, installed to %APPDATA%\MemosNotes\app)
  ├─ HTTP RPC server (port 5321, loopback only)
  ├─ state.db (notes outbox/cache, positions, sync/backup status)
  ├─ uploads/ (staged attachment bytes until the note syncs to Memos)
  ├─ NotesSync: local-first create/update/delete + reconcile with Memos
  ├─ BackupScheduler + backup engine (VACUUM INTO snapshots)
  └─ Memos supervisor: runs pinned memos.exe (127.0.0.1:5230)
Pinned Memos 26.11.3 (.cache/memos/26.11.3/memos.exe)
```

## Documentation

| Document | What it covers |
| --- | --- |
| [docs/SETUP.md](docs/SETUP.md) | Prerequisites, install, first run, settings, updating |
| [docs/BACKUP-RESTORE.md](docs/BACKUP-RESTORE.md) | Automatic backups, manual backup, restore and disaster recovery |
| [docs/SMOKE-TEST.md](docs/SMOKE-TEST.md) | Post-install / post-update manual smoke test checklist |
| [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) | Diagnostics, common failures, uninstall |
| [docs/USER-DECISION-MAP.md](docs/USER-DECISION-MAP.md) | Every user decision → behavior → automated test coverage → manual step |
| [docs/CORE-PROTOCOL.md](docs/CORE-PROTOCOL.md) | RPC methods, validation limits, error model, state DB |

## Project layout

```
src/core/                 local service (server, app, sync, backup, supervisor, state DB)
src/shared/               protocol constants/types + shared note/tag helpers
src/userplugins/memosNotes/  Vencord plugin (UI, portal/DM row, native bridge, styles)
scripts/                  install / uninstall / diagnostics / backup / restore / sync helpers
tests/                    unit, integration and journey suites (Vitest + jsdom)
docs/                     user and operator documentation
```

## Development / verification

```bash
npm install
npm run typecheck        # tsc --noEmit
npm test                 # all suites (unit + integration + journeys)
npm run test:unit
npm run test:integration
npm run test:journeys
```

The test suites cover the core HTTP protocol, state persistence, sync against an in-memory fake Memos, real SQLite backup/restore, background timers (fake timers + real I/O), the operational PowerShell scripts, the React UI behavior and full user journeys.

## Security notes

- The core listens on `127.0.0.1` only and requires a random bearer token stored in `<home>\core-token.txt`.
- `config.json` (contains the Memos PAT) and `core-token.txt` are written with owner-only permissions.
- Diagnostics and error messages redact `memos_pat_…`, `Bearer …` headers and `"pat"` JSON values.
- The plugin's native bridge only reads the fixed token/config files and calls the local core RPC; folder selection uses the native dialog.
