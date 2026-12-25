import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StateDb, rowToNote, type NoteRow } from "../../src/core/state-db.ts";

let dir: string;
let dbPath: string;
let db: StateDb;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mn-statedb-"));
    dbPath = join(dir, "nested", "state.db");
    db = new StateDb(dbPath);
});

afterEach(() => {
    try { db.close(); } catch { /* ignore */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

function row(partial: Partial<NoteRow> & { id: string }): NoteRow {
    return {
        content: "hello",
        tags: [],
        pinned: false,
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
        sync_state: "pending",
        error: null,
        attachments: [],
        server_content: null,
        server_pinned: null,
        server_tags: null,
        synced_at: null,
        deleted: false,
        deleted_at: null,
        ...partial,
    };
}

describe("StateDb", () => {
    it("creates its parent directory and persists across reopen", () => {
        db.insertNote({
            id: "n1", content: "first #a", tags: ["a"], pinned: false,
            created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z", sync_state: "pending",
        });
        db.putNote(row({ id: "n1", content: "first #a edited", tags: ["a"], sync_state: "synced", server_content: "first #a edited", server_tags: ["a"], synced_at: "2026-01-01T00:00:05.000Z" }));
        db.setKv("k", "v");
        db.close();

        const again = new StateDb(dbPath);
        const r = again.getNoteRow("n1")!;
        expect(r.content).toBe("first #a edited");
        expect(r.sync_state).toBe("synced");
        expect(r.server_content).toBe("first #a edited");
        expect(r.server_tags).toEqual(["a"]);
        expect(r.synced_at).toBe("2026-01-01T00:00:05.000Z");
        expect(again.getKv("k")).toBe("v");
        again.close();
    });

    it("lists active notes oldest-first and hides deleted by default", () => {
        db.insertNote({ id: "b", content: "b", tags: [], pinned: false, created_at: "2026-01-02T00:00:00.000Z", updated_at: "2026-01-02T00:00:00.000Z", sync_state: "pending" });
        db.insertNote({ id: "a", content: "a", tags: [], pinned: false, created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z", sync_state: "pending" });
        db.insertNote({ id: "c", content: "c", tags: [], pinned: false, created_at: "2026-01-03T00:00:00.000Z", updated_at: "2026-01-03T00:00:00.000Z", sync_state: "pending" });
        db.putNote({ ...db.getNoteRow("b")!, deleted: true, deleted_at: "2026-01-04T00:00:00.000Z" });
        expect(db.listNoteRows().map(r => r.id)).toEqual(["a", "c"]);
        expect(db.listNoteRows(true).map(r => r.id)).toEqual(["a", "b", "c"]);
    });

    it("putNote updates every column and upsertRow inserts or replaces", () => {
        db.upsertRow(row({
            id: "u1", content: "remote", tags: ["t1"], pinned: true, sync_state: "synced",
            attachments: [{ name: "n", filename: "f.png", type: "image/png", size: 12 }],
            server_content: "remote", server_pinned: true, server_tags: ["t1"], synced_at: "2026-01-01T00:01:00.000Z",
        }));
        const r = db.getNoteRow("u1")!;
        expect(r.pinned).toBe(true);
        expect(r.server_pinned).toBe(true);
        expect(r.attachments).toEqual([{ name: "n", filename: "f.png", type: "image/png", size: 12 }]);

        db.upsertRow(row({ id: "u1", content: "changed", pinned: false, sync_state: "pending" }));
        const r2 = db.getNoteRow("u1")!;
        expect(r2.content).toBe("changed");
        expect(r2.server_content).toBeNull();
        expect(r2.server_pinned).toBeNull();
        expect(r2.server_tags).toBeNull();
        expect(r2.pinned).toBe(false);
        expect(db.listNoteRows(true)).toHaveLength(1);
    });

    it("hardDelete removes the row entirely", () => {
        db.upsertRow(row({ id: "x" }));
        db.hardDelete("x");
        expect(db.getNoteRow("x")).toBeNull();
    });

    it("kv get/set/delete and JSON helpers with corrupt fallback", () => {
        expect(db.getKv("none")).toBeNull();
        db.setKv("a", "1");
        expect(db.getKv("a")).toBe("1");
        db.setKv("a", "2");
        expect(db.getKv("a")).toBe("2");
        db.setKv("a", null);
        expect(db.getKv("a")).toBeNull();

        db.setJsonKv("obj", { x: 1 });
        expect(db.getJsonKv("obj", null)).toEqual({ x: 1 });
        expect(db.getJsonKv("missing", { d: true })).toEqual({ d: true });
        db.setKv("bad", "{not json");
        expect(db.getJsonKv("bad", "fallback")).toBe("fallback");
    });

    it("counts only non-deleted rows by sync state", () => {
        db.upsertRow(row({ id: "1", sync_state: "synced", server_content: "hello" }));
        db.upsertRow(row({ id: "2", sync_state: "pending" }));
        db.upsertRow(row({ id: "3", sync_state: "error", error: "fail" }));
        db.upsertRow(row({ id: "4", sync_state: "pending", deleted: true, deleted_at: "2026-01-01T00:00:00.000Z" }));
        expect(db.counts()).toEqual({ total: 3, pending: 1, error: 1 });
    });

    it("rowToNote maps snake_case and omits null errors", () => {
        const n = rowToNote(row({ id: "a", error: null, created_at: "c", updated_at: "u" }));
        expect(n).toEqual({
            id: "a", content: "hello", tags: [], pinned: false, createdAt: "c", updatedAt: "u",
            syncState: "pending", attachments: [],
        });
        expect("error" in n).toBe(false);
        expect(rowToNote(row({ id: "b", error: "oops", sync_state: "error" })).error).toBe("oops");
    });

    it("is idempotent on close", () => {
        db.close();
        expect(() => db.close()).not.toThrow();
    });
});
