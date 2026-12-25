/**
 * Staging store for attachment uploads. Files are written in chunks over the
 * 64 KiB-capped RPC channel into <home>/uploads/<uploadId>.bin, then handed to
 * Memos by the sync engine after the note itself is created. Finished uploads
 * sit here until a note references them (or TTL cleanup removes them).
 */
import { mkdirSync, readdirSync, statSync } from "node:fs";
import { open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
    MAX_ATTACHMENT_BYTES,
    UPLOAD_TTL_MS,
    localAttachmentName,
    randomUid,
    type NoteAttachment,
} from "../shared/protocol.ts";
import { invalidInput, notFound } from "./errors.ts";

export interface UploadMeta {
    uploadId: string;
    filename: string;
    type: string;
    /** Declared total size (0 when unknown). */
    size: number;
    received: number;
    finished: boolean;
    createdAt: number;
}

export interface UploadStoreOptions {
    now?: () => number;
    ttlMs?: number;
}

export class UploadStore {
    readonly dir: string;
    private readonly now: () => number;
    private readonly ttlMs: number;
    private readonly locks = new Map<string, Promise<void>>();

    constructor(dir: string, opts: UploadStoreOptions = {}) {
        this.dir = dir;
        this.now = opts.now ?? Date.now;
        this.ttlMs = opts.ttlMs ?? UPLOAD_TTL_MS;
    }

    private binPath(uploadId: string): string {
        return join(this.dir, `${uploadId}.bin`);
    }

    private metaPath(uploadId: string): string {
        return join(this.dir, `${uploadId}.json`);
    }

    private async withLock<T>(uploadId: string, fn: () => Promise<T>): Promise<T> {
        const prev = this.locks.get(uploadId) ?? Promise.resolve();
        let release!: () => void;
        const next = new Promise<void>(r => (release = r));
        this.locks.set(uploadId, prev.then(() => next));
        await prev;
        try {
            return await fn();
        } finally {
            release();
            if (this.locks.get(uploadId) === next) this.locks.delete(uploadId);
        }
    }

    /** Create the directory and prune stale uploads nobody references. */
    ensureDir(): void {
        mkdirSync(this.dir, { recursive: true });
    }

    async cleanup(keepUploadIds: Set<string>, nowMs: number = this.now()): Promise<number> {
        let removed = 0;
        let names: string[];
        try {
            names = readdirSync(this.dir);
        } catch {
            return 0;
        }
        const ids = new Set<string>();
        for (const name of names) {
            const m = /^([a-zA-Z0-9-]+)\.(?:bin|json)$/.exec(name);
            if (m) ids.add(m[1]);
        }
        for (const id of ids) {
            if (keepUploadIds.has(id)) continue;
            try {
                const meta = await this.readMeta(id);
                const created = meta?.createdAt ?? statSync(this.metaPath(id)).mtimeMs;
                if (nowMs - created < this.ttlMs) continue;
            } catch {
                try {
                    const st = statSync(this.binPath(id));
                    if (nowMs - st.mtimeMs < this.ttlMs) continue;
                } catch {
                    continue;
                }
            }
            await this.removeFiles(id);
            removed++;
        }
        return removed;
    }

    private async readMeta(uploadId: string): Promise<UploadMeta | null> {
        try {
            const raw = await readFile(this.metaPath(uploadId), "utf8");
            const m = JSON.parse(raw) as Partial<UploadMeta>;
            if (typeof m.uploadId !== "string" || typeof m.filename !== "string") return null;
            return {
                uploadId: m.uploadId,
                filename: m.filename,
                type: typeof m.type === "string" ? m.type : "",
                size: typeof m.size === "number" && Number.isFinite(m.size) ? m.size : 0,
                received: typeof m.received === "number" && Number.isFinite(m.received) ? m.received : 0,
                finished: m.finished === true,
                createdAt: typeof m.createdAt === "number" ? m.createdAt : 0,
            };
        } catch {
            return null;
        }
    }

    private async writeMeta(meta: UploadMeta): Promise<void> {
        const tmp = this.metaPath(meta.uploadId) + ".tmp";
        await writeFile(tmp, JSON.stringify(meta), "utf8");
        await rename(tmp, this.metaPath(meta.uploadId));
    }

    private async removeFiles(uploadId: string): Promise<void> {
        await rm(this.binPath(uploadId), { force: true }).catch(() => {});
        await rm(this.metaPath(uploadId), { force: true }).catch(() => {});
        await rm(this.metaPath(uploadId) + ".tmp", { force: true }).catch(() => {});
    }

