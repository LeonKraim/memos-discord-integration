/**
 * Integration: local attachment upload staging (begin/append/finish/cancel/read),
 * createNote attachment claiming, sync push to Memos, server attachment fetch,
 * failure recovery and staged-upload cleanup.
 */
import http from "node:http";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeApp, type AppHarness } from "../helpers/core-harness.ts";
import { FakeMemos } from "../helpers/fake-memos.ts";
import { UploadStore } from "../../src/core/uploads.ts";
import { mergeAttachments } from "../../src/core/notes-service.ts";
import { base64ToBytes, bytesToBase64, MAX_ATTACHMENT_BYTES, MAX_UPLOAD_CHUNK_BYTES, type AttachmentData, type Note, type NoteAttachment } from "../../src/shared/protocol.ts";

const harnesses: AppHarness[] = [];
const dirs: string[] = [];

function appFor(opts: Parameters<typeof makeApp>[0] = {}): AppHarness {
    const h = makeApp(opts);
    harnesses.push(h);
    return h;
}

afterEach(async () => {
    while (harnesses.length) {
        const h = harnesses.pop()!;
        try {
            await h.app.syncNow();
        } catch { /* ignore */ }
        await h.dispose();
    }
    while (dirs.length) {
        const d = dirs.pop()!;
        try {
            rmSync(d, { recursive: true, force: true });
        } catch { /* ignore */ }
    }
});

function seededApp() {
    const fake = new FakeMemos();
    const h = appFor({ fake, seeded: true, app: { fetchImpl: fake.fetch } });
    return { fake, h };
}

async function uploadViaRpc(h: AppHarness, filename: string, type: string, bytes: Uint8Array): Promise<{ uploadId: string; attachment: NoteAttachment }> {
    const begun = (await h.app.rpc("beginAttachment", { filename, type, size: bytes.length })) as { uploadId: string; attachment: NoteAttachment };
    for (let off = 0; off < bytes.length; off += MAX_UPLOAD_CHUNK_BYTES) {
        await h.app.rpc("appendAttachment", {
            uploadId: begun.uploadId,
            data: bytesToBase64(bytes.subarray(off, Math.min(bytes.length, off + MAX_UPLOAD_CHUNK_BYTES))),
        });
    }
    const fin = (await h.app.rpc("finishAttachment", { uploadId: begun.uploadId })) as { attachment: NoteAttachment };
    return { uploadId: begun.uploadId, attachment: fin.attachment };
}

