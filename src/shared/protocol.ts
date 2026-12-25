/**
 * Shared protocol types and validation for Memos Notes.
 * Used by the local core service, the Vencord plugin, and the tests.
 */

export const APP_NAME = "MemosNotes";
export const CORE_VERSION = "1.0.0";
export const DEFAULT_CORE_PORT = 5321;
export const MEMOS_DEFAULT_URL = "http://127.0.0.1:5230";
export const MAX_NOTE_CHARS = 2000;
export const MAX_NOTE_BYTES = 8000;
export const UID_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,34}[a-zA-Z0-9])?$/;
/** Largest single attachment (Discord's free upload limit). */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_NOTE = 10;
/** Decoded bytes carried by one base64 appendAttachment chunk (fits under MAX_RPC_BODY_BYTES). */
export const MAX_UPLOAD_CHUNK_BYTES = 44 * 1024;
export const MAX_ATTACHMENT_FILENAME = 200;
export const MAX_ATTACHMENT_TYPE = 100;
/** Finished-but-unused staged uploads are pruned after this age. */
export const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

/** Attachments that live only in the core's upload store until the note syncs to Memos. */
export const LOCAL_ATTACHMENT_PREFIX = "local/";
export const SERVER_ATTACHMENT_PREFIX = "attachments/";

export function localAttachmentName(uploadId: string): string {
    return LOCAL_ATTACHMENT_PREFIX + uploadId;
}

export function isLocalAttachmentName(name: unknown): boolean {
    return typeof name === "string" && name.length > LOCAL_ATTACHMENT_PREFIX.length && name.startsWith(LOCAL_ATTACHMENT_PREFIX);
}

export type NoteSyncState = "synced" | "pending" | "error";

export interface NoteAttachment {
    name: string;
    filename: string;
    type: string;
    size: number;
}

export interface BeginAttachmentInput {
    filename: string;
    type?: string;
    size?: number;
}

export interface BeginAttachmentResult {
    uploadId: string;
    attachment: NoteAttachment;
}

export interface AppendAttachmentInput {
    uploadId: string;
    /** Base64 of one chunk, at most MAX_UPLOAD_CHUNK_BYTES decoded bytes. */
    data: string;
}

export interface UploadProgress {
    uploadId: string;
    received: number;
    size: number;
}

export interface FinishAttachmentInput {
    uploadId: string;
}

export interface CancelAttachmentInput {
    uploadId: string;
}

export interface GetAttachmentInput {
    name: string;
}

/** Attachment bytes encoded as base64 for the renderer. */
export interface AttachmentData {
    name: string;
    filename: string;
    type: string;
    size: number;
    content: string;
}

/** Bytes of an image downloaded by the core for markup editing (no CORS). */
export interface RemoteImageData {
    filename: string;
    type: string;
    size: number;
    content: string;
}

export interface FetchRemoteImageInput {
    url: string;
}

export interface ReplaceAttachmentInput {
    /** Attachment name (attachments/<uid> or local/<uploadId>) to replace in place. */
    name: string;
    /** Finished staged upload holding the replacement bytes. */
    uploadId: string;
}

export interface Note {
    id: string;
    content: string;
    tags: string[];
    pinned: boolean;
    createdAt: string;
    updatedAt: string;
    syncState: NoteSyncState;
    error?: string;
    attachments: NoteAttachment[];
}

export interface MemosStatus {
    configured: boolean;
    reachable: boolean;
    managed: boolean;
    running: boolean;
    version?: string;
    versionOk?: boolean;
    needsSetup?: boolean;
    error?: string;
}

export interface BackupStatus {
    configured: boolean;
    dir: string;
    lastRunAt?: string;
    lastOk?: boolean;
    lastError?: string;
    lastSnapshot?: string;
    snapshots: number;
    retention: number;
    intervalMinutes: number;
}

export interface CoreStatus {
    ok: true;
    app: string;
    coreVersion: string;
    time: string;
    memos: MemosStatus;
    backup: BackupStatus;
    notes: { total: number; pending: number; error: number };
}

