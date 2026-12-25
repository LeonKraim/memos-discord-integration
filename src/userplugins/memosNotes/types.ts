/**
 * Structural copies of the core protocol types used inside the Vencord
 * plugin. The plugin folder is copied into Vencord on its own, so it must not
 * import from the repo's src/shared. Runtime constants are parity-tested
 * against src/shared/protocol.ts.
 */

export const PLUGIN_APP_NAME = "MemosNotes";
export const MAX_NOTE_CHARS = 2000;
export const MAX_NOTE_BYTES = 8000;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_NOTE = 10;
export const MAX_UPLOAD_CHUNK_BYTES = 44 * 1024;
export const MAX_ATTACHMENT_FILENAME = 200;
export const LOCAL_ATTACHMENT_PREFIX = "local/";
export const SERVER_ATTACHMENT_PREFIX = "attachments/";

export const PLUGIN_CORE_METHODS = [
    "health", "status", "listNotes", "createNote", "updateNote", "deleteNote",
    "backupNow", "getSettings", "saveSettings", "tailLogs", "retrySync",
    "getNotePositions", "saveNotePositions",
    "beginAttachment", "appendAttachment", "finishAttachment", "cancelAttachment", "getAttachment",
    "fetchRemoteImage", "replaceAttachment",
] as const;

export type PluginCoreMethod = (typeof PLUGIN_CORE_METHODS)[number];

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

export interface UploadProgress {
    uploadId: string;
    received: number;
    size: number;
}

export interface AttachmentData {
    name: string;
    filename: string;
    type: string;
    size: number;
    content: string;
}

export interface RemoteImageData {
    filename: string;
    type: string;
    size: number;
    content: string;
}

export function isLocalAttachment(name: unknown): boolean {
    return typeof name === "string" && name.startsWith(LOCAL_ATTACHMENT_PREFIX) && name.length > LOCAL_ATTACHMENT_PREFIX.length;
}

export function isServerAttachment(name: unknown): boolean {
    return typeof name === "string" && name.startsWith(SERVER_ATTACHMENT_PREFIX) && name.length > SERVER_ATTACHMENT_PREFIX.length;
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

export interface LogTail {
    lines: string[];
}

export interface NotePosition {
    x: number;
    y: number;
}

export type NotePositions = Record<string, NotePosition>;

export interface ListNotesInput {
    query?: string;
    tag?: string;
}

export interface CreateNoteInput {
    content: string;
    clientId?: string;
    attachments?: string[];
}

export interface UpdateNoteInput {
    id: string;
    content?: string;
    pinned?: boolean;
}
