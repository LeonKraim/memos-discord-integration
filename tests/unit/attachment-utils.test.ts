// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { CoreClient } from "../../src/userplugins/memosNotes/client";
import {
    attachmentKind,
    base64ToBytes,
    bytesToBase64,
    formatBytes,
    guessMimeFromName,
    MAX_ATTACHMENT_BYTES,
    sanitizeUploadFilename,
    startUpload,
    UPLOAD_CHUNK_BYTES,
    validateUploadFile,
} from "../../src/userplugins/memosNotes/ui/attachmentUtils";
import { makeFakeCore } from "../helpers/fake-client";

function makeFile(name: string, bytes: Uint8Array, type = ""): File {
    return new File([bytes as unknown as BlobPart], name, { type });
}

describe("attachmentUtils", () => {
    it("guesses MIME types from extensions and sanitizes filenames", () => {
        expect(guessMimeFromName("photo.PNG")).toBe("image/png");
        expect(guessMimeFromName("clip.mp4")).toBe("video/mp4");
        expect(guessMimeFromName("voice.ogg")).toBe("audio/ogg");
        expect(guessMimeFromName("notes.unknown")).toBe("application/octet-stream");
        expect(sanitizeUploadFilename("C:\\Users\\me\\docs\\report.pdf")).toBe("report.pdf");
        expect(sanitizeUploadFilename("../../evil\u0000name.txt")).toBe("evilname.txt");
        expect(sanitizeUploadFilename("")).toBe("file");
        expect(sanitizeUploadFilename("   ")).toBe("file");
        const long = `${"a".repeat(300)}.png`;
        const cut = sanitizeUploadFilename(long);
        expect(cut.length).toBe(200);
        expect(cut.endsWith(".png")).toBe(true);
    });

    it("formats byte sizes and classifies attachment kinds", () => {
        expect(formatBytes(0)).toBe("0 B");
        expect(formatBytes(512)).toBe("512 B");
        expect(formatBytes(1536)).toBe("1.5 KB");
        expect(formatBytes(20 * 1024)).toBe("20 KB");
        expect(formatBytes(3.5 * 1024 * 1024)).toBe("3.5 MB");
        expect(formatBytes(-1)).toBe("");
        expect(attachmentKind("image/png")).toBe("image");
        expect(attachmentKind("video/mp4")).toBe("video");
        expect(attachmentKind("audio/webm")).toBe("audio");
        expect(attachmentKind("application/pdf")).toBe("file");
        expect(attachmentKind("", "cat.gif")).toBe("image");
        expect(attachmentKind("", "song.mp3")).toBe("audio");
    });

    it("validates upload sizes", () => {
        expect(validateUploadFile({ name: "ok.png", size: 10 })).toBeNull();
        expect(validateUploadFile({ name: "big.png", size: MAX_ATTACHMENT_BYTES + 1 })).toContain("too large");
        expect(validateUploadFile({ name: "weird.png", size: -5 })).toContain("can't be uploaded");
        expect(validateUploadFile({ name: "nan.png", size: Number.NaN })).toContain("can't be uploaded");
    });

    it("round-trips arbitrary bytes through base64 across chunk boundaries", () => {
        const bytes = new Uint8Array(0x8000 + 17);
        for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
        const encoded = bytesToBase64(bytes);
        expect(base64ToBytes(encoded)).toEqual(bytes);
        expect(bytesToBase64(new Uint8Array(0))).toBe("");
    });

    it("uploads a small file through a fake core and receives a staged attachment", async () => {
        const core = makeFakeCore();
        const file = makeFile("hello.txt", new TextEncoder().encode("hello memos"), "text/plain");
        const progress: Array<[number, number]> = [];
        const ids: string[] = [];
        const res = await startUpload(core.client, file, {
            onProgress: (r, t) => progress.push([r, t]),
            onUploadId: id => ids.push(id),
        }).promise;
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.attachment.name).toBe(`local/${res.uploadId}`);
        expect(res.attachment.filename).toBe("hello.txt");
        expect(res.attachment.type).toBe("text/plain");
        expect(res.attachment.size).toBe(11);
        expect(ids).toEqual([res.uploadId]);
        expect(progress[0]).toEqual([0, 11]);
        expect(progress[progress.length - 1]).toEqual([11, 11]);
        expect(core.uploads.get(res.uploadId)?.finished).toBe(true);
    });

    it("splits files larger than one chunk into multiple append calls", async () => {
        const core = makeFakeCore();
        const bytes = new Uint8Array(UPLOAD_CHUNK_BYTES * 2 + 123);
        for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7) % 256;
        const res = await startUpload(core.client, makeFile("big.bin", bytes, "application/octet-stream")).promise;
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        const appends = core.callsOf("appendAttachment") as Array<{ uploadId: string; data: string }>;
        expect(appends.length).toBe(3);
        for (const append of appends) {
            expect(base64ToBytes(append.data).length).toBeLessThanOrEqual(UPLOAD_CHUNK_BYTES);
        }
        expect(core.uploads.get(res.uploadId)?.bytes).toEqual(bytes);
    });

    it("rejects oversized files before contacting the core", async () => {
        const core = makeFakeCore();
        const huge = { name: "huge.bin", type: "application/octet-stream", size: MAX_ATTACHMENT_BYTES + 1, arrayBuffer: async () => new ArrayBuffer(0) };
        const res = await startUpload(core.client, huge).promise;
        expect(res).toMatchObject({ ok: false });
        expect(res.ok === false && res.error).toContain("too large");
        expect(core.callsOf("beginAttachment")).toHaveLength(0);
    });

    it("reports read failures and core failures cleanly", async () => {
        const core = makeFakeCore();
        const unreadable = {
            name: "bad.txt",
            type: "text/plain",
            size: 5,
            arrayBuffer: async () => { throw new Error("disk gone"); },
        };
        const res = await startUpload(core.client, unreadable).promise;
        expect(res).toMatchObject({ ok: false, error: "Couldn't read bad.txt" });

        core.failNext("beginAttachment", { code: "invalid_input", message: "Nope" });
        const begun = await startUpload(core.client, makeFile("a.txt", new Uint8Array([1, 2]), "text/plain")).promise;
        expect(begun).toMatchObject({ ok: false, error: "Nope", code: "invalid_input" });

        core.failNext("appendAttachment", { code: "invalid_input", message: "Chunk rejected" });
        const appended = await startUpload(core.client, makeFile("b.txt", new Uint8Array([1, 2]), "text/plain")).promise;
        expect(appended).toMatchObject({ ok: false, error: "Chunk rejected" });
        // The partially-staged upload is cancelled on the core.
        expect(core.callsOf("cancelAttachment")).toHaveLength(1);
    });

    it("cancels an in-flight upload and reports cancelled", async () => {
        const cancelAttachment = vi.fn(async () => ({ ok: true as const, value: { ok: true as const } }));
        let releaseAppend: (() => void) | null = null;
        const client = {
            beginAttachment: vi.fn(async () => ({
                ok: true as const,
                value: { uploadId: "up-1", attachment: { name: "local/up-1", filename: "a.bin", type: "application/octet-stream", size: 4 } },
            })),
            appendAttachment: vi.fn(() => new Promise(resolve => {
                releaseAppend = () => resolve({ ok: true as const, value: { uploadId: "up-1", received: 4, size: 4 } });
            })),
            finishAttachment: vi.fn(async () => ({
                ok: true as const,
                value: { attachment: { name: "local/up-1", filename: "a.bin", type: "application/octet-stream", size: 4 } },
            })),
            cancelAttachment,
        } as unknown as CoreClient;
        const handle = startUpload(client, makeFile("a.bin", new Uint8Array([1, 2, 3, 4]), "application/octet-stream"));
        await vi.waitFor(() => expect(client.appendAttachment).toHaveBeenCalledTimes(1));
        handle.cancel();
        releaseAppend!();
        const res = await handle.promise;
        expect(res).toMatchObject({ ok: false, cancelled: true, error: "Upload cancelled" });
        expect(cancelAttachment).toHaveBeenCalledWith("up-1");
        expect(client.finishAttachment).not.toHaveBeenCalled();
    });
});