export interface PublicSettings {
    memosUrl: string;
    memosDataDir: string;
    memosManage: boolean;
    memosBinary: string;
    username: string;
    patConfigured: boolean;
    backupDir: string;
    retention: number;
    backupIntervalMinutes: number;
    port: number;
    collapseAfterSeconds: number;
}

export interface SaveSettingsInput {
    memosUrl?: string;
    memosDataDir?: string;
    memosManage?: boolean;
    memosBinary?: string;
    username?: string;
    /** Write-only. Empty string clears the PAT. Omit to keep existing. */
    pat?: string;
    backupDir?: string;
    retention?: number;
    backupIntervalMinutes?: number;
    collapseAfterSeconds?: number;
}

export interface BackupResult {
    ok: boolean;
    snapshot?: string;
    dbSha256?: string;
    bytes?: number;
    memoCount?: number;
    attachmentCount?: number;
    attachmentBytes?: number;
    pruned?: string[];
    error?: string;
    startedAt: string;
    finishedAt: string;
}

export interface TailLogsInput {
    lines?: number;
}

export interface RpcRequest {
    method: CoreMethod;
    params?: unknown;
}

export type RpcErrorCode = "invalid_input" | "not_found" | "unauthorized" | "internal" | "memos_unavailable";

export type RpcResponse<T = unknown> =
    | { ok: true; result: T }
    | { ok: false; error: { code: RpcErrorCode; message: string } };

export const MAX_RPC_BODY_BYTES = 64 * 1024;

export type ResultOf<M extends CoreMethod> =
    M extends "health" ? HealthBody
    : M extends "status" ? CoreStatus
    : M extends "listNotes" ? { notes: Note[] }
    : M extends "createNote" ? { note: Note }
    : M extends "updateNote" ? { note: Note }
    : M extends "deleteNote" ? { ok: true; id: string }
    : M extends "backupNow" ? BackupResult
    : M extends "getSettings" ? { settings: PublicSettings }
    : M extends "saveSettings" ? { settings: PublicSettings }
    : M extends "tailLogs" ? LogTail
    : M extends "retrySync" ? { ok: true }
    : M extends "getNotePositions" ? { positions: NotePositions }
    : M extends "saveNotePositions" ? { ok: true; positions: NotePositions }
    : M extends "beginAttachment" ? BeginAttachmentResult
    : M extends "appendAttachment" ? UploadProgress
    : M extends "finishAttachment" ? { attachment: NoteAttachment }
    : M extends "cancelAttachment" ? { ok: true }
    : M extends "getAttachment" ? { attachment: AttachmentData }
    : M extends "fetchRemoteImage" ? { image: RemoteImageData }
    : M extends "replaceAttachment" ? { attachment: NoteAttachment; note: Note }
    : never;

export interface ListNotesInput {
    query?: string;
    tag?: string;
}

export interface CreateNoteInput {
    content: string;
    clientId?: string;
    /** Upload ids returned by beginAttachment/finishAttachment, attached in order. */
    attachments?: string[];
}

export interface UpdateNoteInput {
    id: string;
    content?: string;
    pinned?: boolean;
}

export interface DeleteNoteInput {
    id: string;
}

export type SaveSettingsResult = { settings: PublicSettings };

export interface LogTail {
    lines: string[];
}

export interface ApiErrorBody {
    error: { code: string; message: string };
}

export interface HealthBody {
    ok: true;
    app: string;
    coreVersion: string;
}

export interface NotePosition {
    x: number;
    y: number;
}

export type NotePositions = Record<string, NotePosition>;

export interface SaveNotePositionsInput {
    positions: NotePositions;
}

export type CoreMethod =
    | "health"
    | "status"
    | "listNotes"
    | "createNote"
    | "updateNote"
    | "deleteNote"
    | "backupNow"
    | "getSettings"
    | "saveSettings"
    | "tailLogs"
    | "retrySync"
    | "getNotePositions"
    | "saveNotePositions"
    | "beginAttachment"
    | "appendAttachment"
    | "finishAttachment"
    | "cancelAttachment"
    | "getAttachment"
    | "fetchRemoteImage"
    | "replaceAttachment";

