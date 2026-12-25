# Smoke test checklist

Run this after installing, updating, or changing the plugin/core. Use a few obviously test notes; do not type anything sensitive (notes are stored in your local Memos and backups).

## Core and connection

- [ ] `powershell -ExecutionPolicy Bypass -File scripts\diagnostics.ps1` shows the data home, `core-token.txt: present`, `Core health` with `ok=True app=MemosNotes`, and no secrets in the output.
- [ ] Open Discord → **Memos Notes** row appears in the Direct Messages list under the heading.
- [ ] Header shows "Memos Notes"; subtitle/status becomes `Synced · Memos 26.11.3` and the status dot is green.
- [ ] The header icons are muted gray when idle and brighten when active/hovered (Pinned button turns bright when toggled on; Members button turns bright while the member list is open).

## Sending, editing, organising

- [ ] Type a note in the composer and press **Enter** → bubble appears immediately, then shows as synced.
- [ ] **Shift+Enter** inserts a newline without sending; an empty/whitespace-only message is rejected.
- [ ] Send a long note (> a few lines) → it folds after *Auto-collapse notes after* seconds; **Show more** expands it.
- [ ] Hover a bubble → action buttons appear (Edit, Pin, Copy, Delete; plus Put back for detached notes).
- [ ] Edit a note via the pencil (or right-click → Edit Note): change text and press **Enter** or Save → note updates and shows "edited". **Escape** cancels without saving.
- [ ] Click the **Tag Note** button beside Edit on a bubble (or right-click → Tag Note): an inline tag editor opens prefilled with its `#tags`; every tag already used by any note appears as a clickable chip (selected ones highlighted) — click one to add it to the note, click it again to remove it; you can also type tags (`work ideas` or `#work, #ideas`) with a live chip preview; **Enter** or Save updates the note's tags (and refreshes the tag bar); **Cancel/Escape/backdrop** closes without saving; invalid tags or removing every tag from a tags-only note show an inline error; the bubble can't be dragged while tagging. Opening a note tagged `#project/2024` and saving unchanged makes no change to the note text; removing the child tag keeps the implied `#project` tag, and tags inside markdown links/code are left untouched.
- [ ] The tag bar is always visible above the conversation with filter chips only (there is no **# Add tag** button or menu in the top-right). With no tags it shows "No tags yet — add #tag to a note". Include `#tag` in notes → tag chips appear under the note and in the tag bar; tags already used elsewhere can be toggled from a note's **Tag Note** editor. Click a filter chip or a chip on a note → matching notes are shown as a plain chronological list (no Pinned section split and no detached/floating arrangement, so no blank gaps); click again or **All** to clear and restore pinned/detached layout.
- [ ] Memos tag grammar works for hierarchical, emoji and long tags: a note with `#project/2024` and `#launch🚀` shows `#project`, `#project/2024` and `#launch🚀` chips (hierarchy parents expand like Memos; the `/` stays part of the tag, each chip matches the whole tag), and a tag longer than 63 characters is kept whole rather than cut off. Tags inside markdown links, code spans/fences, math, raw HTML, reference definitions and bare URLs are not extracted or rewritten.
- [ ] Search box filters notes as you type (case-insensitive); Clear button and Escape clear it.
- [ ] Pin a note → it moves to the **Pinned** section at the top and leaves the Conversation timeline; Unpin moves it back. Clicking the header **Pinned Messages** button opens Discord's Pinned Messages popover listing every pinned note (even while a search or tag filter hides the conversation) with an Unpin button per item; clicking a pinned item closes the popover, clears any filter hiding that note, scrolls to it and briefly highlights it; with nothing pinned it shows "This conversation doesn't have any pinned notes... yet." and the Protip; click the button again, press Escape, or click outside to close. The conversation behind the popover is never rearranged or filtered. A pinned note that has been detached appears once at its floating spot, never duplicated and never leaving an empty "Pinned" heading.
- [ ] Copy a note → text is copied and a toast/banner confirms it.
- [ ] Delete a note → confirmation dialog appears; **Cancel/Escape** keeps it, **Delete** removes it (offline: note is removed locally and delete syncs later).
- [ ] Right-click a bubble → native-style menu with Edit, Pin/Unpin, Copy, Put Back (if floating), Delete.

## Attachments, media, GIFs, stickers, emoji, drawing and voice notes

- [ ] Click **Attach files** (paperclip) and choose one or more files, or paste an image/file into the composer, or drag files from Explorer onto the pane → a "Drop files to attach" overlay appears while dragging; each file shows a pending chip with name, progress and size; when done, Send is enabled even with an empty draft and sends an attachment-only note. Remove (×) cancels/removes a pending upload.
- [ ] An upload failure shows an error chip with **Retry** and blocks sending until retried or removed; choosing more than 10 files or a file over 10 MB shows a clear message. If sending fails, the draft and pending files are restored.
- [ ] Image attachments show thumbnails in the bubble and open in a lightbox (click backdrop, ×, or Escape to close; Escape closes only the lightbox); videos play inline with controls; audio shows an inline player; documents show a download link with size.
- [ ] Click the **GIF** button → Discord's trending GIF and its category chips (hello, lol, love, …) appear; click a category chip to search it, or search for something and press Enter (or wait for debounce); click a GIF → it downloads through the local core (no renderer CSP error), uploads and sends as an image/GIF attachment; a failed download shows an inline error and leaves the composer usable.
- [ ] Click the **Sticker** button → sticker packs and tabs appear; clicking a sticker sends it as an SVG image attachment.
- [ ] Click the **Emoji** button → categories, search and emoji grid; clicking an emoji inserts it into the draft at the caret (with a space when needed) and closes the picker.
- [ ] Click the **Draw** button → Memos drawing editor opens with tools, colors, stroke widths, hand-drawn toggle, undo/redo, zoom and insert-image; **Save drawing** exports a `drawing-<date>-<time>.canvas.png` attachment into the pending chips; closing a dirty drawing asks before discarding and Escape closes only one layer at a time.
- [ ] Open any image (an image attachment or a linked image preview) in the lightbox → an **Edit with markup** button sits over the image; click it → the lightbox closes and the Memos drawing editor opens with that image loaded as a locked background (Save shows "Loading image…" until it is ready). Draw on it and **Save drawing**: for an image attachment the edited PNG is saved back into that same attachment in place (same name/UID, preview refreshes, no pending composer chip, and without a white/paper padding border); for a linked image or a blank drawing the PNG lands in the composer as a pending chip. The magnifier/loupe toggle shows a circular zoomed preview following the pointer over the canvas (hidden while saving/loading). If the image can't be loaded (linked images are fetched through the local core, avoiding browser CORS restrictions), an error banner appears and the lightbox stays open.
- [ ] Click the **Record audio** button (first use may ask for microphone permission) → a recording bar shows elapsed time with **Stop** and **Cancel**; Stop creates a `voice-note-<date>-<time>.webm` (or `.m4a`/`.ogg` depending on codec) attachment chip; Cancel discards it; microphone denial or unsupported browsers show a clear inline message. Sending is blocked while recording.
- [ ] Pending chips show "Sending GIF/Sticker" progress while media downloads/uploads; Escape closes pickers one layer at a time (picker → lightbox → etc.) without closing the note pane.
- [ ] Send a note containing a link (e.g. a YouTube `watch?v=…` URL, a direct `.png` image URL, or a `.mp4`/`.mp3` URL) → the URL text is a clickable link that opens in a new tab, direct image links show an inline image preview that opens the lightbox on click, video/audio links show inline players, and YouTube links show a thumbnail card that swaps to an inline player when clicked. Media never autoplays (only GIFs animate on their own); a video/audio player waits for its own play button. Links/embeds don't start a drag when clicked or dragged; a broken image preview hides itself.
- [ ] Rearranging stays put and feels direct: dragged notes follow the pointer with no lag; dropped/pushed notes ease into place; moving or resizing the window never makes bubbles rearrange on their own.

## Conversation behaviour

- [ ] Send notes from two different times/days → Discord-style date dividers and grouped headers appear (consecutive notes from you within 7 minutes use compact style, full header at group start, for pinned/edited/pending/floating notes).
- [ ] Type a message into another Discord DM/channel, then look at the DM list → **Memos Notes** sinks below conversations with newer messages; when you send a new note it rises above older conversations again.
- [ ] Click another conversation, then back to Memos Notes → the notes pane hides while away and returns with your notes and detached positions intact. The pane never appears as a server/channel button in the top-left.
- [ ] Toggle the **Members** button → the member list opens/closes with Discord's native styling; the header doesn't break.

## Floating bubbles

- [ ] Drag a note by any non-button part of its whole rect (bubble text, author name/header, avatar, tag row, action-rail background) → the whole note row follows the pointer with a floaty spring tilt; while dragging, other detached notes are only preview-shifted and snap back if you cancel. Buttons/tags/links still click normally and never start a drag. Dragging feels smooth (no per-move lag).
- [ ] Drop a note near the right/bottom edge or while the conversation is scrolled → the dropped note lands inside the visible conversation area with padding; it never clips off-screen.
- [ ] Drop a note onto/next to other detached notes → while dragging, those detached neighbours only preview-shift; on drop, detached notes within the dragged note's whole rect plus 20 px padding are pushed away (in any direction the room allows) and timeline notes stay put. If there is genuinely not enough room, a toast/banner says so. A detached note (pinned or not) is drawn once at its spot; pinned detached notes do not duplicate or leave an empty Pinned heading.
- [ ] Send a new note while some notes float → the new note spawns at the lowest free point below every rendered note with a 10 px gap (never overlapping an existing bubble and never far below the conversation); with no floating notes it appends in the normal timeline flow.
- [ ] Drag a note back to the original spot (tiny movement) → treated as a click, stays in the flow.
- [ ] Put a detached note back (tool button, context menu, or "Put back in conversation") → it returns to its timeline position.
- [ ] Resize the Discord window, toggle Members, scroll, or wait for the next poll → floating notes stay exactly where you put them; their saved positions don't change and nothing is rearranged automatically. Moving a note after a resize only moves that note (and pushes overlapping detached notes if any).
- [ ] Switch away and back, or restart Discord → detached positions are restored.

## Backups, settings, persistence

- [ ] Click the **Memos Notes** header title → Settings opens.
- [ ] Set **Backup folder** with **Browse…** (native folder picker) and save → an immediate snapshot folder `backup-…` appears in that folder with `manifest.json` and `memos_prod.db`; the status updates.
- [ ] **Back up now** creates another snapshot; **Show recent logs** displays redacted log lines.
- [ ] Invalid settings (relative path, backup inside the data folder, out-of-range interval/retention, bad URL) show inline errors and keep the panel open.
- [ ] Set retention 2 with an interval of 5 minutes (or leave it and wait): automatic backups run on schedule and older snapshots beyond retention are pruned. After a restart, an overdue backup runs within seconds.
- [ ] `scripts\restore.ps1 -List` lists snapshots as `ok` with memo counts.
- [ ] Restart Discord and the core (restart PC or stop/start core): notes, pins, tags, detached positions, settings and backup stats are still there.
- [ ] Quit the core (or simulate offline) → the pane shows "Can't reach the Memos Notes core" with Retry; start it again → Retry reconnects and any locally queued notes sync.
- [ ] Disable network/Memos briefly while sending → note is saved locally with a pending/sync indicator, **Retry** appears on error, and it syncs automatically once Memos is back.

## Native parity spot checks

- [ ] Header layout matches Discord's DM: avatar left, title + status, right-aligned call/video/pinned/invite/members buttons, search box in the same place.
- [ ] Rows match Discord's message geometry: 48 px rows, avatar size/position, author name/time font, muted timestamp, date dividers, composer at the bottom with rounded input.
- [ ] Clicking the remaining unsupported Discord-only controls (call, video, invite, gift) shows a friendly "not part of Memos Notes" toast instead of doing nothing or throwing. Attach, GIF, sticker, emoji, drawing and voice recording are fully implemented as described above.