describe("integration: local attachment uploads and sync to Memos", () => {
    it("stages chunks over RPC, creates an attachment-only note, pushes it to Memos and serves the server bytes", async () => {
        const { fake, h } = seededApp();
        const bytes = new Uint8Array(MAX_UPLOAD_CHUNK_BYTES + 1000);
        for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 13) % 256;

        const begun = (await h.app.rpc("beginAttachment", { filename: "photo.png", type: "image/png", size: bytes.length })) as {
            uploadId: string;
            attachment: NoteAttachment;
        };
        expect(begun.uploadId).toMatch(/^[a-zA-Z0-9-]+$/);
        expect(begun.attachment).toEqual({ name: `local/${begun.uploadId}`, filename: "photo.png", type: "image/png", size: bytes.length });

        const first = (await h.app.rpc("appendAttachment", {
            uploadId: begun.uploadId,
            data: bytesToBase64(bytes.subarray(0, MAX_UPLOAD_CHUNK_BYTES)),
        })) as { uploadId: string; received: number; size: number };
        expect(first).toEqual({ uploadId: begun.uploadId, received: MAX_UPLOAD_CHUNK_BYTES, size: bytes.length });
        const second = (await h.app.rpc("appendAttachment", {
            uploadId: begun.uploadId,
            data: bytesToBase64(bytes.subarray(MAX_UPLOAD_CHUNK_BYTES)),
        })) as { uploadId: string; received: number; size: number };
        expect(second.received).toBe(bytes.length);

        const fin = (await h.app.rpc("finishAttachment", { uploadId: begun.uploadId })) as { attachment: NoteAttachment };
        expect(fin.attachment).toEqual({ name: `local/${begun.uploadId}`, filename: "photo.png", type: "image/png", size: bytes.length });
        expect(existsSync(join(h.paths.uploadsDir, `${begun.uploadId}.bin`))).toBe(true);

        const local = (await h.app.rpc("getAttachment", { name: fin.attachment.name })) as { attachment: AttachmentData };
        expect(local.attachment.filename).toBe("photo.png");
        expect(local.attachment.type).toBe("image/png");
        expect(local.attachment.size).toBe(bytes.length);
        expect(base64ToBytes(local.attachment.content)).toEqual(bytes);

        const created = (await h.app.rpc("createNote", { content: "", attachments: [begun.uploadId] })) as { note: Note };
        expect(created.note.content).toBe("");
        expect(created.note.attachments).toEqual([fin.attachment]);
        expect(created.note.syncState).toBe("pending");

        // The same upload cannot be attached to a second note.
        await expect(h.app.rpc("createNote", { content: "dupe", attachments: [begun.uploadId] })).rejects.toMatchObject({
            code: "invalid_input",
            message: "Attachment is already attached to another note",
        });

        await h.app.syncNow();
        const memo = fake.getMemoDirect(created.note.id);
        expect(memo).toBeTruthy();
        expect(memo!.content).toBe("");
        expect(memo!.attachments).toHaveLength(1);
        const serverAtt = memo!.attachments[0];
        expect(serverAtt.name).toMatch(/^attachments\/att-/);
        expect(serverAtt).toMatchObject({ filename: "photo.png", type: "image/png", size: bytes.length });
        const stored = fake.attachmentsFor(created.note.id);
        expect(stored).toHaveLength(1);
        expect(Buffer.from(stored[0].bytes)).toEqual(Buffer.from(bytes));

        const notes = ((await h.app.rpc("listNotes", {})) as { notes: Note[] }).notes;
        expect(notes[0].syncState).toBe("synced");
        expect(notes[0].attachments).toEqual([serverAtt]);

        // The staged upload is gone once Memos owns the bytes.
        expect(existsSync(join(h.paths.uploadsDir, `${begun.uploadId}.bin`))).toBe(false);
        await expect(h.app.rpc("getAttachment", { name: `local/${begun.uploadId}` })).rejects.toMatchObject({ code: "not_found" });

        // Server attachments are proxied from Memos with auth and metadata.
        const fetched = (await h.app.rpc("getAttachment", { name: serverAtt.name })) as { attachment: AttachmentData };
        expect(fetched.attachment).toMatchObject({ name: serverAtt.name, filename: "photo.png", type: "image/png", size: bytes.length });
        expect(base64ToBytes(fetched.attachment.content)).toEqual(bytes);
        expect(fake.requests.some(r => r.method === "GET" && r.path.startsWith(`/file/attachments/`) && r.hasAuth)).toBe(true);

        // A second sync is a no-op: no duplicate attachment upload.
        await h.app.syncNow();
        expect(fake.attachmentsFor(created.note.id)).toHaveLength(1);
        expect(fake.memos.get(created.note.id)?.attachments).toHaveLength(1);
    });

    it("validates upload input and state transitions", async () => {
        const { h } = seededApp();
        await expect(h.app.rpc("beginAttachment", { filename: 123 })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("beginAttachment", { filename: "x".repeat(1100) })).rejects.toMatchObject({ code: "invalid_input" });
        // Empty filenames fall back to a safe name instead of failing.
        const fallback = (await h.app.rpc("beginAttachment", { filename: "" })) as { uploadId: string; attachment: NoteAttachment };
        expect(fallback.attachment.filename).toBe("file");
        await h.app.rpc("cancelAttachment", { uploadId: fallback.uploadId });
        await expect(h.app.rpc("beginAttachment", { filename: "a.png", type: "not a mime" })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("beginAttachment", { filename: "a.png", size: MAX_ATTACHMENT_BYTES + 1 })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("beginAttachment", { filename: "a.png", size: -1 })).rejects.toMatchObject({ code: "invalid_input" });

        const begun = (await h.app.rpc("beginAttachment", { filename: "a.txt", type: "text/plain", size: 2 })) as { uploadId: string };
        await expect(h.app.rpc("appendAttachment", { uploadId: begun.uploadId, data: "!!!notbase64" })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("appendAttachment", {
            uploadId: begun.uploadId,
            data: bytesToBase64(new Uint8Array(MAX_UPLOAD_CHUNK_BYTES + 1)),
        })).rejects.toMatchObject({ code: "invalid_input" });
        // Exceeds declared size.
        await expect(h.app.rpc("appendAttachment", {
            uploadId: begun.uploadId,
            data: bytesToBase64(new Uint8Array([1, 2, 3])),
        })).rejects.toMatchObject({ code: "invalid_input", message: "File is larger than its declared size" });

        await h.app.rpc("appendAttachment", { uploadId: begun.uploadId, data: bytesToBase64(new Uint8Array([1, 2])) });
        await h.app.rpc("finishAttachment", { uploadId: begun.uploadId });
        // Finished uploads are immutable.
        await expect(h.app.rpc("appendAttachment", { uploadId: begun.uploadId, data: bytesToBase64(new Uint8Array([3])) })).rejects.toMatchObject({
            code: "invalid_input",
            message: "Upload is already finished",
        });
        // Finishing twice is idempotent.
        const finAgain = (await h.app.rpc("finishAttachment", { uploadId: begun.uploadId })) as { attachment: NoteAttachment };
        expect(finAgain.attachment.size).toBe(2);

        await expect(h.app.rpc("appendAttachment", { uploadId: "missing-upload", data: "" })).rejects.toMatchObject({ code: "not_found" });
        await expect(h.app.rpc("finishAttachment", { uploadId: "missing-upload" })).rejects.toMatchObject({ code: "not_found" });
        await expect(h.app.rpc("appendAttachment", { uploadId: "../evil", data: "" })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("finishAttachment", { uploadId: 5 })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("getAttachment", { name: "nonsense" })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("getAttachment", { name: "local/../evil" })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("getAttachment", { name: 42 })).rejects.toMatchObject({ code: "invalid_input" });

        // Cancelling removes staged bytes and makes the upload unusable.
        const cancelled = (await h.app.rpc("beginAttachment", { filename: "c.txt" })) as { uploadId: string };
        expect(await h.app.rpc("cancelAttachment", { uploadId: cancelled.uploadId })).toEqual({ ok: true });
        await expect(h.app.rpc("finishAttachment", { uploadId: cancelled.uploadId })).rejects.toMatchObject({ code: "not_found" });
        await expect(h.app.rpc("getAttachment", { name: `local/${cancelled.uploadId}` })).rejects.toMatchObject({ code: "not_found" });
        expect(existsSync(join(h.paths.uploadsDir, `${cancelled.uploadId}.bin`))).toBe(false);
    });

    it("validates createNote attachment lists", async () => {
        const { h } = seededApp();
        const { uploadId } = await uploadViaRpc(h, "note.txt", "text/plain", new Uint8Array([1, 2, 3]));
        await expect(h.app.rpc("createNote", { content: "x", attachments: "nope" })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("createNote", { content: "x", attachments: ["../bad"] })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("createNote", { content: "x", attachments: [42] })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("createNote", { content: "x", attachments: Array.from({ length: 11 }, () => uploadId) })).rejects.toMatchObject({
            code: "invalid_input",
            message: "Too many attachments (max 10)",
        });
        await expect(h.app.rpc("createNote", { content: "x", attachments: ["not-a-real-upload"] })).rejects.toMatchObject({
            code: "invalid_input",
            message: "Attachment upload was not found (upload it first)",
        });
        await expect(h.app.rpc("createNote", { content: "", attachments: [] })).rejects.toMatchObject({
            code: "invalid_input",
            message: "Note cannot be empty",
        });
        // A failed createNote does not claim the upload, so it can still be used.
        const ok = (await h.app.rpc("createNote", { content: "ok", attachments: [uploadId, uploadId] })) as { note: Note };
        expect(ok.note.attachments).toHaveLength(1);
    });

    it("keeps the local upload when pushing to Memos fails, then retries successfully", async () => {
        const { fake, h } = seededApp();
        const bytes = new Uint8Array([9, 8, 7, 6]);
        const { uploadId, attachment } = await uploadViaRpc(h, "retry.png", "image/png", bytes);
        // Persist the fault across the background sync kicks triggered by createNote.
        fake.fault({ method: "POST", pathIncludes: "/api/attachments", status: 500, body: { code: 2, message: "disk full on memos" }, times: 50 });
        const created = (await h.app.rpc("createNote", { content: "retry note", attachments: [uploadId] })) as { note: Note };

        const report = await h.app.syncNow();
        expect(report.ok).toBe(true);
        expect(fake.attachmentsFor(created.note.id)).toHaveLength(0);
        let note = ((await h.app.rpc("listNotes", {})) as { notes: Note[] }).notes[0];
        expect(note.syncState).toBe("error");
        expect(note.error).toContain("disk full on memos");
        expect(note.attachments).toEqual([attachment]);
        expect(existsSync(join(h.paths.uploadsDir, `${uploadId}.bin`))).toBe(true);

        fake.clearFaults();
        const afterRetry = await h.app.syncNow();
        expect(afterRetry.ok).toBe(true);
        note = ((await h.app.rpc("listNotes", {})) as { notes: Note[] }).notes[0];
        expect(note.syncState).toBe("synced");
        expect(note.attachments).toHaveLength(1);
        expect(note.attachments[0].name).toMatch(/^attachments\/att-/);
        expect(fake.attachmentsFor(created.note.id)).toHaveLength(1);
        expect(Buffer.from(fake.attachmentsFor(created.note.id)[0].bytes)).toEqual(Buffer.from(bytes));
        expect(existsSync(join(h.paths.uploadsDir, `${uploadId}.bin`))).toBe(false);
    });

    it("reports an error on the note when staged bytes disappeared before sync", async () => {
        const { fake, h } = seededApp();
        const { uploadId, attachment } = await uploadViaRpc(h, "gone.png", "image/png", new Uint8Array([1, 2]));
        const created = (await h.app.rpc("createNote", { content: "gone", attachments: [uploadId] })) as { note: Note };
        rmSync(join(h.paths.uploadsDir, `${uploadId}.bin`), { force: true });

        await h.app.syncNow();
        expect(fake.attachmentsFor(created.note.id)).toHaveLength(0);
        const note = ((await h.app.rpc("listNotes", {})) as { notes: Note[] }).notes[0];
        expect(note.syncState).toBe("error");
        expect(note.error).toContain("missing from the upload store");
        expect(note.attachments).toEqual([attachment]);
    });

    it("pulls externally added Memos attachments and serves their bytes", async () => {
        const { fake, h } = seededApp();
        const created = (await h.app.rpc("createNote", { content: "external attach" })) as { note: Note };
        await h.app.syncNow();
        const file = fake.addAttachmentDirect(created.note.id, {
            filename: "diagram.svg",
            type: "image/svg+xml",
            bytes: Buffer.from("<svg></svg>", "utf8"),
        })!;
        await h.app.syncNow();
        const note = ((await h.app.rpc("listNotes", {})) as { notes: Note[] }).notes.find(n => n.id === created.note.id)!;
        expect(note.attachments).toEqual([
            { name: `attachments/${file.uid}`, filename: "diagram.svg", type: "image/svg+xml", size: 11 },
        ]);
        const fetched = (await h.app.rpc("getAttachment", { name: `attachments/${file.uid}` })) as { attachment: AttachmentData };
        expect(fetched.attachment.filename).toBe("diagram.svg");
        expect(Buffer.from(base64ToBytes(fetched.attachment.content)).toString("utf8")).toBe("<svg></svg>");
    });

    it("surfaces Memos unavailability and not-found when fetching a server attachment", async () => {
        const { fake, h } = seededApp();
        const created = (await h.app.rpc("createNote", { content: "x" })) as { note: Note };
        await h.app.syncNow();
        const file = fake.addAttachmentDirect(created.note.id, { filename: "a.txt", type: "text/plain", bytes: Buffer.from("hi") })!;
        const name = `attachments/${file.uid}`;
        fake.fault({ method: "GET", pathIncludes: "/file/attachments/", status: 404, body: { code: 5, message: "attachment not found" } });
        await expect(h.app.rpc("getAttachment", { name })).rejects.toMatchObject({ code: "not_found" });
        fake.fault({ method: "GET", pathIncludes: "/file/attachments/", network: true });
        await expect(h.app.rpc("getAttachment", { name })).rejects.toMatchObject({ code: "memos_unavailable" });
        const ok = (await h.app.rpc("getAttachment", { name })) as { attachment: AttachmentData };
        expect(ok.attachment.content).toBe(Buffer.from("hi").toString("base64"));
    });
});

