/**
 * Integration: local attachment upload staging (begin/append/finish/cancel/read),
 * createNote attachment claiming, sync push to Memos, server attachment fetch,
 * failure recovery and staged-upload cleanup.
 */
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