export const CORE_METHODS: readonly CoreMethod[] = [
    "health", "status", "listNotes", "createNote", "updateNote", "deleteNote",
    "backupNow", "getSettings", "saveSettings", "tailLogs", "retrySync",
    "getNotePositions", "saveNotePositions",
    "beginAttachment", "appendAttachment", "finishAttachment", "cancelAttachment", "getAttachment",
    "fetchRemoteImage", "replaceAttachment",
] as const;

/** Bounds shared by core validation and the UI. */
export const LIMITS = {
    maxChars: MAX_NOTE_CHARS,
    maxBytes: MAX_NOTE_BYTES,
    maxQuery: 200,
    maxTag: 64,
    maxPat: 512,
    maxPath: 1024,
    minRetention: 1,
    maxRetention: 100,
    minIntervalMinutes: 5,
    maxIntervalMinutes: 60 * 24 * 7,
    minCollapseSeconds: 15,
    maxCollapseSeconds: 3600,
    maxLogLines: 500,
    maxPositions: 5000,
} as const;

export interface ContentCheck {
    ok: boolean;
    value?: string;
    error?: string;
}

const encoder = new TextEncoder();

export function utf8Bytes(s: string): number {
    return encoder.encode(s).length;
}

/**
 * Normalize and validate note content.
 * Keeps text verbatim apart from trimming outer whitespace and removing NUL.
 */
export function checkContent(raw: unknown, opts: { allowEmpty?: boolean } = {}): ContentCheck {
    if (typeof raw !== "string") return { ok: false, error: "content must be a string" };
    const value = raw.replace(/\u0000/g, "").trim();
    if (value.length === 0 && !opts.allowEmpty) return { ok: false, error: "Note cannot be empty" };
    if (value.length > MAX_NOTE_CHARS) {
        return { ok: false, error: `Note is too long (${value.length}/${MAX_NOTE_CHARS} characters)` };
    }
    const bytes = utf8Bytes(value);
    if (bytes > MAX_NOTE_BYTES) {
        return { ok: false, error: `Note is too large (${bytes}/${MAX_NOTE_BYTES} bytes)` };
    }
    return { ok: true, value };
}

const MIME_BY_EXT: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
    webp: "image/webp", avif: "image/avif", bmp: "image/bmp", svg: "image/svg+xml",
    mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime",
    ogv: "video/ogg", mkv: "video/x-matroska",
    mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", oga: "audio/ogg",
    m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac", opus: "audio/ogg",
    pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv",
    json: "application/json", zip: "application/zip",
};

/** Best-effort MIME type from a filename extension (empty when unknown). */
export function guessMimeType(filename: string, fallback = ""): string {
    const m = /\.([a-zA-Z0-9]+)$/.exec(filename.trim());
    if (!m) return fallback;
    return MIME_BY_EXT[m[1].toLowerCase()] ?? fallback;
}

/** Strip path components and control characters; keep a displayable base name. */
export function sanitizeAttachmentFilename(raw: string): string {
    let name = raw.replace(/\\/g, "/");
    const slash = name.lastIndexOf("/");
    if (slash >= 0) name = name.slice(slash + 1);
    name = name.replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (name === "." || name === "..") name = "";
    if (name.length > MAX_ATTACHMENT_FILENAME) {
        const dot = name.lastIndexOf(".");
        const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
        name = name.slice(0, MAX_ATTACHMENT_FILENAME - ext.length) + ext;
    }
    return name || "file";
}

export interface TextCheck {
    ok: boolean;
    value?: string;
    error?: string;
}

export function checkAttachmentFilename(raw: unknown): TextCheck {
    if (typeof raw !== "string") return { ok: false, error: "filename must be a string" };
    if (raw.length > 1024) return { ok: false, error: "filename is too long" };
    return { ok: true, value: sanitizeAttachmentFilename(raw) };
}

