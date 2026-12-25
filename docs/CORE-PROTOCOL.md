# Core ↔ plugin protocol

The core is a loopback HTTP service (`http://127.0.0.1:<port>`, default 5321). The plugin communicates with it over HTTP; the native bridge also reads the token file.

## Endpoints

| Route | Auth | Body / response |
| --- | --- | --- |
| `GET /health` | none | `{ ok: true, app: "MemosNotes", coreVersion }` |
| `POST /rpc` | `Authorization: Bearer <core-token.txt>` | request `{ method, params? }`; response `{ ok: true, result }` or `{ ok: false, error: { code, message } }` |

- Cross-origin requests (`Origin` header) are rejected with 403 `unauthorized`.
- RPC bodies are limited to 64 KiB; malformed JSON or a missing/unknown `method` is rejected with 400 `invalid_input`.
- HTTP status mapping: `invalid_input` → 400, `unauthorized` → 401, `not_found` → 404, `memos_unavailable` → 503, `internal` → 500.
- Tokens and PATs are never logged or echoed back; `getSettings` returns `patConfigured: boolean`, never the PAT.

## Methods

| Method | Params | Result | Notes |
| --- | --- | --- | --- |
| `health` | — | `HealthBody` | Also available via `GET /health`. |
| `status` | — | `CoreStatus` | Memos probe/version, backup stats, note counts. |
| `listNotes` | `{ query?, tag? }` | `{ notes: Note[] }` | Case-insensitive substring + exact tag (AND), sorted conversation order. Also nudges sync at most every 30 s when timers are on. |
| `createNote` | `{ content, clientId? }` | `{ note }` | Client id used as id when a valid uid; retries with same id return the existing note; tombstoned ids are not reused. |
| `updateNote` | `{ id, content?, pinned? }` | `{ note }` | Content change re-extracts tags; unchanged update is a no-op. |
| `deleteNote` | `{ id }` | `{ ok: true, id }` | Soft tombstone, pushed to Memos until confirmed. |
| `backupNow` | — | `BackupResult` | Requires a backup folder. |
| `getSettings` | — | `{ settings: PublicSettings }` | PAT never included. |
| `saveSettings` | partial `SaveSettingsInput` | `{ settings }` | Validated patch; unknown keys ignored; `pat` write-only (empty string clears). Changing username after a PAT exists is rejected. Changing backup folder triggers a backup; changing Memos fields reconfigures the supervisor. |
| `tailLogs` | `{ lines? }` | `{ lines: string[] }` | 1–500 lines, default 100. |
| `retrySync` | — | `{ ok: true }` | Kicks a sync cycle. |
| `getNotePositions` | — | `{ positions: NotePositions }` | Detached bubble coordinates from `state.db`. |
| `saveNotePositions` | `{ positions }` | `{ ok: true, positions }` | Validated map (finite rounded coordinates, max 5000 entries). |
| `beginAttachment` | `{ filename, type?, size? }` | `{ uploadId, attachment }` | Starts a staged upload in `<home>/uploads`; filename sanitized (max 1024 chars input, stored ≤200), MIME validated, declared size ≤ 10 MiB. Returns `local/<uploadId>`. |
| `appendAttachment` | `{ uploadId, data }` | `{ uploadId, received, size }` | `data` is base64 of at most 44 KiB decoded (fits the 64 KiB RPC body cap); rejects invalid base64, over-declared size, >10 MiB, or finished uploads. |
| `finishAttachment` | `{ uploadId }` | `{ attachment }` | Finalizes the staged file (`local/<uploadId>` with final size); idempotent. |
| `cancelAttachment` | `{ uploadId }` | `{ ok: true }` | Deletes the staged files. |
| `getAttachment` | `{ name }` | `{ attachment: { name, filename, type, size, content(base64) } }` | `local/<uploadId>` reads staged bytes; `attachments/<uid>` fetches from Memos with auth. |
| `fetchRemoteImage` | `{ url }` | `{ image: { filename, type, size, content(base64) } }` | Fetches a linked image in the core (http/https only, no URL credentials, 15 s timeout, redirects followed, ≤10 MiB and max 10 MB enforced, image MIME/sniff checks, sanitized filename) so renderer markup editing is not blocked by CORS; also used to download picked GIFs before staging them as uploads (Discord's page CSP blocks renderer fetches to GIF CDNs). |
| `replaceAttachment` | `{ name, uploadId }` | `{ attachment, note }` | Replaces an existing image attachment in place from a finished staged upload and consumes that upload. `local/<id>` overwrites the staged bytes under the same upload id; `attachments/<uid>` uses Memos 26.11's chunked `POST /api/attachments:upload` with `replaceAttachment` (44 KiB chunks, honouring server `maxChunkSize`). An upload still attached to a note is never discarded on failure. |

`createNote` accepts `attachments?: string[]` (upload ids returned by `beginAttachment`; max 10, deduplicated, each upload claimable by one note). Notes with attachments may have empty content. Sync uploads staged bytes to Memos via `POST /api/attachments` and swaps each `local/<uploadId>` entry for Memos' `attachments/<uid>`; unreferenced staged uploads are pruned after 24 h.

## Notes and validation

- Note content: string, NUL characters removed, trimmed at the ends; 1–2000 characters and at most 8000 UTF-8 bytes. Inner text (including newlines) is kept verbatim. HTML is rendered as text, never interpreted by the UI.
- Tags: `#tag` words starting at a word boundary; letters/digits/underscore/hyphen allowed, max 63 characters, deduplicated, case preserved.
- Note ids: uid shape `[A-Za-z0-9](?:[A-Za-z0-9-]{0,34}[A-Za-z0-9])?` (Memos-compatible).
- Note fields: `id, content, tags[], pinned, createdAt, updatedAt, syncState ("synced"|"pending"|"error"), error?, attachments[]`.

## Sync model

- Local-first outbox in `state.db`: every create/update/delete lands locally as `pending` and is pushed by a single-flight background cycle (kicked by mutations, periodic every 2 min, retried with exponential backoff 1.5 s → 15 s while pending/error).
- Creates use the note id as Memos `uid`, so an ambiguous retry is safe (existing memo is adopted and patched).
- Deletes are tombstones pushed until Memos confirms or 404s.
- Pull reconciles external edits: one-sided edits are adopted; two-sided conflicts keep local text and push it; non-JSON/empty/odd 2xx list responses are errors and never mass-delete local notes.
- Auth failures put a readable hint (never the token) on the affected outbox rows until a valid PAT is saved.

## Backup engine

See [BACKUP-RESTORE.md](BACKUP-RESTORE.md) for snapshot layout, verification, scheduling and restore CLI flags.