describe("UploadStore", () => {
    function storeAt(nowRef: { t: number }) {
        const dir = mkdtempSync(join(tmpdir(), "mn-uploads-"));
        dirs.push(dir);
        const store = new UploadStore(dir, { now: () => nowRef.t, ttlMs: 1000 });
        return { dir, store };
    }

    it("prunes only unreferenced uploads older than the TTL", async () => {
        const now = { t: 10_000 };
        const { dir, store } = storeAt(now);
        const a = await store.begin({ filename: "a.txt", type: "text/plain", size: 1 });
        await store.append(a.uploadId, new Uint8Array([1]));
        await store.finish(a.uploadId);
        now.t = 10_400;
        const b = await store.begin({ filename: "b.txt", type: "text/plain", size: 1 });
        await store.append(b.uploadId, new Uint8Array([2]));
        await store.finish(b.uploadId);
        now.t = 10_500;
        const c = await store.begin({ filename: "c.txt", type: "text/plain", size: 1 });
        await store.append(c.uploadId, new Uint8Array([3]));
        await store.finish(c.uploadId);
        now.t = 11_000;

        // `a` is exactly TTL old and unreferenced -> removed; `c` is kept because it's referenced.
        const removed = await store.cleanup(new Set([c.uploadId]));
        expect(removed).toBe(1);
        expect(await store.read(a.uploadId)).toBeNull();
        expect(existsSync(join(dir, `${a.uploadId}.bin`))).toBe(false);
        expect(existsSync(join(dir, `${a.uploadId}.json`))).toBe(false);
        expect((await store.read(b.uploadId))?.attachment.size).toBe(1);
        expect((await store.read(c.uploadId))?.attachment.size).toBe(1);

        // Once unreferenced and past TTL, the remaining uploads are pruned too.
        now.t = 12_000;
        expect(await store.cleanup(new Set())).toBe(2);
        expect(await store.read(b.uploadId)).toBeNull();
        expect(await store.read(c.uploadId)).toBeNull();
    });

    it("serializes concurrent appends and reports upload metadata", async () => {
        const now = { t: 1_000 };
        const { store } = storeAt(now);
        const begun = await store.begin({ filename: "conc.bin", type: "application/octet-stream", size: 0 });
        await Promise.all([
            store.append(begun.uploadId, new Uint8Array([1, 1, 1])),
            store.append(begun.uploadId, new Uint8Array([2, 2, 2])),
        ]);
        const fin = await store.finish(begun.uploadId);
        expect(fin.size).toBe(6);
        const read = await store.read(begun.uploadId);
        expect(read).not.toBeNull();
        expect(read!.bytes.length).toBe(6);
        expect([...read!.bytes].sort()).toEqual([1, 1, 1, 2, 2, 2]);
    });
});

