/*
 * Memos Notes — a Vencord userplugin.
 *
 * Adds a "Memos Notes" row to Discord's DM list and nothing else: it should
 * read as one private message/DM conversation, not a server or app. Opening
 * it docks a Discord-native chat pane in the channel-view area: every message
 * you send becomes a Memos note stored locally in your own Memos instance and
 * backed up to a folder you choose. Notes appear as clean bubbles that can be
 * dragged around with a floaty spring feel, edited, tagged, pinned, copied,
 * searched and deleted.
 *
 * All real work (Memos process supervision, sync, backups) lives in the small
 * local Node core (`src/core`); this plugin only renders the UI and talks to
 * the core through `native.ts` (see portal.tsx for the mounting logic).
 */
import definePlugin from "@utils/types";
import managedStyle from "./styles.css?managed";
import { closeNotes, hideNotes, installDmListEntry, openNotes, uninstallDmListEntry } from "./portal";

export default definePlugin({
    name: "MemosNotes",
    description: "A private note chat backed by your local Memos: send notes as clean bubbles you can drag, edit, tag, pin and back up automatically.",
    authors: [{ name: "MemosNotes", id: BigInt(0) }],
    managedStyle,
    toolboxActions: {
        "Open Memos Notes": openNotes,
    },
    flux: {
        // Switching to any other channel puts the notes pane under it (hidden
        // but kept alive) instead of leaving it on top or destroying it.
        CHANNEL_SELECT() {
            hideNotes();
        },
    },
    start() {
        installDmListEntry();
    },
    stop() {
        closeNotes();
        uninstallDmListEntry();
    },
});