    async begin(input: { filename: string; type: string; size: number }): Promise<{ uploadId: string; attachment: NoteAttachment }> {
        this.ensureDir();
        const uploadId = randomUid();
        const meta: UploadMeta = {
            uploadId,
            filename: input.filename,
            type: input.type,
            size: input.size,
            received: 0,
            finished: false,
            createdAt: this.now(),
        };
        await writeFile(this.binPath(uploadId), new Uint8Array(0));
        await this.writeMeta(meta);
        return { uploadId, attachment: { name: localAttachmentName(uploadId), filename: input.filename, type: input.type, size: input.size } };
    }

    async append(uploadId: string, bytes: Uint8Array): Promise<{ uploadId: string; received: number; size: number }> {
        return this.withLock(uploadId, async () => {
            const meta = await this.readMeta(uploadId);
            if (!meta) throw notFound("Upload not found");
            if (meta.finished) throw invalidInput("Upload is already finished");
            const limit = meta.size > 0 && meta.size <= MAX_ATTACHMENT_BYTES ? meta.size : MAX_ATTACHMENT_BYTES;
            const received = meta.received + bytes.length;
            if (received > MAX_ATTACHMENT_BYTES) throw invalidInput("File is too large (max 10 MB)");
            if (received > limit) throw invalidInput("File is larger than its declared size");
            const fh = await open(this.binPath(uploadId), "r+");
            try {
                await fh.write(bytes, 0, bytes.length, meta.received);
            } finally {
                await fh.close();
            }
            meta.received = received;
            await this.writeMeta(meta);
            return { uploadId, received, size: meta.size || received };
        });
    }

    async finish(uploadId: string): Promise<NoteAttachment> {
        return this.withLock(uploadId, async () => {
            const meta = await this.readMeta(uploadId);
            if (!meta) throw notFound("Upload not found");
            if (meta.finished) {
                return { name: localAttachmentName(uploadId), filename: meta.filename, type: meta.type, size: meta.received };
            }
            let statSize = meta.received;
            try {
                statSize = statSync(this.binPath(uploadId)).size;
            } catch {
                throw notFound("Upload not found");
            }
            if (statSize > MAX_ATTACHMENT_BYTES) throw invalidInput("File is too large (max 10 MB)");
            meta.received = statSize;
            meta.size = statSize;
            meta.finished = true;
            await this.writeMeta(meta);
            return { name: localAttachmentName(uploadId), filename: meta.filename, type: meta.type, size: statSize };
        });
    }

    async cancel(uploadId: string): Promise<void> {
        await this.withLock(uploadId, async () => {
            await this.removeFiles(uploadId);
        });
    }

    /**
     * Replace a finished upload's bytes and metadata in place, keeping its
     * upload id (and therefore its local/<uploadId> attachment name).
     */
    async overwrite(uploadId: string, input: { filename: string; type: string; bytes: Buffer }): Promise<NoteAttachment> {
        return this.withLock(uploadId, async () => {
            const meta = await this.readMeta(uploadId);
            if (!meta) throw notFound("Attachment not found");
            if (!meta.finished) throw invalidInput("Attachment isn't uploaded yet");
            if (input.bytes.length > MAX_ATTACHMENT_BYTES) throw invalidInput("File is too large (max 10 MB)");
            const tmp = this.binPath(uploadId) + ".tmp";
            try {
                await writeFile(tmp, input.bytes);
                await rename(tmp, this.binPath(uploadId));
            } catch (e) {
                await rm(tmp, { force: true }).catch(() => {});
                throw e;
            }
            const next: UploadMeta = {
                ...meta,
                filename: input.filename,
                type: input.type,
                size: input.bytes.length,
                received: input.bytes.length,
                finished: true,
            };
            await this.writeMeta(next);
            return {
                name: localAttachmentName(uploadId),
                filename: next.filename,
                type: next.type,
                size: next.size,
            };
        });
    }

    async read(uploadId: string): Promise<{ attachment: NoteAttachment; bytes: Buffer } | null> {
        const meta = await this.readMeta(uploadId);
        if (!meta || !meta.finished) return null;
        try {
            const bytes = await readFile(this.binPath(uploadId));
            return {
                attachment: { name: localAttachmentName(uploadId), filename: meta.filename, type: meta.type, size: bytes.length },
                bytes,
            };
        } catch {
            return null;
        }
    }

    /** Remove the stored bytes of uploads that have been handed to Memos. */
    async discard(uploadIds: Iterable<string>): Promise<void> {
        for (const id of uploadIds) {
            await this.removeFiles(id);
        }
    }
}
