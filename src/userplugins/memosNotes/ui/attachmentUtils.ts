import type { CoreClient } from "../client";
import type { NoteAttachment } from "../types";

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_NOTE = 10;
export const MAX_ATTACHMENT_FILENAME = 200;
/** Decoded bytes per RPC append call (base64 stays under the 64 KiB RPC cap). */
export const UPLOAD_CHUNK_BYTES = 44 * 1024;

const MIME_BY_EXT: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    bmp: "image/bmp",
    svg: "image/svg+xml",
    avif: "image/avif",
    mp4: "video/mp4",
    webm: "video/webm",
    mov: "video/quicktime",
    mkv: "video/x-matroska",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    ogg: "audio/ogg",
    oga: "audio/ogg",
    m4a: "audio/mp4",
    flac: "audio/flac",
    aac: "audio/aac",
    pdf: "application/pdf",
    txt: "text/plain",
    md: "text/markdown",
    json: "application/json",
    zip: "application/zip",
};

export function guessMimeFromName(name: string): string {
    const m = /\.([a-zA-Z0-9]+)$/.exec(name.trim());
    if (!m) return "application/octet-stream";
    return MIME_BY_EXT[m[1].toLowerCase()] ?? "application/octet-stream";
}

/** Keep only the base name and strip control characters/length, preserving the extension. */
export function sanitizeUploadFilename(raw: string): string {
    let name = typeof raw === "string" ? raw : "";
    name = name.replace(/\\/g, "/");
    name = name.slice(name.lastIndexOf("/") + 1);
    // eslint-disable-next-line no-control-regex
    name = name.replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (!name) return "file";
    if (name.length > MAX_ATTACHMENT_FILENAME) {
        const dot = name.lastIndexOf(".");
        const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
        name = name.slice(0, MAX_ATTACHMENT_FILENAME - ext.length) + ext;
    }
    return name;
}

export function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return "";
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export type AttachmentKind = "image" | "video" | "audio" | "file";

export function attachmentKind(type: string | undefined, filename?: string): AttachmentKind {
    const t = (type || (filename ? guessMimeFromName(filename) : "")).toLowerCase();
    if (t.startsWith("image/")) return "image";
    if (t.startsWith("video/")) return "video";
    if (t.startsWith("audio/")) return "audio";
    return "file";
}

export function bytesToBase64(bytes: Uint8Array): string {
    let out = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
        out += String.fromCharCode.apply(null, bytes.subarray(i, i + step) as unknown as number[]);
    }
    return btoa(out);
}

export function base64ToBytes(text: string): Uint8Array {
    const bin = atob(text);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

export interface UploadFileLike {
    name: string;
    type: string;
    size: number;
    arrayBuffer(): Promise<ArrayBuffer>;
}

export interface UploadSuccess {
    ok: true;
    uploadId: string;
    attachment: NoteAttachment;
}

export interface UploadFailure {
    ok: false;
    error: string;
    code?: string;
    cancelled?: boolean;
}

export type UploadResult = UploadSuccess | UploadFailure;

export interface UploadHandle {
    promise: Promise<UploadResult>;
    cancel(): void;
}

export interface UploadOptions {
    onProgress?: (received: number, total: number) => void;
    onUploadId?: (uploadId: string) => void;
}

/** Validate a file before uploading; returns an error message or null. */
export function validateUploadFile(file: { name: string; size: number }): string | null {
    if (file.size > MAX_ATTACHMENT_BYTES) return `${file.name || "File"} is too large (max 10 MB)`;
    if (file.size < 0 || !Number.isFinite(file.size)) return "That file can't be uploaded";
    return null;
}

/**
 * Upload one file to the local core in base64 chunks. Resolves to the staged
 * attachment (local/<uploadId>) ready to be referenced by createNote.
 */
export function startUpload(client: CoreClient, file: UploadFileLike, opts: UploadOptions = {}): UploadHandle {
    let cancelled = false;
    let uploadId: string | null = null;
    let cancelSent = false;

    const cancelRemote = () => {
        if (!uploadId || cancelSent) return;
        cancelSent = true;
        void client.cancelAttachment(uploadId).catch(() => undefined);
    };

    const cancel = () => {
        if (cancelled) return;
        cancelled = true;
        cancelRemote();
    };

    const promise = (async (): Promise<UploadResult> => {
        const filename = sanitizeUploadFilename(file.name || "file");
        const type = file.type && file.type.trim() ? file.type.trim() : guessMimeFromName(filename);
        const tooBig = validateUploadFile({ name: filename, size: file.size });
        if (tooBig) return { ok: false, error: tooBig };
        let bytes: Uint8Array;
        try {
            bytes = new Uint8Array(await file.arrayBuffer());
        } catch {
            return { ok: false, error: `Couldn't read ${filename}` };
        }
        if (cancelled) return { ok: false, error: "Upload cancelled", cancelled: true };
        if (bytes.length > MAX_ATTACHMENT_BYTES) return { ok: false, error: `${filename} is too large (max 10 MB)` };

        const begin = await client.beginAttachment({ filename, type, size: bytes.length });
        if (!begin.ok) return { ok: false, error: begin.error.message, code: begin.error.code };
        uploadId = begin.value.uploadId;
        opts.onUploadId?.(uploadId);
        if (cancelled) {
            cancelRemote();
            return { ok: false, error: "Upload cancelled", cancelled: true };
        }
        opts.onProgress?.(0, bytes.length);
        for (let off = 0; off < bytes.length; off += UPLOAD_CHUNK_BYTES) {
            if (cancelled) return { ok: false, error: "Upload cancelled", cancelled: true };
            const chunk = bytes.subarray(off, Math.min(bytes.length, off + UPLOAD_CHUNK_BYTES));
            const res = await client.appendAttachment(uploadId, bytesToBase64(chunk));
            if (!res.ok) {
                cancelRemote();
                return { ok: false, error: res.error.message, code: res.error.code };
            }
            const received = res.value && typeof res.value.received === "number"
                ? res.value.received
                : Math.min(bytes.length, off + chunk.length);
            opts.onProgress?.(received, bytes.length);
        }
        if (cancelled) return { ok: false, error: "Upload cancelled", cancelled: true };
        const fin = await client.finishAttachment(uploadId);
        if (!fin.ok) {
            cancelRemote();
            return { ok: false, error: fin.error.message, code: fin.error.code };
        }
        return { ok: true, uploadId, attachment: fin.value.attachment };
    })().catch(e => ({
        ok: false as const,
        error: e instanceof Error ? e.message : String(e),
    }));

    return { promise, cancel };
}
