/**
 * In-memory fake of the core RPC surface for UI tests. It plugs into the real
 * `createCoreClient` through the native `call` seam so envelope handling is
 * exercised too.
 */
import { createCoreClient, type CoreClient, type FolderPicker } from "../../src/userplugins/memosNotes/client";
import {
    MAX_ATTACHMENTS_PER_NOTE,
    MAX_ATTACHMENT_BYTES,
    MAX_UPLOAD_CHUNK_BYTES,
    guessMimeType,
    sanitizeAttachmentFilename,
} from "../../src/shared/protocol";
import type {
    BackupResult,
    CoreStatus,
    Note,
    NoteAttachment,
    NotePositions,
    PublicSettings,
    SaveSettingsInput,
} from "../../src/userplugins/memosNotes/types";
import { extractTags, randomNoteId, sortNotes } from "../../src/userplugins/memosNotes/util";

interface UploadRecord {
    uploadId: string;
    filename: string;
    type: string;
    size: number;
    chunks: Uint8Array[];
    bytes: Uint8Array;
    finished: boolean;
}

interface ServerAttachmentRecord {
    filename: string;
    type: string;
    bytes: Uint8Array;
}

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
    uploads = new Map<string, UploadRecord>();
    serverAttachments = new Map<string, ServerAttachmentRecord>();
    remoteImages = new Map<string, { filename: string; type: string; bytes: Uint8Array }>();
    private uploadSeq = 0;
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
            if (n.syncState === "synced") continue;
            n.attachments = n.attachments.map(a => {
                if (!a.name.startsWith("local/")) return a;
                const uploadId = a.name.slice("local/".length);
                const up = this.uploads.get(uploadId);
                const serverUid = `srv-${uploadId}`;
                if (up) {
                    this.serverAttachments.set(serverUid, {
                        filename: up.filename,
                        type: up.type || guessMimeType(up.filename, "application/octet-stream"),
                        bytes: up.bytes,
                    });
                }
                return { ...a, name: `attachments/${serverUid}` };
            });
            n.syncState = "synced";
            delete n.error;
        }
    }

    markNote(id: string, patch: Partial<Note>): void {
        const n = this.notes.get(id);
        if (n) Object.assign(n, patch);
    }

    /** Register a finished local upload ready to be attached (test helper). */
    addUploadedAttachment(filename: string, type: string, bytes: Uint8Array | string | number[]): { uploadId: string; attachment: NoteAttachment } {
        const uploadId = `up-${++this.uploadSeq}`;
        const data = typeof bytes === "string"
            ? new Uint8Array([...bytes].map(c => c.charCodeAt(0)))
            : bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        const mime = type || guessMimeType(filename, "application/octet-stream");
        const name = sanitizeAttachmentFilename(filename);
        this.uploads.set(uploadId, {
            uploadId,
            filename: name,
            type: mime,
            size: data.length,
            chunks: [],
            bytes: data,
            finished: true,
        });
        return { uploadId, attachment: { name: `local/${uploadId}`, filename: name, type: mime, size: data.length } };
    }

    /** Register a server-side attachment under attachments/<uid> (test helper). */
    addServerAttachment(uid: string, filename: string, type: string, bytes: Uint8Array | string | number[]): void {
        const data = typeof bytes === "string"
            ? new Uint8Array([...bytes].map(c => c.charCodeAt(0)))
            : bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        this.serverAttachments.set(uid, { filename, type, bytes: data });
    }

    /** Register a remote image URL served by the core's fetchRemoteImage RPC (test helper). */
    addRemoteImage(url: string, filename: string, type: string, bytes: Uint8Array | string | number[]): void {
        const data = typeof bytes === "string"
            ? new Uint8Array([...bytes].map(c => c.charCodeAt(0)))
            : bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
        this.remoteImages.set(url, { filename, type, bytes: data });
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
                if (p.attachments !== undefined && !Array.isArray(p.attachments)) {
                    return this.err("invalid_input", "attachments must be an array");
                }
                const uploadIds = Array.isArray(p.attachments)
                    ? p.attachments.filter((x): x is string => typeof x === "string")
                    : [];
                if (uploadIds.length !== (Array.isArray(p.attachments) ? p.attachments.length : 0)) {
                    return this.err("invalid_input", "Invalid attachment upload id");
                }
                if (uploadIds.length > MAX_ATTACHMENTS_PER_NOTE) {
                    return this.err("invalid_input", `Too many attachments (max ${MAX_ATTACHMENTS_PER_NOTE})`);
                }
                if (!content.trim() && uploadIds.length === 0) return this.err("invalid_input", "Note cannot be empty");
                if (typeof p.clientId === "string" && this.notes.has(p.clientId)) {
                    return this.ok({ note: this.notes.get(p.clientId) });
                }
                const claimed = new Set<string>();
                for (const n of this.notes.values()) {
                    for (const a of n.attachments) {
                        if (a.name.startsWith("local/")) claimed.add(a.name.slice("local/".length));
                    }
                }
                const attachments: NoteAttachment[] = [];
                for (const id of uploadIds) {
                    const up = this.uploads.get(id);
                    if (!up || !up.finished) return this.err("invalid_input", "Attachment upload was not found (upload it first)");
                    if (claimed.has(id)) return this.err("invalid_input", "Attachment is already attached to another note");
                    attachments.push({
                        name: `local/${id}`,
                        filename: up.filename,
                        type: up.type || guessMimeType(up.filename, "application/octet-stream"),
                        size: up.bytes.length,
                    });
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
                    attachments,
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
            case "beginAttachment": {
                if (typeof p.filename !== "string" || !p.filename.trim()) {
                    return this.err("invalid_input", "filename must be a string");
                }
                let size = 0;
                if (p.size !== undefined) {
                    if (typeof p.size !== "number" || !Number.isFinite(p.size) || p.size < 0) {
                        return this.err("invalid_input", "size must be a non-negative number");
                    }
                    if (p.size > MAX_ATTACHMENT_BYTES) return this.err("invalid_input", "File is too large (max 10 MB)");
                    size = Math.floor(p.size);
                }
                const uploadId = `up-${++this.uploadSeq}`;
                const filename = sanitizeAttachmentFilename(p.filename);
                const type = typeof p.type === "string" ? p.type.trim().toLowerCase() : "";
                this.uploads.set(uploadId, { uploadId, filename, type, size, chunks: [], bytes: new Uint8Array(0), finished: false });
                return this.ok({
                    uploadId,
                    attachment: { name: `local/${uploadId}`, filename, type, size },
                });
            }
            case "appendAttachment": {
                const uploadId = typeof p.uploadId === "string" ? p.uploadId : "";
                const up = this.uploads.get(uploadId);
                if (!up) return this.err("not_found", "Upload not found");
                if (up.finished) return this.err("invalid_input", "Upload is already finished");
                if (typeof p.data !== "string") return this.err("invalid_input", "data must be base64 text");
                const chunk = Buffer.from(p.data, "base64");
                if (chunk.length > MAX_UPLOAD_CHUNK_BYTES) return this.err("invalid_input", "File chunk is too large");
                const received = up.chunks.reduce((n, c) => n + c.length, 0) + chunk.length;
                const limit = up.size > 0 && up.size <= MAX_ATTACHMENT_BYTES ? up.size : MAX_ATTACHMENT_BYTES;
                if (received > MAX_ATTACHMENT_BYTES) return this.err("invalid_input", "File is too large (max 10 MB)");
                if (received > limit) return this.err("invalid_input", "File is larger than its declared size");
                up.chunks.push(new Uint8Array(chunk));
                return this.ok({ uploadId, received, size: up.size || received });
            }
            case "finishAttachment": {
                const uploadId = typeof p.uploadId === "string" ? p.uploadId : "";
                const up = this.uploads.get(uploadId);
                if (!up) return this.err("not_found", "Upload not found");
                if (!up.finished) {
                    const total = up.chunks.reduce((n, c) => n + c.length, 0);
                    const merged = new Uint8Array(total);
                    let off = 0;
                    for (const c of up.chunks) { merged.set(c, off); off += c.length; }
                    up.bytes = merged;
                    up.size = total;
                    up.finished = true;
                }
                return this.ok({
                    attachment: {
                        name: `local/${uploadId}`,
                        filename: up.filename,
                        type: up.type || guessMimeType(up.filename, "application/octet-stream"),
                        size: up.bytes.length,
                    },
                });
            }
            case "cancelAttachment": {
                const uploadId = typeof p.uploadId === "string" ? p.uploadId : "";
                if (!this.uploads.has(uploadId)) return this.err("not_found", "Upload not found");
                this.uploads.delete(uploadId);
                return this.ok({ ok: true });
            }
            case "getAttachment": {
                const name = typeof p.name === "string" ? p.name : "";
                if (name.startsWith("local/")) {
                    const uploadId = name.slice("local/".length);
                    const up = this.uploads.get(uploadId);
                    if (!up || !up.finished) return this.err("not_found", "Attachment not found");
                    return this.ok({
                        attachment: {
                            name,
                            filename: up.filename,
                            type: up.type || guessMimeType(up.filename, "application/octet-stream"),
                            size: up.bytes.length,
                            content: Buffer.from(up.bytes).toString("base64"),
                        },
                    });
                }
                if (name.startsWith("attachments/")) {
                    const uid = name.slice("attachments/".length);
                    const rec = this.serverAttachments.get(uid);
                    if (!rec) return this.err("not_found", "Attachment not found");
                    return this.ok({
                        attachment: {
                            name,
                            filename: rec.filename,
                            type: rec.type || guessMimeType(rec.filename, "application/octet-stream"),
                            size: rec.bytes.length,
                            content: Buffer.from(rec.bytes).toString("base64"),
                        },
                    });
                }
                return this.err("invalid_input", "Invalid attachment name");
            }
            case "fetchRemoteImage": {
                const url = typeof p.url === "string" ? p.url : "";
                if (!url) return this.err("invalid_input", "Image URL is required");
                const rec = this.remoteImages.get(url);
                if (!rec) return this.err("internal", "Couldn't load that image from the link");
                return this.ok({
                    image: {
                        filename: rec.filename,
                        type: rec.type,
                        size: rec.bytes.length,
                        content: Buffer.from(rec.bytes).toString("base64"),
                    },
                });
            }
            case "replaceAttachment": {
                const name = typeof p.name === "string" ? p.name : "";
                const uploadId = typeof p.uploadId === "string" ? p.uploadId : "";
                const source = this.uploads.get(uploadId);
                if (!source || !source.finished) return this.err("not_found", "Upload not found");
                if (source.bytes.length === 0) return this.err("invalid_input", "Attachment is empty");
                const sourceType = (source.type || guessMimeType(source.filename, "")).toLowerCase();
                if (!sourceType.startsWith("image/")) {
                    return this.err("invalid_input", "Only images can be replaced in place");
                }
                let note: Note | undefined;
                for (const n of this.notes.values()) {
                    if (n.attachments.some(a => a.name === name)) {
                        note = n;
                        break;
                    }
                }
                if (!note) return this.err("not_found", "Attachment not found");
                if (name.startsWith("local/")) {
                    const targetUploadId = name.slice("local/".length);
                    if (targetUploadId === uploadId) return this.err("invalid_input", "Replacement upload must be new");
                    const target = this.uploads.get(targetUploadId);
                    if (!target || !target.finished) return this.err("not_found", "Attachment not found");
                    target.filename = source.filename;
                    target.type = sourceType;
                    target.bytes = source.bytes;
                    target.size = source.bytes.length;
                    this.uploads.delete(uploadId);
                    const attachment: NoteAttachment = {
                        name,
                        filename: target.filename,
                        type: target.type,
                        size: target.bytes.length,
                    };
                    note.attachments = note.attachments.map(a => (a.name === name ? attachment : a));
                    return this.ok({ attachment, note });
                }
                if (name.startsWith("attachments/")) {
                    const uid = name.slice("attachments/".length);
                    const target = this.serverAttachments.get(uid);
                    if (!target) return this.err("not_found", "Attachment not found");
                    target.filename = source.filename;
                    target.type = sourceType;
                    target.bytes = source.bytes;
                    this.uploads.delete(uploadId);
                    const attachment: NoteAttachment = {
                        name,
                        filename: target.filename,
                        type: target.type,
                        size: target.bytes.length,
                    };
                    note.attachments = note.attachments.map(a => (a.name === name ? attachment : a));
                    return this.ok({ attachment, note });
                }
                return this.err("invalid_input", "Invalid attachment name");
            }
            default:
                return this.err("invalid_input", `Unknown method: ${method}`);
        }
    }
}

export function makeFakeCore(opts: FakeCoreOptions = {}): FakeCore {
    return new FakeCore(opts);
}
