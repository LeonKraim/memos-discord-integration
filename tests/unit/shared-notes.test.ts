import { describe, expect, it } from "vitest";
import {
    allTags,
    applyLocalEdit,
    filterNotes,
    formatDateDivider,
    formatTime,
    sortConversation,
    validateComposer,
} from "../../src/shared/notes.ts";
import type { Note } from "../../src/shared/protocol.ts";

function note(partial: Partial<Note> & { id: string }): Note {
    return {
        content: "hello",
        tags: [],
        pinned: false,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        syncState: "synced",
        attachments: [],
        ...partial,
    };
}

describe("shared/notes sortConversation", () => {
    it("orders oldest first and breaks ties by id", () => {
        const b = note({ id: "b", createdAt: "2026-01-01T00:00:02.000Z" });
        const a = note({ id: "a", createdAt: "2026-01-01T00:00:02.000Z" });
        const c = note({ id: "c", createdAt: "2026-01-01T00:00:01.000Z" });
        expect(sortConversation([b, a, c]).map(n => n.id)).toEqual(["c", "a", "b"]);
    });

    it("does not mutate input and tolerates bad dates", () => {
        const input = [note({ id: "x", createdAt: "not-a-date" }), note({ id: "y", createdAt: "2026-01-01T00:00:00.000Z" })];
        const out = sortConversation(input);
        expect(out.map(n => n.id)).toEqual(["x", "y"]);
        expect(input[0].id).toBe("x");
    });
});

describe("shared/notes filterNotes", () => {
    const notes = [
        note({ id: "1", content: "Buy Milk #Errands", tags: ["Errands"] }),
        note({ id: "2", content: "Read book #idea", tags: ["idea"] }),
        note({ id: "3", content: "Milk tea recipe", tags: [] }),
    ];

    it("filters by query case-insensitively", () => {
        expect(filterNotes(notes, { query: "milk" }).map(n => n.id)).toEqual(["1", "3"]);
        expect(filterNotes(notes, { query: "  MILK " }).map(n => n.id)).toEqual(["1", "3"]);
    });

    it("filters by tag exactly and case-insensitively", () => {
        expect(filterNotes(notes, { tag: "errands" }).map(n => n.id)).toEqual(["1"]);
        expect(filterNotes(notes, { tag: "mil" })).toEqual([]);
    });

    it("ANDs query and tag", () => {
        expect(filterNotes(notes, { query: "tea", tag: "errands" })).toEqual([]);
        expect(filterNotes(notes, { query: "milk", tag: "errands" }).map(n => n.id)).toEqual(["1"]);
    });

    it("returns all for empty options", () => {
        expect(filterNotes(notes, {})).toHaveLength(3);
        expect(filterNotes(notes, { query: "", tag: "" })).toHaveLength(3);
    });
});

describe("shared/notes allTags", () => {
    it("collects unique tags sorted by locale", () => {
        const notes = [
            note({ id: "1", tags: ["zeta", "alpha"] }),
            note({ id: "2", tags: ["alpha", "Beta"] }),
        ];
        expect(allTags(notes)).toEqual(["alpha", "Beta", "zeta"].sort((a, b) => a.localeCompare(b)));
    });
});

describe("shared/notes applyLocalEdit", () => {
    it("updates content, recomputes tags, marks pending and clears error", () => {
        const original = note({ id: "1", content: "old", tags: ["old"], syncState: "error", error: "boom", updatedAt: "2026-01-01T00:00:00.000Z" });
        const next = applyLocalEdit(original, { content: "new #tag" }, "2026-02-02T00:00:00.000Z");
        expect(next.content).toBe("new #tag");
        expect(next.tags).toEqual(["tag"]);
        expect(next.syncState).toBe("pending");
        expect(next.error).toBeUndefined();
        expect(next.updatedAt).toBe("2026-02-02T00:00:00.000Z");
        expect(next.createdAt).toBe(original.createdAt);
        expect(original.content).toBe("old");
    });

    it("keeps tags when only pinning and preserves content", () => {
        const original = note({ id: "1", content: "keep #tag", tags: ["tag"] });
        const next = applyLocalEdit(original, { pinned: true }, "2026-02-02T00:00:00.000Z");
        expect(next.content).toBe("keep #tag");
        expect(next.tags).toEqual(["tag"]);
        expect(next.pinned).toBe(true);
        expect(next.syncState).toBe("pending");
    });
});

describe("shared/notes validateComposer", () => {
    it("matches checkContent semantics", () => {
        expect(validateComposer("  hi  ")).toEqual({ ok: true, value: "hi" });
        expect(validateComposer("   ")).toEqual({ ok: false, error: "Note cannot be empty" });
        const long = validateComposer("x".repeat(2001));
        expect(long.ok).toBe(false);
        expect(long.ok === false && long.error).toContain("Note is too long");
    });
});

describe("shared/notes formatTime", () => {
    const now = new Date(2026, 5, 15, 14, 30, 0);
    it("formats same-day times in Discord style", () => {
        expect(formatTime(new Date(2026, 5, 15, 9, 5, 0).toISOString(), now)).toBe("Today at 9:05 AM");
        expect(formatTime(new Date(2026, 5, 15, 0, 0, 0).toISOString(), now)).toBe("Today at 12:00 AM");
        expect(formatTime(new Date(2026, 5, 15, 12, 7, 0).toISOString(), now)).toBe("Today at 12:07 PM");
        expect(formatTime(new Date(2026, 5, 15, 23, 59, 0).toISOString(), now)).toBe("Today at 11:59 PM");
    });
    it("formats yesterday in Discord style", () => {
        const iso = new Date(2026, 5, 14, 21, 30, 0).toISOString();
        expect(formatTime(iso, now)).toBe("Yesterday at 9:30 PM");
    });
    it("formats older dates as M/D/YYYY h:mm AM/PM", () => {
        const iso = new Date(2025, 11, 31, 23, 59, 0).toISOString();
        expect(formatTime(iso, now)).toBe("12/31/2025 11:59 PM");
    });
    it("returns empty string for invalid dates", () => {
        expect(formatTime("nonsense", now)).toBe("");
    });
});

describe("shared/notes formatDateDivider", () => {
    it("formats day month year like Discord date dividers", () => {
        expect(formatDateDivider(new Date(2026, 11, 24, 10, 0).toISOString())).toBe("24 December 2026");
        expect(formatDateDivider(new Date(2026, 0, 1, 0, 0).toISOString())).toBe("1 January 2026");
        expect(formatDateDivider("nonsense")).toBe("");
    });
});