describe("mergeAttachments", () => {
    it("keeps pending local uploads, updates server metadata and drops stale server entries", () => {
        const server: NoteAttachment[] = [
            { name: "attachments/a", filename: "a.png", type: "image/png", size: 10 },
            { name: "attachments/new", filename: "new.txt", type: "text/plain", size: 3 },
        ];
        const local: NoteAttachment[] = [
            { name: "local/up-1", filename: "pending.png", type: "image/png", size: 5 },
            { name: "attachments/a", filename: "old-name.png", type: "image/png", size: 1 },
            { name: "attachments/removed", filename: "removed.png", type: "image/png", size: 2 },
        ];
        expect(mergeAttachments(server, local)).toEqual([
            { name: "local/up-1", filename: "pending.png", type: "image/png", size: 5 },
            { name: "attachments/a", filename: "a.png", type: "image/png", size: 10 },
            { name: "attachments/new", filename: "new.txt", type: "text/plain", size: 3 },
        ]);
    });
});

describe("integration: fetchRemoteImage", () => {
    function remoteApp(fetchImpl: typeof fetch): AppHarness {
        return appFor({ app: { fetchImpl } });
    }

    it("downloads a linked image through the core with safe fetch options", async () => {
        const calls: Array<{ url: string; init: RequestInit }> = [];
        const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
        const h = remoteApp((async (input, init) => {
            calls.push({ url: String(input), init: init ?? {} });
            return new Response(png, {
                status: 200,
                headers: { "Content-Type": "IMAGE/PNG; charset=binary", "Content-Length": String(png.length) },
            });
        }) as typeof fetch);

        const { image } = (await h.app.rpc("fetchRemoteImage", {
            url: "https://cdn.example.com/photos/sunset?size=large",
        })) as { image: { filename: string; type: string; size: number; content: string } };
        expect(image).toEqual({
            filename: "sunset.png",
            type: "image/png",
            size: png.length,
            content: Buffer.from(png).toString("base64"),
        });
        expect(calls).toHaveLength(1);
        expect(calls[0].url).toBe("https://cdn.example.com/photos/sunset?size=large");
        expect(calls[0].init.method).toBe("GET");
        expect(calls[0].init.redirect).toBe("follow");
        expect(new Headers(calls[0].init.headers).get("accept")).toBe("image/*,*/*;q=0.5");
        expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
    });

    it("sniffs image bytes when the content type is missing or generic and strips path tricks", async () => {
        const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
        const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2]);
        const h = remoteApp((async (input) => {
            const url = String(input);
            if (url.includes("logo")) return new Response(webp, { status: 200 });
            return new Response(jpeg, { status: 200, headers: { "Content-Type": "application/octet-stream" } });
        }) as typeof fetch);

        const sniffed = (await h.app.rpc("fetchRemoteImage", {
            url: "https://cdn.example.com/dir/evil%2F..%5Cphoto",
        })) as { image: { filename: string; type: string; size: number; content: string } };
        expect(sniffed.image).toEqual({
            filename: "photo.jpg",
            type: "image/jpeg",
            size: jpeg.length,
            content: Buffer.from(jpeg).toString("base64"),
        });

        const noHeader = (await h.app.rpc("fetchRemoteImage", {
            url: "https://cdn.example.com/files/logo",
        })) as { image: { filename: string; type: string; size: number; content: string } };
        expect(noHeader.image.filename).toBe("logo.webp");
        expect(noHeader.image.type).toBe("image/webp");
        expect(noHeader.image.size).toBe(webp.length);
        expect(noHeader.image.content).toBe(Buffer.from(webp).toString("base64"));

        const keepExt = (await h.app.rpc("fetchRemoteImage", {
            url: "https://cdn.example.com/files/logo.webp",
        })) as { image: { filename: string; type: string; size: number } };
        expect(keepExt.image.filename).toBe("logo.webp");
        expect(keepExt.image.type).toBe("image/webp");
    });

    it("validates the image URL before making any request", async () => {
        let calls = 0;
        const h = remoteApp((async () => {
            calls++;
            return new Response("");
        }) as typeof fetch);
        const expectInvalid = async (params: unknown, message: string) => {
            await expect(h.app.rpc("fetchRemoteImage", params)).rejects.toMatchObject({ code: "invalid_input", message });
        };
        await expectInvalid({}, "Image URL is required");
        await expectInvalid({ url: "   " }, "Image URL is required");
        await expectInvalid({ url: 123 }, "Image URL is required");
        await expectInvalid({ url: `https://cdn.example.com/${"a".repeat(4097)}` }, "Image URL is too long");
        await expectInvalid({ url: "not a url" }, "That link isn't a valid URL");
        await expectInvalid({ url: "ftp://example.com/photo.png" }, "Image URL must be http or https");
        await expectInvalid({ url: "file:///C:/secret.png" }, "Image URL must be http or https");
        await expectInvalid({ url: "https://user:pass@example.com/photo.png" }, "Image URL must not contain credentials");
        await expectInvalid({ url: "https://user@example.com/photo.png" }, "Image URL must not contain credentials");
        expect(calls).toBe(0);
    });

    it("maps remote HTTP and network failures to clear RPC errors", async () => {
        let mode = "network";
        const h = remoteApp((async () => {
            if (mode === "network") throw new TypeError("Failed to fetch");
            if (mode === "timeout") throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
            if (mode === "abort") throw Object.assign(new Error("aborted"), { name: "AbortError" });
            if (mode === "404") return new Response("nope", { status: 404 });
            if (mode === "500") return new Response("boom", { status: 500 });
            if (mode === "html") return new Response("<html></html>", { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
            if (mode === "huge-header") {
                return new Response(new Uint8Array([1]), {
                    status: 200,
                    headers: { "Content-Type": "image/png", "Content-Length": String(MAX_ATTACHMENT_BYTES + 1) },
                });
            }
            if (mode === "empty") return new Response(new Uint8Array(0), { status: 200, headers: { "Content-Type": "image/png" } });
            return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
        }) as typeof fetch);
        const url = "https://cdn.example.com/pic.png";
        const expectErr = async (m: string, code: string, message: string) => {
            mode = m;
            await expect(h.app.rpc("fetchRemoteImage", { url })).rejects.toMatchObject({ code, message });
        };
        await expectErr("network", "internal", "Couldn't load that image from the link");
        await expectErr("timeout", "internal", "That image link timed out");
        await expectErr("abort", "internal", "That image link timed out");
        await expectErr("404", "not_found", "Image not found at that link");
        await expectErr("500", "internal", "Couldn't load that image (HTTP 500)");
        await expectErr("html", "invalid_input", "That link isn't an image");
        await expectErr("huge-header", "invalid_input", "Image is too large (max 10 MB)");
        await expectErr("empty", "invalid_input", "That link returned an empty file");
        mode = "not-image-bytes";
        await expect(h.app.rpc("fetchRemoteImage", { url: "https://cdn.example.com/readme.txt" })).rejects.toMatchObject({
            code: "invalid_input",
            message: "That link isn't an image",
        });
    });

    it("aborts oversized image streams and reports interrupted bodies", async () => {
        let cancelled = false;
        const big = remoteApp((async (input) => {
            if (!String(input).includes("big.png")) throw new TypeError("offline");
            return new Response(new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new Uint8Array(MAX_ATTACHMENT_BYTES + 1));
                },
                cancel() {
                    cancelled = true;
                },
            }), { status: 200, headers: { "Content-Type": "image/png" } });
        }) as typeof fetch);
        await expect(big.app.rpc("fetchRemoteImage", { url: "https://cdn.example.com/big.png" })).rejects.toMatchObject({
            code: "invalid_input",
            message: "Image is too large (max 10 MB)",
        });
        expect(cancelled).toBe(true);

        const cut = remoteApp((async (input) => {
            if (!String(input).includes("cut.png")) throw new TypeError("offline");
            return new Response(new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.error(new Error("connection reset"));
                },
            }), { status: 200, headers: { "Content-Type": "image/png" } });
        }) as typeof fetch);
        await expect(cut.app.rpc("fetchRemoteImage", { url: "https://cdn.example.com/cut.png" })).rejects.toMatchObject({
            code: "internal",
            message: "Couldn't finish loading that image",
        });

        // Fallback for responses without a readable body stream.
        const stubApp = remoteApp((async (input) => {
            if (!String(input).includes("cut2.png")) throw new TypeError("offline");
            return {
                ok: true,
                status: 200,
                headers: new Headers({ "Content-Type": "image/png" }),
                body: null,
                arrayBuffer: async () => { throw new Error("socket closed"); },
            } as unknown as Response;
        }) as typeof fetch);
        await expect(stubApp.app.rpc("fetchRemoteImage", { url: "https://cdn.example.com/cut2.png" })).rejects.toMatchObject({
            code: "internal",
            message: "Couldn't finish loading that image",
        });
    });

    it("downloads a real GIF over local HTTP with the default fetch (no mocked fetch)", async () => {
        const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
        const server = http.createServer((req, res) => {
            if (req.url === "/gif.gif") {
                res.writeHead(200, { "Content-Type": "image/gif", "Content-Length": String(gif.length) });
                res.end(gif);
            } else {
                res.writeHead(404, { "Content-Type": "text/plain" });
                res.end("missing");
            }
        });
        await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
        const port = (server.address() as { port: number }).port;
        try {
            const h = appFor();
            const { image } = (await h.app.rpc("fetchRemoteImage", {
                url: `http://127.0.0.1:${port}/gif.gif`,
            })) as { image: { filename: string; type: string; size: number; content: string } };
            expect(image).toEqual({
                filename: "gif.gif",
                type: "image/gif",
                size: gif.length,
                content: gif.toString("base64"),
            });
            await expect(h.app.rpc("fetchRemoteImage", {
                url: `http://127.0.0.1:${port}/missing.gif`,
            })).rejects.toMatchObject({ code: "not_found", message: "Image not found at that link" });
        } finally {
            await new Promise<void>(resolve => server.close(() => resolve()));
        }
    });
});

