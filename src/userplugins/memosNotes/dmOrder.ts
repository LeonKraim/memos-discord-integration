/**
 * Recency model for the Memos Notes DM row. Discord sorts the Direct Messages
 * list by each conversation's last message, newest first, so the notes row
 * follows the same rule: the newest note counts as the last message in the
 * notes conversation. Sending a message in any other conversation makes that
 * row newer, so the notes row sinks below it like any normal DM.
 */

export interface ActivityNote {
    createdAt?: string;
    updatedAt?: string;
}

let notesActivityMs = 0;
const listeners = new Set<() => void>();

function parseMs(iso: string | undefined): number {
    if (!iso) return 0;
    const t = Date.parse(iso);
    return Number.isFinite(t) ? t : 0;
}

/** Time of the newest note, in epoch ms (0 when there are no notes). */
export function computeNotesActivityMs(notes: ReadonlyArray<ActivityNote>): number {
    let max = 0;
    for (const n of notes) {
        const created = parseMs(n.createdAt);
        const t = created > 0 ? created : parseMs(n.updatedAt);
        if (t > max) max = t;
    }
    return max;
}

/** Current activity timestamp of the notes conversation (0 = no notes yet). */
export function getNotesActivityMs(): number {
    return notesActivityMs;
}

/** Update the notes conversation activity from the current note list. */
export function syncNotesActivity(notes: ReadonlyArray<ActivityNote>): void {
    const next = computeNotesActivityMs(notes);
    if (next === notesActivityMs) return;
    notesActivityMs = next;
    for (const fn of [...listeners]) {
        try {
            fn();
        } catch {
            // A listener failing must not break note syncing.
        }
    }
}

export function subscribeNotesActivity(fn: () => void): () => void {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
}

/** Convert a Discord snowflake id to its creation time in epoch ms. */
export function snowflakeToMs(id: string | null | undefined): number {
    if (!id || !/^\d{17,20}$/.test(id)) return 0;
    try {
        return Number(BigInt(id) >> 22n) + 1420070400000;
    } catch {
        return 0;
    }
}

export function resetNotesActivityForTests(): void {
    notesActivityMs = 0;
}