export function checkAttachmentType(raw: unknown): TextCheck {
    if (raw === undefined || raw === null) return { ok: true, value: "" };
    if (typeof raw !== "string") return { ok: false, error: "type must be a string" };
    const value = raw.trim().toLowerCase();
    if (value === "") return { ok: true, value: "" };
    if (value.length > MAX_ATTACHMENT_TYPE || !/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(value)) {
        return { ok: false, error: "type must be a MIME type like image/png" };
    }
    return { ok: true, value };
}

export function checkUploadId(raw: unknown): TextCheck {
    if (!isUid(raw)) return { ok: false, error: "Invalid upload id" };
    return { ok: true, value: raw };
}

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** Validate a base64 string without decoding it; returns decoded byte length. */
export function checkBase64(raw: unknown, maxBytes: number): { ok: boolean; bytes: number; error?: string } {
    if (typeof raw !== "string") return { ok: false, bytes: 0, error: "data must be base64 text" };
    if (raw.length === 0) return { ok: true, bytes: 0 };
    if (raw.length % 4 !== 0 || !BASE64_RE.test(raw)) return { ok: false, bytes: 0, error: "data is not valid base64" };
    const pad = raw.endsWith("==") ? 2 : raw.endsWith("=") ? 1 : 0;
    const bytes = (raw.length / 4) * 3 - pad;
    if (bytes > maxBytes) return { ok: false, bytes, error: `File chunk is too large (max ${maxBytes} bytes)` };
    return { ok: true, bytes };
}

export function bytesToBase64(bytes: Uint8Array): string {
    let out = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
        out += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + step)));
    }
    return btoa(out);
}

export function base64ToBytes(text: string): Uint8Array {
    const bin = atob(text);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

export const NOTE_POSITIONS_KV_KEY = "ui.notePositions";

export interface PositionsCheck {
    ok: boolean;
    value?: NotePositions;
    error?: string;
}

/**
 * Validate free-position layout data: { [noteId]: { x, y } } with finite
 * pixel coordinates. Coordinates are clamped to a wide sane range.
 */
export function checkNotePositions(raw: unknown): PositionsCheck {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return { ok: false, error: "positions must be an object" };
    }
    const keys = Object.keys(raw as Record<string, unknown>);
    if (keys.length > LIMITS.maxPositions) {
        return { ok: false, error: `too many positions (max ${LIMITS.maxPositions})` };
    }
    const out: NotePositions = {};
    for (const key of keys) {
        if (key.length < 1 || key.length > 128) {
            return { ok: false, error: "position key must be 1-128 characters" };
        }
        const v = (raw as Record<string, unknown>)[key];
        if (!v || typeof v !== "object" || Array.isArray(v)) {
            return { ok: false, error: `position for ${key.slice(0, 32)} must be an object` };
        }
        const pos = v as Record<string, unknown>;
        if (typeof pos.x !== "number" || typeof pos.y !== "number" || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
            return { ok: false, error: `position for ${key.slice(0, 32)} must have finite x and y` };
        }
        const clamp = (n: number) => Math.max(-1e6, Math.min(1e6, Math.round(n)));
        out[key] = { x: clamp(pos.x), y: clamp(pos.y) };
    }
    return { ok: true, value: out };
}

export function isUid(v: unknown): v is string {
    return typeof v === "string" && UID_RE.test(v);
}

export function randomUid(random: () => number = Math.random): string {
    // RFC 4122 v4 shaped id, 36 chars, fits Memos UID rule (alnum + hyphen, starts/ends alnum).
    const hex = "0123456789abcdef";
    let out = "";
    for (let i = 0; i < 36; i++) {
        if (i === 8 || i === 13 || i === 18 || i === 23) { out += "-"; continue; }
        if (i === 14) { out += "4"; continue; }
        if (i === 19) { out += hex[8 + Math.floor(random() * 4)]; continue; }
        out += hex[Math.floor(random() * 16)];
    }
    return out;
}

export function errorMessage(e: unknown): string {
    if (e instanceof Error) return e.message;
    return String(e);
}
