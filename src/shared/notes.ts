/**
 * Pure chat/note helpers shared by the plugin UI and tests.
 */
import { checkContent, type Note } from "./protocol.ts";
import { extractTags } from "./tags.ts";

export interface NoteLike {
    id: string;
    content: string;
    tags: string[];
    pinned: boolean;
    createdAt: string;
    updatedAt: string;
}

/** Conversation order: oldest first (like a normal DM), newest at the bottom. */
export function sortConversation<T extends NoteLike>(notes: readonly T[]): T[] {
    return [...notes].sort((a, b) => {
        const ta = Date.parse(a.createdAt) || 0;
        const tb = Date.parse(b.createdAt) || 0;
        if (ta !== tb) return ta - tb;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
}

export function filterNotes<T extends NoteLike>(
    notes: readonly T[],
    opts: { query?: string; tag?: string },
): T[] {
    const q = (opts.query ?? "").trim().toLowerCase();
    const tag = (opts.tag ?? "").trim().toLowerCase();
    return notes.filter(n => {
        if (tag && !n.tags.some(t => t.toLowerCase() === tag)) return false;
        if (q && !n.content.toLowerCase().includes(q)) return false;
        return true;
    });
}

export function allTags(notes: readonly NoteLike[]): string[] {
    const set = new Set<string>();
    for (const n of notes) for (const t of n.tags) set.add(t);
    return [...set].sort((a, b) => a.localeCompare(b));
}

/** Apply an optimistic edit to a note (content and/or pinned). */
export function applyLocalEdit<T extends Note>(note: T, patch: { content?: string; pinned?: boolean }, now: string): T {
    const content = patch.content !== undefined ? patch.content : note.content;
    return {
        ...note,
        content,
        pinned: patch.pinned !== undefined ? patch.pinned : note.pinned,
        tags: patch.content !== undefined ? extractTags(content) : note.tags,
        updatedAt: now,
        syncState: "pending",
        error: undefined,
    };
}

export function validateComposer(raw: string): { ok: true; value: string } | { ok: false; error: string } {
    const res = checkContent(raw);
    if (!res.ok || res.value === undefined) return { ok: false, error: res.error ?? "Invalid note" };
    return { ok: true, value: res.value };
}

const MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
];

/** Discord-style message timestamp: "Today at 9:05 PM", "Yesterday at …", or "12/31/2025 11:59 PM". */
export function formatTime(iso: string, now: Date = new Date()): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const h24 = d.getHours();
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    const mm = String(d.getMinutes()).padStart(2, "0");
    const time = `${h12}:${mm} ${h24 < 12 ? "AM" : "PM"}`;
    const dayStart = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((dayStart(now) - dayStart(d)) / 86_400_000);
    if (days === 0) return `Today at ${time}`;
    if (days === 1) return `Yesterday at ${time}`;
    return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()} ${time}`;
}

/** Discord-style date divider label: "24 December 2026". */
export function formatDateDivider(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
