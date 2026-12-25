/**
 * Typed client for the local Memos Notes core. The transport is injected so
 * the UI and tests can run without Electron (in the plugin it is the
 * VencordNative bridge in native.ts).
 */
import type {
    AttachmentData,
    BackupResult,
    BeginAttachmentInput,
    BeginAttachmentResult,
    CoreStatus,
    CreateNoteInput,
    ListNotesInput,
    LogTail,
    Note,
    NoteAttachment,
    NotePositions,
    PublicSettings,
    RemoteImageData,
    SaveSettingsInput,
    UpdateNoteInput,
    UploadProgress,
} from "./types";
import { PLUGIN_CORE_METHODS, type PluginCoreMethod } from "./types";

export interface CoreError {
    code: string;
    message: string;
}

export type CoreResult<T> = { ok: true; value: T } | { ok: false; error: CoreError };

export type NativeEnvelope =
    | { ok: true; result: unknown }
    | { ok: false; error: CoreError };

/** Calls the Electron main bridge; always resolves to an envelope in the real plugin. */
export type NativeCall = (method: PluginCoreMethod, params?: unknown) => Promise<unknown>;

export type FolderPicker = (title: string, defaultPath?: string) => Promise<string | null>;

export function cleanErrorMessage(e: unknown): string {
    let msg = e instanceof Error ? e.message : String(e);
    msg = msg.replace(/^Error invoking remote method '[^']*':\s*/i, "");
    msg = msg.replace(/^(?:Error|Uncaught Error):\s*/i, "");
    return msg || "Unknown error";
}

export function normalizeEnvelope(raw: unknown): NativeEnvelope {
    if (raw && typeof raw === "object") {
        const r = raw as Record<string, unknown>;
        if (r.ok === true) return { ok: true, result: r.result };
        if (r.ok === false && r.error && typeof r.error === "object") {
            const err = r.error as Record<string, unknown>;
            return {
                ok: false,
                error: {
                    code: typeof err.code === "string" ? err.code : "unknown",
                    message: typeof err.message === "string" && err.message ? err.message : "Unknown error",
                },
            };
        }
    }
    return { ok: false, error: { code: "core_bad_response", message: "Unexpected response from the Memos Notes core" } };
}

function isOfflineError(code: string): boolean {
    return code === "core_offline" || code === "core_timeout" || code === "core_unavailable" || code === "core_not_installed";
}

export function createCoreClient(call: NativeCall, pickFolderImpl?: FolderPicker) {
    async function invoke<T>(method: PluginCoreMethod, params?: unknown): Promise<CoreResult<T>> {
        if (!(PLUGIN_CORE_METHODS as readonly string[]).includes(method)) {
            return { ok: false, error: { code: "invalid_input", message: `Unknown core method: ${method}` } };
        }
        try {
            const raw = await call(method, params);
            const env = normalizeEnvelope(raw);
            if (env.ok) return { ok: true, value: env.result as T };
            return { ok: false, error: env.error };
        } catch (e) {
            return { ok: false, error: { code: "core_unavailable", message: cleanErrorMessage(e) } };
        }
    }

    return {
        invoke,
        isOfflineError,
        health: () => invoke<{ ok: true; app: string; coreVersion: string }>("health"),
        status: () => invoke<CoreStatus>("status"),
        listNotes: (input: ListNotesInput = {}) => invoke<{ notes: Note[] }>("listNotes", input),
        createNote: (input: CreateNoteInput) => invoke<{ note: Note }>("createNote", input),
        updateNote: (input: UpdateNoteInput) => invoke<{ note: Note }>("updateNote", input),
        deleteNote: (id: string) => invoke<{ ok: true; id: string }>("deleteNote", { id }),
        retrySync: () => invoke<{ ok: true }>("retrySync"),
        backupNow: () => invoke<BackupResult>("backupNow"),
        getSettings: () => invoke<{ settings: PublicSettings }>("getSettings"),
        saveSettings: (patch: SaveSettingsInput) => invoke<{ settings: PublicSettings }>("saveSettings", patch),
        tailLogs: (lines?: number) => invoke<LogTail>("tailLogs", lines === undefined ? undefined : { lines }),
        getNotePositions: () => invoke<{ positions: NotePositions }>("getNotePositions"),
        saveNotePositions: (positions: NotePositions) => invoke<{ ok: true; positions: NotePositions }>("saveNotePositions", { positions }),
        beginAttachment: (input: BeginAttachmentInput) => invoke<BeginAttachmentResult>("beginAttachment", input),
        appendAttachment: (uploadId: string, data: string) =>
            invoke<UploadProgress>("appendAttachment", { uploadId, data }),
        finishAttachment: (uploadId: string) => invoke<{ attachment: NoteAttachment }>("finishAttachment", { uploadId }),
        cancelAttachment: (uploadId: string) => invoke<{ ok: true }>("cancelAttachment", { uploadId }),
        getAttachment: (name: string) => invoke<{ attachment: AttachmentData }>("getAttachment", { name }),
        fetchRemoteImage: (url: string) => invoke<{ image: RemoteImageData }>("fetchRemoteImage", { url }),
        replaceAttachment: (name: string, uploadId: string) =>
            invoke<{ attachment: NoteAttachment; note: Note }>("replaceAttachment", { name, uploadId }),
        async pickFolder(title: string, defaultPath?: string): Promise<CoreResult<string | null>> {
            if (!pickFolderImpl) {
                return { ok: false, error: { code: "unsupported", message: "Folder picker is not available here" } };
            }
            try {
                const picked = await pickFolderImpl(title, defaultPath);
                return { ok: true, value: typeof picked === "string" && picked.length > 0 ? picked : null };
            } catch (e) {
                return { ok: false, error: { code: "picker_failed", message: cleanErrorMessage(e) } };
            }
        },
    };
}

export type CoreClient = ReturnType<typeof createCoreClient>;
