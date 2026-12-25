/**
 * Local state database (notes cache + outbox + tombstones + small KV).
 * This is NOT the source of truth for synced notes: Memos owns those. The
 * state DB keeps the conversation instant/offline and remembers pending work.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Note, NoteAttachment, NoteSyncState } from "../shared/protocol.ts";

export type SyncState = NoteSyncState;

export interface NoteRow {
    id: string;
    content: string;
    tags: string[];
    pinned: boolean;
    created_at: string;
    updated_at: string;
    sync_state: SyncState;
    error: string | null;
    attachments: NoteAttachment[];
    /** Last content/pinned/tags known to be stored in Memos (null until first sync). */
    server_content: string | null;
    server_pinned: boolean | null;
    server_tags: string[] | null;
    synced_at: string | null;
    deleted: boolean;
    deleted_at: string | null;
}

interface RawRow {
    id: string;
    content: string;
    tags: string;
    pinned: number;
    created_at: string;
    updated_at: string;
    sync_state: string;
    error: string | null;
    attachments: string;
    server_content: string | null;
    server_pinned: number | null;
    server_tags: string | null;
    synced_at: string | null;
    deleted: number;
    deleted_at: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    tags TEXT NOT NULL DEFAULT '[]',
    pinned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    sync_state TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    attachments TEXT NOT NULL DEFAULT '[]',
    server_content TEXT,
    server_pinned INTEGER,
    server_tags TEXT,
    synced_at TEXT,
    deleted INTEGER NOT NULL DEFAULT 0,
    deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_notes_deleted ON notes(deleted);
CREATE TABLE IF NOT EXISTS kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
`;

function parseJsonArray<T>(raw: string | null, fallback: T[]): T[] {
    if (!raw) return fallback;
    try {
        const v = JSON.parse(raw);
        return Array.isArray(v) ? (v as T[]) : fallback;
    } catch {
        return fallback;
    }
}

function toBool(v: number | null): boolean | null {
    return v === null || v === undefined ? null : v !== 0;
}

function normalizeSyncState(v: string): SyncState {
    return v === "synced" || v === "error" ? v : "pending";
}

function rowFromRaw(r: RawRow): NoteRow {
    return {
        id: r.id,
        content: r.content,
        tags: parseJsonArray<string>(r.tags, []),
        pinned: r.pinned !== 0,
        created_at: r.created_at,
        updated_at: r.updated_at,
        sync_state: normalizeSyncState(r.sync_state),
        error: r.error ?? null,
        attachments: parseJsonArray<NoteAttachment>(r.attachments, []).filter(
            a => a && typeof a === "object" && typeof a.filename === "string",
        ),
        server_content: r.server_content ?? null,
        server_pinned: toBool(r.server_pinned),
        server_tags: r.server_tags === null ? null : parseJsonArray<string>(r.server_tags, []),
        synced_at: r.synced_at ?? null,
        deleted: r.deleted !== 0,
        deleted_at: r.deleted_at ?? null,
    };
}

export function rowToNote(r: NoteRow): Note {
    const note: Note = {
        id: r.id,
        content: r.content,
        tags: r.tags,
        pinned: r.pinned,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        syncState: r.sync_state,
        attachments: r.attachments,
    };
    if (r.error) note.error = r.error;
    return note;
}

export type NewNote = Pick<NoteRow, "id" | "content" | "tags" | "pinned" | "created_at" | "updated_at" | "sync_state"> & {
    attachments?: NoteAttachment[];
};

export class StateDb {
    readonly path: string;
    private readonly db: DatabaseSync;
    private closed = false;

    constructor(dbPath: string) {
        this.path = dbPath;
        mkdirSync(dirname(dbPath), { recursive: true });
        this.db = new DatabaseSync(dbPath);
        this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
        this.db.exec(SCHEMA);
    }

    close(): void {
        if (this.closed) return;
        this.closed = true;
        try {
            this.db.close();
        } catch { /* ignore */ }
    }

    listNoteRows(includeDeleted = false): NoteRow[] {
        const sql = includeDeleted
            ? "SELECT * FROM notes ORDER BY created_at ASC, id ASC"
            : "SELECT * FROM notes WHERE deleted = 0 ORDER BY created_at ASC, id ASC";
        return (this.db.prepare(sql).all() as unknown as RawRow[]).map(rowFromRaw);
    }

    getNoteRow(id: string): NoteRow | null {
        const r = this.db.prepare("SELECT * FROM notes WHERE id = ?").get(id) as unknown as RawRow | undefined;
        return r ? rowFromRaw(r) : null;
    }

    insertNote(n: NewNote): void {
        this.db
            .prepare(
                `INSERT INTO notes (id, content, tags, pinned, created_at, updated_at, sync_state, error, attachments)
                 VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
            )
            .run(
                n.id,
                n.content,
                JSON.stringify(n.tags),
                n.pinned ? 1 : 0,
                n.created_at,
                n.updated_at,
                n.sync_state,
                JSON.stringify(n.attachments ?? []),
            );
    }

    /** Persist a full note row (used by sync + edits). */
    putNote(r: NoteRow): void {
        this.db
            .prepare(
                `UPDATE notes SET content = ?, tags = ?, pinned = ?, created_at = ?, updated_at = ?, sync_state = ?,
                    error = ?, attachments = ?, server_content = ?, server_pinned = ?, server_tags = ?,
                    synced_at = ?, deleted = ?, deleted_at = ?
                 WHERE id = ?`,
            )
            .run(
                r.content,
                JSON.stringify(r.tags),
                r.pinned ? 1 : 0,
                r.created_at,
                r.updated_at,
                r.sync_state,
                r.error,
                JSON.stringify(r.attachments),
                r.server_content,
                r.server_pinned === null ? null : r.server_pinned ? 1 : 0,
                r.server_tags === null ? null : JSON.stringify(r.server_tags),
                r.synced_at,
                r.deleted ? 1 : 0,
                r.deleted_at,
                r.id,
            );
    }

    /** Insert a full note row, or replace an existing row with the same id. */
    upsertRow(r: NoteRow): void {
        this.db
            .prepare(
                `INSERT INTO notes (id, content, tags, pinned, created_at, updated_at, sync_state, error, attachments,
                    server_content, server_pinned, server_tags, synced_at, deleted, deleted_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(id) DO UPDATE SET
                    content = excluded.content, tags = excluded.tags, pinned = excluded.pinned,
                    created_at = excluded.created_at, updated_at = excluded.updated_at,
                    sync_state = excluded.sync_state, error = excluded.error, attachments = excluded.attachments,
                    server_content = excluded.server_content, server_pinned = excluded.server_pinned,
                    server_tags = excluded.server_tags, synced_at = excluded.synced_at,
                    deleted = excluded.deleted, deleted_at = excluded.deleted_at`,
            )
            .run(
                r.id,
                r.content,
                JSON.stringify(r.tags),
                r.pinned ? 1 : 0,
                r.created_at,
                r.updated_at,
                r.sync_state,
                r.error,
                JSON.stringify(r.attachments),
                r.server_content,
                r.server_pinned === null ? null : r.server_pinned ? 1 : 0,
                r.server_tags === null ? null : JSON.stringify(r.server_tags),
                r.synced_at,
                r.deleted ? 1 : 0,
                r.deleted_at,
            );
    }

    hardDelete(id: string): void {
        this.db.prepare("DELETE FROM notes WHERE id = ?").run(id);
    }

    getKv(key: string): string | null {
        const r = this.db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as unknown as { value: string } | undefined;
        return r ? r.value : null;
    }

    setKv(key: string, value: string | null): void {
        if (value === null) {
            this.db.prepare("DELETE FROM kv WHERE key = ?").run(key);
        } else {
            this.db
                .prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
                .run(key, value);
        }
    }

    getJsonKv<T>(key: string, fallback: T): T {
        const raw = this.getKv(key);
        if (raw === null) return fallback;
        try {
            return JSON.parse(raw) as T;
        } catch {
            return fallback;
        }
    }

    setJsonKv(key: string, value: unknown): void {
        this.setKv(key, JSON.stringify(value));
    }

    counts(): { total: number; pending: number; error: number } {
        const r = this.db
            .prepare(
                `SELECT
                    SUM(CASE WHEN deleted = 0 THEN 1 ELSE 0 END) AS total,
                    SUM(CASE WHEN deleted = 0 AND sync_state = 'pending' THEN 1 ELSE 0 END) AS pending,
                    SUM(CASE WHEN deleted = 0 AND sync_state = 'error' THEN 1 ELSE 0 END) AS error
                 FROM notes`,
            )
            .get() as unknown as { total: number | null; pending: number | null; error: number | null };
        return { total: Number(r.total ?? 0), pending: Number(r.pending ?? 0), error: Number(r.error ?? 0) };
    }
}