describe("integration: replaceAttachment", () => {
    it("replaces a local staged image attachment in place and consumes the replacement upload", async () => {
        const { fake, h } = seededApp();
        fake.setOffline(true);
        const original = await uploadViaRpc(h, "sketch.jpg", "image/jpeg", new Uint8Array([1, 2, 3]));
        const created = (await h.app.rpc("createNote", { content: "local pic", attachments: [original.uploadId] })) as { note: Note };
        expect(created.note.attachments).toEqual([original.attachment]);
        // Let the kicked background sync settle while Memos is unreachable so
        // the note stays staged locally, then bring Memos back.
        await h.app.syncNow();
        fake.setOffline(false);
        const localName = `local/${original.uploadId}`;
        expect(created.note.attachments[0]).toEqual({ name: localName, filename: "sketch.jpg", type: "image/jpeg", size: 3 });

        const replacementBytes = new Uint8Array([137, 80, 78, 71]);
        const replacement = await uploadViaRpc(h, "redraw.png", "image/png", replacementBytes);
        const res = (await h.app.rpc("replaceAttachment", {
            name: localName,
            uploadId: replacement.uploadId,
        })) as { attachment: NoteAttachment; note: Note };
        expect(res.attachment).toEqual({ name: localName, filename: "redraw.png", type: "image/png", size: 4 });
        expect(res.note.content).toBe("local pic");
        expect(res.note.attachments).toEqual([res.attachment]);

        // The staged replacement is consumed, while the original local
        // attachment now holds the new bytes under the same name/upload id.
        expect(existsSync(join(h.paths.uploadsDir, `${replacement.uploadId}.bin`))).toBe(false);
        await expect(h.app.rpc("finishAttachment", { uploadId: replacement.uploadId })).rejects.toMatchObject({ code: "not_found" });
        const stored = (await h.app.rpc("getAttachment", { name: localName })) as { attachment: AttachmentData };
        expect(stored.attachment).toMatchObject({ name: localName, filename: "redraw.png", type: "image/png", size: 4 });
        expect(base64ToBytes(stored.attachment.content)).toEqual(replacementBytes);
        const notes = ((await h.app.rpc("listNotes", {})) as { notes: Note[] }).notes;
        expect(notes.find(n => n.id === created.note.id)!.attachments).toEqual([res.attachment]);

        // A later sync pushes the edited bytes to Memos.
        await h.app.syncNow();
        const pushed = fake.attachmentsFor(created.note.id);
        expect(pushed).toHaveLength(1);
        expect(pushed[0]).toMatchObject({ filename: "redraw.png", type: "image/png" });
        expect(Buffer.from(pushed[0].bytes)).toEqual(Buffer.from(replacementBytes));
        const synced = ((await h.app.rpc("listNotes", {})) as { notes: Note[] }).notes.find(n => n.id === created.note.id)!;
        expect(synced.syncState).toBe("synced");
        expect(synced.attachments[0]).toMatchObject({ filename: "redraw.png", type: "image/png", size: 4 });
    });

    it("replaces a server image attachment in place and keeps it after resync", async () => {
        const { fake, h } = seededApp();
        const created = (await h.app.rpc("createNote", { content: "server pic" })) as { note: Note };
        await h.app.syncNow();
        const file = fake.addAttachmentDirect(created.note.id, {
            filename: "original.png",
            type: "image/png",
            bytes: Buffer.from([1, 2, 3]),
        })!;
        await h.app.syncNow();
        const name = `attachments/${file.uid}`;
        let note = ((await h.app.rpc("listNotes", {})) as { notes: Note[] }).notes.find(n => n.id === created.note.id)!;
        expect(note.attachments).toEqual([{ name, filename: "original.png", type: "image/png", size: 3 }]);

        const bytes = new Uint8Array([137, 80, 78, 71, 9]);
        const replacement = await uploadViaRpc(h, "edited.png", "image/png", bytes);
        const res = (await h.app.rpc("replaceAttachment", {
            name,
            uploadId: replacement.uploadId,
        })) as { attachment: NoteAttachment; note: Note };
        expect(res.attachment).toEqual({ name, filename: "edited.png", type: "image/png", size: 5 });
        expect(res.note.attachments).toEqual([res.attachment]);
        expect(fake.attachments.get(file.uid)).toMatchObject({ filename: "edited.png", type: "image/png" });
        expect(Buffer.from(fake.attachments.get(file.uid)!.bytes)).toEqual(Buffer.from(bytes));
        expect(fake.getMemoDirect(created.note.id)!.attachments).toEqual([res.attachment]);
        expect(existsSync(join(h.paths.uploadsDir, `${replacement.uploadId}.bin`))).toBe(false);
        await expect(h.app.rpc("finishAttachment", { uploadId: replacement.uploadId })).rejects.toMatchObject({ code: "not_found" });

        const got = (await h.app.rpc("getAttachment", { name })) as { attachment: AttachmentData };
        expect(got.attachment).toMatchObject({ name, filename: "edited.png", type: "image/png", size: 5 });
        expect(base64ToBytes(got.attachment.content)).toEqual(bytes);

        // A later sync does not revert the edited metadata or duplicate the file.
        await h.app.syncNow();
        note = ((await h.app.rpc("listNotes", {})) as { notes: Note[] }).notes.find(n => n.id === created.note.id)!;
        expect(note.attachments).toEqual([res.attachment]);
        expect(note.syncState).toBe("synced");
        expect(fake.attachmentsFor(created.note.id)).toHaveLength(1);
        expect(Buffer.from(fake.attachmentsFor(created.note.id)[0].bytes)).toEqual(Buffer.from(bytes));
    });

    it("rejects invalid replacement requests and cleans up the staged upload", async () => {
        const { h } = seededApp();
        await expect(h.app.rpc("replaceAttachment", { uploadId: "up-1" })).rejects.toMatchObject({
            code: "invalid_input",
            message: "Invalid attachment name",
        });
        await expect(h.app.rpc("replaceAttachment", { name: "", uploadId: "up-1" })).rejects.toMatchObject({
            code: "invalid_input",
            message: "Invalid attachment name",
        });
        await expect(h.app.rpc("replaceAttachment", { name: "attachments/att-1", uploadId: "../evil" })).rejects.toMatchObject({
            code: "invalid_input",
            message: "Invalid upload id",
        });
        await expect(h.app.rpc("replaceAttachment", { name: "attachments/att-1", uploadId: "missing-upload" })).rejects.toMatchObject({
            code: "not_found",
            message: "Upload not found",
        });

        const empty = await uploadViaRpc(h, "empty.png", "image/png", new Uint8Array(0));
        await expect(h.app.rpc("replaceAttachment", { name: "attachments/att-1", uploadId: empty.uploadId })).rejects.toMatchObject({
            code: "invalid_input",
            message: "Attachment is empty",
        });
        expect(existsSync(join(h.paths.uploadsDir, `${empty.uploadId}.bin`))).toBe(false);
        await expect(h.app.rpc("finishAttachment", { uploadId: empty.uploadId })).rejects.toMatchObject({ code: "not_found" });

        const text = await uploadViaRpc(h, "notes.txt", "text/plain", new Uint8Array([1, 2, 3]));
        await expect(h.app.rpc("replaceAttachment", { name: "attachments/att-1", uploadId: text.uploadId })).rejects.toMatchObject({
            code: "invalid_input",
            message: "Only images can be replaced in place",
        });
        expect(existsSync(join(h.paths.uploadsDir, `${text.uploadId}.bin`))).toBe(false);
        await expect(h.app.rpc("finishAttachment", { uploadId: text.uploadId })).rejects.toMatchObject({ code: "not_found" });

        const orphan = await uploadViaRpc(h, "orphan.png", "image/png", new Uint8Array([1, 2, 3]));
        await expect(h.app.rpc("replaceAttachment", { name: "attachments/att-missing", uploadId: orphan.uploadId })).rejects.toMatchObject({
            code: "not_found",
            message: "Attachment not found",
        });
        expect(existsSync(join(h.paths.uploadsDir, `${orphan.uploadId}.bin`))).toBe(false);
        await expect(h.app.rpc("finishAttachment", { uploadId: orphan.uploadId })).rejects.toMatchObject({ code: "not_found" });
    });

    it("does not discard a staged upload that is still attached to a note", async () => {
        const { fake, h } = seededApp();
        fake.setOffline(true);
        const original = await uploadViaRpc(h, "original.png", "image/png", new Uint8Array([1, 2, 3]));
        const created = (await h.app.rpc("createNote", { content: "local", attachments: [original.uploadId] })) as { note: Note };
        await h.app.syncNow();
        fake.setOffline(false);
        const name = `local/${original.uploadId}`;

        await expect(h.app.rpc("replaceAttachment", { name, uploadId: original.uploadId })).rejects.toMatchObject({
            code: "invalid_input",
            message: "Replacement upload must be new",
        });
        const got = (await h.app.rpc("getAttachment", { name })) as { attachment: AttachmentData };
        expect(base64ToBytes(got.attachment.content)).toEqual(new Uint8Array([1, 2, 3]));
        expect(got.attachment.filename).toBe("original.png");
        expect(existsSync(join(h.paths.uploadsDir, `${original.uploadId}.bin`))).toBe(true);
        const note = ((await h.app.rpc("listNotes", {})) as { notes: Note[] }).notes.find(n => n.id === created.note.id)!;
        expect(note.attachments).toEqual([{ name, filename: "original.png", type: "image/png", size: 3 }]);
    });

    it("surfaces Memos failures when replacing a server attachment and cleans up the upload", async () => {
        const { fake, h } = seededApp();
        const created = (await h.app.rpc("createNote", { content: "server pic" })) as { note: Note };
        await h.app.syncNow();
        const file = fake.addAttachmentDirect(created.note.id, {
            filename: "original.png",
            type: "image/png",
            bytes: Buffer.from([1, 2, 3]),
        })!;
        await h.app.syncNow();
        const name = `attachments/${file.uid}`;
        const originalAttachments = [{ name, filename: "original.png", type: "image/png", size: 3 }];

        const diskFull = await uploadViaRpc(h, "edit.png", "image/png", new Uint8Array([4, 5]));
        fake.fault({ method: "POST", pathIncludes: "/api/attachments:upload", status: 500, body: { code: 2, message: "disk full on memos" } });
        await expect(h.app.rpc("replaceAttachment", { name, uploadId: diskFull.uploadId })).rejects.toMatchObject({
            code: "memos_unavailable",
        });
        expect(existsSync(join(h.paths.uploadsDir, `${diskFull.uploadId}.bin`))).toBe(false);

        const offline = await uploadViaRpc(h, "edit.png", "image/png", new Uint8Array([4, 5]));
        fake.fault({ method: "POST", pathIncludes: "/api/attachments:upload", network: true });
        await expect(h.app.rpc("replaceAttachment", { name, uploadId: offline.uploadId })).rejects.toMatchObject({
            code: "memos_unavailable",
        });
        expect(existsSync(join(h.paths.uploadsDir, `${offline.uploadId}.bin`))).toBe(false);

        const gone = await uploadViaRpc(h, "edit.png", "image/png", new Uint8Array([4, 5]));
        fake.fault({ method: "POST", pathIncludes: "/api/attachments:upload", status: 404, body: { code: 5, message: "attachment not found" } });
        await expect(h.app.rpc("replaceAttachment", { name, uploadId: gone.uploadId })).rejects.toMatchObject({
            code: "not_found",
            message: "Attachment not found",
        });
        expect(existsSync(join(h.paths.uploadsDir, `${gone.uploadId}.bin`))).toBe(false);

        // Nothing changed on the server or in the local note after the failures.
        expect(Buffer.from(fake.attachments.get(file.uid)!.bytes)).toEqual(Buffer.from([1, 2, 3]));
        expect(fake.getMemoDirect(created.note.id)!.attachments).toEqual(originalAttachments);
        const unchanged = ((await h.app.rpc("listNotes", {})) as { notes: Note[] }).notes.find(n => n.id === created.note.id)!;
        expect(unchanged.attachments).toEqual(originalAttachments);

        // A clean retry succeeds.
        const retry = await uploadViaRpc(h, "edit.png", "image/png", new Uint8Array([4, 5]));
        const res = (await h.app.rpc("replaceAttachment", { name, uploadId: retry.uploadId })) as { attachment: NoteAttachment; note: Note };
        expect(res.attachment).toEqual({ name, filename: "edit.png", type: "image/png", size: 2 });
        expect(Buffer.from(fake.attachments.get(file.uid)!.bytes)).toEqual(Buffer.from([4, 5]));
        expect(existsSync(join(h.paths.uploadsDir, `${retry.uploadId}.bin`))).toBe(false);
    });
});
