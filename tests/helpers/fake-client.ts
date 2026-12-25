/**
 * In-memory fake of the core RPC surface for UI tests. It plugs into the real
 * `createCoreClient` through the native `call` seam so envelope handling is
 * exercised too.
 */
import { createCoreClient, type CoreClient, type FolderPicker } from "../../src/userplugins/memosNotes/client";
import type {
    BackupResult,
    CoreStatus,
    Note,
    NotePositions,
    PublicSettings,
    SaveSettingsInput,
} from "../../src/userplugins/memosNotes/types";
import { extractTags, randomNoteId, sortNotes } from "../../src/userplugins/memosNotes/util";

export const DEFAULT_SETTINGS: PublicSettings = {
    memosUrl: "http://127.0.0.1:5230",
    memosDataDir: "C:\\Users\\Test\\AppData\\Roaming\\MemosNotes\\memos-data",
    memosManage: true,
    memosBinary: "C:\\Users\\Test\\AppData\\Roaming\\MemosNotes\\memos\\memos.exe",
    username: "owner",
    patConfigured: true,
    backupDir: "",
    retention: 14,
    backupIntervalMinutes: 360,
    port: 5321,
    collapseAfterSeconds: 120,
};

export interface ConnectionOptions {
    online?: boolean;
    memosReachable?: boolean;
    memosVersion?: string;
    memosVersionOk?: boolean;
    memosError?: string;
    needsSetup?: boolean;
}

export interface FakeCoreOptions {
    settings?: Partial<PublicSettings>;
    notes?: Array<Partial<Note> & { content: string; id?: string }>;
    conn?: ConnectionOptions;
    pickFolder?: FolderPicker;
    logs?: string[];
    positions?: NotePositions;
}

interface Failure {
    code: string;
    message: string;
    remaining: number;
}

function clone<T>(v: T): T {
    if (v === undefined) return undefined as T;
    return JSON.parse(JSON.stringify(v)) as T;
}

export class FakeCore {
    online: boolean;
    memosReachable: boolean;
    memosVersion: string;
    memosVersionOk: boolean;
    memosError: string | undefined;
    needsSetup: boolean;
    settings: PublicSettings;
    notes = new Map<string, Note>();
    logs: string[];
    positions: NotePositions = {};
    calls: Array<{ method: string; params: unknown }> = [];
    savedPatches: SaveSettingsInput[] = [];
    pickFolder?: FolderPicker;
    backupResult: BackupResult | "ok" | "fail" = "ok";
    backupCount = 0;
    retryCount = 0;
    retryFailure: { code: string; message: string } | null = null;
    saveFailure: { code: string; message: string } | null = null;
    private failures = new Map<string, Failure>();
    private clock = Date.parse("2026-12-24T12:00:00.000Z");
    private backupSeq = 0;
    readonly client: CoreClient;

    constructor(opts: FakeCoreOptions = {}) {
        this.settings = { ...DEFAULT_SETTINGS, ...opts.settings };
        this.online = opts.conn?.online ?? true;
        this.memosReachable = opts.conn?.memosReachable ?? true;
        this.memosVersion = opts.conn?.memosVersion ?? "26.11.3";
        this.memosVersionOk = opts.conn?.memosVersionOk ?? true;
        this.memosError = opts.conn?.memosError;
        this.needsSetup = opts.conn?.needsSetup ?? false;
        this.logs = opts.logs ?? ["2026-12-24T12:00:00.000Z INFO Core started"];
        this.pickFolder = opts.pickFolder;
        if (opts.positions) this.positions = clone(opts.positions);
        for (const n of opts.notes ?? []) this.addNote(n);
        this.client = createCoreClient(
            async (method, params) => this.dispatch(method, params),
            this.pickFolder ? (title, defaultPath) => this.pickFolder!(title, defaultPath) : undefined,
        );
    }

    // ---------------------------------------------------------- controls

    setOnline(online: boolean): void {
        this.online = online;
    }

    failNext(method: string, error: { code: string; message: string }, times = 1): void {
        this.failures.set(method, { ...error, remaining: times });
    }

    clearFailure(method: string): void {
        this.failures.delete(method);
    }

    callsOf(method: string): unknown[] {
        return this.calls.filter(c => c.method === method).map(c => c.params);
    }

    private nextIso(): string {
        this.clock += 1000;
        return new Date(this.clock).toISOString();
    }

    addNote(input: Partial<Note> & { content: string; id?: string }): Note {
        const now = this.nextIso();
        const note: Note = {
            id: input.id ?? randomNoteId(),
            content: input.content,
            tags: input.tags ?? extractTags(input.content),
            pinned: input.pinned ?? false,
            createdAt: input.createdAt ?? now,
            updatedAt: input.updatedAt ?? input.createdAt ?? now,
            syncState: input.syncState ?? "synced",
            attachments: input.attachments ?? [],
        };
        if (input.error !== undefined) note.error = input.error;
        this.notes.set(note.id, note);
        return note;
    }

    /** Simulate the background sync finishing for all pending notes. */
    finishSync(): void {
        for (const n of this.notes.values()) {
            if (n.syncState !== "synced") {
                n.syncState = "synced";
                delete n.error;
            }
        }
    }

    markNote(id: string, patch: Partial<Note>): void {
        const n = this.notes.get(id);
        if (n) Object.assign(n, patch);
    }

    externalAdd(input: Partial<Note> & { content: string; id?: string }): Note {
        return this.addNote({ syncState: "synced", ...input });
    }

    // ---------------------------------------------------------- dispatch

    private ok<T>(result: T): { ok: true; result: T } {
        return { ok: true, result: clone(result) };
    }

    private err(code: string, message: string): { ok: false; error: { code: string; message: string } } {
        return { ok: false, error: { code, message } };
    }

    private activeNotes(): Note[] {
        return sortNotes([...this.notes.values()]);
    }

    private statusObject(): CoreStatus {
        const active = this.activeNotes();
        return {
            ok: true,
            app: "MemosNotes",
            coreVersion: "1.0.0",
            time: new Date(this.clock).toISOString(),
            memos: {
                configured: this.settings.patConfigured || this.needsSetup,
                reachable: this.memosReachable,
                managed: this.settings.memosManage,
                running: this.memosReachable,
                version: this.memosReachable ? this.memosVersion : undefined,
                versionOk: this.memosReachable ? this.memosVersionOk : undefined,
                needsSetup: this.needsSetup,
                error: this.memosError,
            },
            backup: {
                configured: Boolean(this.settings.backupDir),
                dir: this.settings.backupDir,
                snapshots: this.settings.backupDir ? 3 : 0,
                retention: this.settings.retention,
                intervalMinutes: this.settings.backupIntervalMinutes,
            },
            notes: {
                total: active.length,
                pending: active.filter(n => n.syncState === "pending").length,
                error: active.filter(n => n.syncState === "error").length,
            },
        };
    }

    dispatch(method: string, params: unknown): { ok: boolean; result?: unknown; error?: { code: string; message: string } } {
        this.calls.push({ method, params: clone(params) });
        if (!this.online) {
            return this.err("core_offline", "Memos Notes core is not running");
        }
        const failure = this.failures.get(method);
        if (failure && failure.remaining > 0) {
            failure.remaining -= 1;
            return this.err(failure.code, failure.message);
        }
        const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
        switch (method) {
            case "health":
                return this.ok({ ok: true, app: "MemosNotes", coreVersion: "1.0.0" });
            case "status":
                return this.ok(this.statusObject());
            case "listNotes": {
                const all = this.activeNotes();
                return this.ok({ notes: all });
            }
            case "createNote": {
                const content = typeof p.content === "string" ? p.content : "";
                if (!content.trim()) return this.err("invalid_input", "Note cannot be empty");
                if (typeof p.clientId === "string" && this.notes.has(p.clientId)) {
                    return this.ok({ note: this.notes.get(p.clientId) });
                }
                const now = this.nextIso();
                const note: Note = {
                    id: typeof p.clientId === "string" && p.clientId ? p.clientId : randomNoteId(),
                    content: content.trim(),
                    tags: extractTags(content.trim()),
                    pinned: false,
                    createdAt: now,
                    updatedAt: now,
                    syncState: "pending",
                    attachments: [],
                };
                this.notes.set(note.id, note);
                return this.ok({ note });
            }
            case "updateNote": {
                const id = typeof p.id === "string" ? p.id : "";
                const note = this.notes.get(id);
                if (!note) return this.err("not_found", "Note not found");
                if (p.content !== undefined) {
                    if (typeof p.content !== "string" || !p.content.trim()) {
                        return this.err("invalid_input", "Note cannot be empty");
                    }
                    note.content = p.content.trim();
                    note.tags = extractTags(note.content);
                }
                if (p.pinned !== undefined) {
                    if (typeof p.pinned !== "boolean") return this.err("invalid_input", "pinned must be true or false");
                    note.pinned = p.pinned;
                }
                note.updatedAt = this.nextIso();
                note.syncState = "pending";
                delete note.error;
                return this.ok({ note });
            }
            case "deleteNote": {
                const id = typeof p.id === "string" ? p.id : "";
                if (!this.notes.has(id)) return this.err("not_found", "Note not found");
                this.notes.delete(id);
                return this.ok({ ok: true, id });
            }
            case "retrySync": {
                this.retryCount += 1;
                if (this.retryFailure) return this.err(this.retryFailure.code, this.retryFailure.message);
                return this.ok({ ok: true });
            }
            case "backupNow": {
                this.backupCount += 1;
                const startedAt = new Date(this.clock).toISOString();
                if (this.backupResult === "fail") {
                    return this.ok({ ok: false, error: "Disk is full", startedAt, finishedAt: startedAt } satisfies BackupResult);
                }
                if (this.backupResult !== "ok") return this.ok(this.backupResult);
                const now = new Date();
                const stamp =
                    `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, "0")}${String(now.getUTCDate()).padStart(2, "0")}-` +
                    `${String(now.getUTCHours()).padStart(2, "0")}${String(now.getUTCMinutes()).padStart(2, "0")}${String(now.getUTCSeconds()).padStart(2, "0")}`;
                this.backupSeq += 1;
                const result: BackupResult = {
                    ok: true,
                    snapshot: `backup-${stamp}${this.backupSeq > 1 ? `-${this.backupSeq}` : ""}`,
                    dbSha256: "a".repeat(64),
                    bytes: 159744,
                    memoCount: this.notes.size,
                    attachmentCount: 0,
                    attachmentBytes: 0,
                    pruned: [],
                    startedAt,
                    finishedAt: startedAt,
                };
                return this.ok(result);
            }
            case "getSettings":
                return this.ok({ settings: this.settings });
            case "saveSettings": {
                if (this.saveFailure) return this.err(this.saveFailure.code, this.saveFailure.message);
                const patch = clone(p) as SaveSettingsInput;
                this.savedPatches.push(patch);
                if (patch.username !== undefined && patch.username !== this.settings.username && this.settings.patConfigured) {
                    return this.err("invalid_input", "Username can only be changed before the Memos account is created");
                }
                const next: PublicSettings = { ...this.settings };
                if (patch.memosUrl !== undefined) next.memosUrl = patch.memosUrl;
                if (patch.memosDataDir !== undefined) next.memosDataDir = patch.memosDataDir;
                if (patch.memosManage !== undefined) next.memosManage = patch.memosManage;
                if (patch.memosBinary !== undefined) next.memosBinary = patch.memosBinary;
                if (patch.username !== undefined) next.username = patch.username;
                if (patch.backupDir !== undefined) next.backupDir = patch.backupDir;
                if (patch.retention !== undefined) {
                    if (!Number.isInteger(patch.retention) || patch.retention < 1 || patch.retention > 100) {
                        return this.err("invalid_input", "retention must be between 1 and 100");
                    }
                    next.retention = patch.retention;
                }
                if (patch.backupIntervalMinutes !== undefined) {
                    if (!Number.isInteger(patch.backupIntervalMinutes) || patch.backupIntervalMinutes < 5 || patch.backupIntervalMinutes > 10080) {
                        return this.err("invalid_input", "backupIntervalMinutes must be between 5 and 10080");
                    }
                    next.backupIntervalMinutes = patch.backupIntervalMinutes;
                }
                if (patch.collapseAfterSeconds !== undefined) {
                    if (!Number.isInteger(patch.collapseAfterSeconds) || patch.collapseAfterSeconds < 15 || patch.collapseAfterSeconds > 3600) {
                        return this.err("invalid_input", "collapseAfterSeconds must be between 15 and 3600");
                    }
                    next.collapseAfterSeconds = patch.collapseAfterSeconds;
                }
                if (patch.pat !== undefined) next.patConfigured = patch.pat.length > 0;
                this.settings = next;
                return this.ok({ settings: next });
            }
            case "tailLogs": {
                const lines = typeof p.lines === "number" ? p.lines : 100;
                return this.ok({ lines: this.logs.slice(-lines) });
            }
            case "getNotePositions":
                return this.ok({ positions: this.positions });
            case "saveNotePositions": {
                const raw = p.positions;
                if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
                    return this.err("invalid_input", "positions must be an object");
                }
                const next: NotePositions = {};
                for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
                    const pos = val as Record<string, unknown> | null;
                    if (!pos || typeof pos !== "object" || typeof pos.x !== "number" || typeof pos.y !== "number" || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
                        return this.err("invalid_input", "positions must have finite x and y");
                    }
                    next[key] = { x: Math.round(pos.x), y: Math.round(pos.y) };
                }
                this.positions = next;
                return this.ok({ ok: true, positions: next });
            }
            default:
                return this.err("invalid_input", `Unknown method: ${method}`);
        }
    }
}

export function makeFakeCore(opts: FakeCoreOptions = {}): FakeCore {
    return new FakeCore(opts);
}
