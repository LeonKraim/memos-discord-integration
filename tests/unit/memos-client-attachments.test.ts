import { describe, expect, it } from "vitest";
import { MemosApiError, MemosClient, MemosNetworkError } from "../../src/core/memos-client.ts";
import { MAX_UPLOAD_CHUNK_BYTES } from "../../src/shared/protocol.ts";
import { FakeMemos, seedToken } from "../helpers/memos-bits.ts";

function setup(): { fake: FakeMemos; token: string; client: MemosClient } {
    const fake = new FakeMemos();
    const token = seedToken(fake);
    const client = new MemosClient({ baseUrl: fake.baseUrl, token, fetchImpl: fake.fetch });
    return { fake, token, client };
}

describe("MemosClient attachments", () => {
    it("uploads a base64 attachment to a memo and downloads its bytes with auth", async () => {
        const { fake, client } = setup();
        const memo = await client.createMemo({ uid: "memo-1", content: "with file" });
        const bytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
        const att = await client.createAttachment({
            memoUid: memo.uid,
            filename: "photo.png",
            type: "image/png",
            content: Buffer.from(bytes).toString("base64"),
        });
        expect(att.name).toBe("attachments/att-1");
        expect(att.filename).toBe("photo.png");
        expect(att.type).toBe("image/png");
        expect(att.size).toBe(7);
        const stored = fake.attachmentsFor("memo-1");
        expect(stored).toHaveLength(1);
        expect(Buffer.from(stored[0].bytes)).toEqual(Buffer.from(bytes));
        expect(fake.requests.find(r => r.method === "POST" && r.path === "/api/attachments")?.hasAuth).toBe(true);

        const downloaded = await client.getAttachmentFile("att-1");
        expect(Buffer.from(downloaded.bytes)).toEqual(Buffer.from(bytes));
        expect(downloaded.contentType).toBe("image/png");
        const getReq = fake.requests.find(r => r.method === "GET" && r.path === "/file/attachments/att-1");
        expect(getReq?.hasAuth).toBe(true);
    });

    it("falls back to the submitted filename/type when Memos omits them and normalizes short names", async () => {
        const fake = new FakeMemos();
        const token = seedToken(fake);
        let captured: Record<string, unknown> | undefined;
        const fetchImpl: typeof fetch = async (input, init) => {
            const url = String(input);
            if (url.startsWith(fake.baseUrl)) {
                if (url.endsWith("/api/attachments") && init?.method === "POST") {
                    captured = JSON.parse(String(init.body));
                    return new Response(JSON.stringify({ name: "att-9", filename: "", type: "" }), {
                        status: 200,
                        headers: { "Content-Type": "application/json" },
                    });
                }
            }
            return fake.fetch(input, init);
        };
        const client = new MemosClient({ baseUrl: fake.baseUrl, token, fetchImpl });
        const att = await client.createAttachment({ memoUid: "m1", filename: "doc.pdf", type: "application/pdf", content: "AAAA" });
        expect(captured).toEqual({ filename: "doc.pdf", type: "application/pdf", content: "AAAA", memo: "memos/m1" });
        expect(att).toEqual({ name: "attachments/att-9", filename: "doc.pdf", type: "application/pdf", size: 0 });
    });

    it("throws MemosApiError for rejected uploads, unknown attachments and auth failures", async () => {
        const { fake, client } = setup();
        await expect(client.createAttachment({ memoUid: "missing", filename: "a.txt", type: "text/plain", content: "QQ==" })).rejects.toMatchObject({
            name: "MemosApiError",
            status: 404,
        });
        expect(MemosClient.isNotFound(
            await client.createAttachment({ memoUid: "missing", filename: "a.txt", type: "text/plain", content: "QQ==" }).catch(e => e),
        )).toBe(true);

        const memo = await client.createMemo({ uid: "m2", content: "hi" });
        fake.fault({ method: "POST", pathIncludes: "/api/attachments", status: 500, body: { code: 2, message: "disk full" } });
        await expect(client.createAttachment({ memoUid: memo.uid, filename: "a.txt", type: "text/plain", content: "QQ==" })).rejects.toMatchObject({
            status: 500,
            apiMessage: "disk full",
        });

        fake.fault({ method: "POST", pathIncludes: "/api/attachments", status: 200, rawBody: JSON.stringify({ bogus: true }) });
        await expect(client.createAttachment({ memoUid: memo.uid, filename: "a.txt", type: "text/plain", content: "QQ==" })).rejects.toMatchObject({
            status: 502,
            apiMessage: "Memos returned an unexpected attachment response",
        });

        await expect(client.getAttachmentFile("nope")).rejects.toMatchObject({ status: 404 });
        const err = await client.getAttachmentFile("nope").catch(e => e);
        expect(MemosClient.isNotFound(err)).toBe(true);

        const noAuth = new MemosClient({ baseUrl: fake.baseUrl, token: "", fetchImpl: fake.fetch });
        const unauth = await noAuth.getAttachmentFile("att-1").catch(e => e);
        expect(unauth).toBeInstanceOf(MemosApiError);
        expect(MemosClient.isAuthError(unauth)).toBe(true);
    });

    it("wraps network failures for attachment downloads", async () => {
        const fake = new FakeMemos();
        const token = seedToken(fake);
        const offline = new MemosClient({
            baseUrl: fake.baseUrl,
            token,
            fetchImpl: async () => { throw new TypeError("fetch failed"); },
        });
        await expect(offline.getAttachmentFile("att-1")).rejects.toBeInstanceOf(MemosNetworkError);
        await expect(offline.getAttachmentFile("att-1")).rejects.toThrow(/Memos is unreachable .*GET \/file\/attachments\/att-1/);

        const brokenBody = new MemosClient({
            baseUrl: fake.baseUrl,
            token,
            fetchImpl: async () => ({
                ok: true,
                status: 200,
                headers: new Headers({ "Content-Type": "image/png" }),
                arrayBuffer: async () => { throw new Error("stream reset"); },
            }) as unknown as Response,
        });
        await expect(brokenBody.getAttachmentFile("att-1")).rejects.toThrow(/interrupted/);
    });

    it("replaces an attachment in place using chunked upload requests", async () => {
        const { fake, token, client } = setup();
        const memo = await client.createMemo({ uid: "memo-replace", content: "with file" });
        const original = await client.createAttachment({
            memoUid: memo.uid,
            filename: "old.png",
            type: "image/png",
            content: Buffer.from([1, 2, 3]).toString("base64"),
        });
        expect(original.name).toBe("attachments/att-1");

        const bytes = Buffer.alloc(MAX_UPLOAD_CHUNK_BYTES + 1234);
        for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7) % 251;
        const uploadBodies: Array<Record<string, any>> = [];
        const fetchImpl: typeof fetch = async (input, init) => {
            if (String(input).startsWith(fake.baseUrl) && String(input).endsWith("/api/attachments:upload")) {
                uploadBodies.push(JSON.parse(String(init?.body)));
            }
            return fake.fetch(input, init);
        };
        const chunking = new MemosClient({ baseUrl: fake.baseUrl, token, fetchImpl });
        const replaced = await chunking.replaceAttachment("att-1", { filename: "edited.png", type: "image/png", bytes });

        expect(replaced).toEqual({ name: "attachments/att-1", filename: "edited.png", type: "image/png", size: bytes.length });
        expect(uploadBodies).toHaveLength(3);
        expect(uploadBodies[0]).toEqual({
            spec: {
                attachment: { filename: "edited.png", type: "image/png" },
                totalSize: String(bytes.length),
                replaceAttachment: "attachments/att-1",
            },
        });
        const uploadId = uploadBodies[1].uploadId;
        expect(typeof uploadId).toBe("string");
        expect(uploadBodies[1]).toEqual({
            uploadId,
            writeOffset: "0",
            data: bytes.subarray(0, MAX_UPLOAD_CHUNK_BYTES).toString("base64"),
            finishWrite: false,
        });
        expect(uploadBodies[2]).toEqual({
            uploadId,
            writeOffset: String(MAX_UPLOAD_CHUNK_BYTES),
            data: bytes.subarray(MAX_UPLOAD_CHUNK_BYTES).toString("base64"),
            finishWrite: true,
        });

        // The server kept the attachment id but now serves the new bytes.
        expect(fake.attachments.get("att-1")).toMatchObject({ filename: "edited.png", type: "image/png" });
        expect(Buffer.from(fake.attachments.get("att-1")!.bytes)).toEqual(bytes);
        expect(fake.getMemoDirect(memo.uid)!.attachments).toEqual([replaced]);
        const reqs = fake.requests.filter(r => r.path.includes("/api/attachments:upload"));
        expect(reqs).toHaveLength(3);
        expect(reqs.every(r => r.method === "POST" && r.hasAuth)).toBe(true);
        const downloaded = await chunking.getAttachmentFile("att-1");
        expect(downloaded.contentType).toBe("image/png");
        expect(Buffer.from(downloaded.bytes)).toEqual(bytes);
    });

    it("honours the server maxChunkSize and fills missing metadata from the request", async () => {
        const fake = new FakeMemos();
        const token = seedToken(fake);
        const bodies: Array<Record<string, any>> = [];
        const fetchImpl: typeof fetch = async (input, init) => {
            expect(String(input)).toBe(`${fake.baseUrl}/api/attachments:upload`);
            bodies.push(JSON.parse(String(init?.body)));
            const response = (body: unknown) => new Response(JSON.stringify(body), {
                status: 200,
                headers: { "Content-Type": "application/json" },
            });
            if (bodies.length === 1) return response({ uploadId: "u1", committedSize: "0", maxChunkSize: 13 });
            if (bodies.length < 4) return response({ uploadId: "u1", committedSize: "13" });
            return response({ uploadId: "u1", attachment: { name: "attachments/att-old", filename: "", type: "" } });
        };
        const client = new MemosClient({ baseUrl: fake.baseUrl, token, fetchImpl });
        const bytes = Buffer.from("abcdefghijklmnopqrstuvwxyz0123456789");
        expect(bytes.length).toBe(36);
        const att = await client.replaceAttachment("att-old", { filename: "scan.jpg", type: "image/jpeg", bytes });

        expect(att).toEqual({ name: "attachments/att-old", filename: "scan.jpg", type: "image/jpeg", size: 36 });
        expect(bodies).toHaveLength(4);
        expect(bodies[0]).toEqual({
            spec: {
                attachment: { filename: "scan.jpg", type: "image/jpeg" },
                totalSize: "36",
                replaceAttachment: "attachments/att-old",
            },
        });
        expect(bodies[1]).toMatchObject({ uploadId: "u1", writeOffset: "0", finishWrite: false });
        expect(Buffer.from(bodies[1].data, "base64").toString()).toBe("abcdefghijklm");
        expect(bodies[2]).toMatchObject({ writeOffset: "13", finishWrite: false });
        expect(Buffer.from(bodies[2].data, "base64").toString()).toBe("nopqrstuvwxyz");
        expect(bodies[3]).toMatchObject({ writeOffset: "26", finishWrite: true });
        expect(Buffer.from(bodies[3].data, "base64").toString()).toBe("0123456789");
    });

    it("rejects bad replace input, faults and unexpected upload responses", async () => {
        const { fake, client } = setup();
        const empty = await client.replaceAttachment("att-1", {
            filename: "a.png",
            type: "image/png",
            bytes: Buffer.alloc(0),
        }).catch(e => e);
        expect(empty).toBeInstanceOf(MemosApiError);
        expect(empty).toMatchObject({ status: 400, apiMessage: "Attachment is empty" });
        expect(fake.requests).toHaveLength(0);

        const missing = await client.replaceAttachment("missing", {
            filename: "a.png",
            type: "image/png",
            bytes: Buffer.from([1]),
        }).catch(e => e);
        expect(missing).toBeInstanceOf(MemosApiError);
        expect(missing).toMatchObject({ status: 404, apiCode: 5 });
        expect(MemosClient.isNotFound(missing)).toBe(true);

        fake.fault({ method: "POST", pathIncludes: "/api/attachments:upload", status: 500, body: { code: 2, message: "disk full" } });
        await expect(client.replaceAttachment("att-1", {
            filename: "a.png",
            type: "image/png",
            bytes: Buffer.from([1]),
        })).rejects.toMatchObject({ status: 500, apiMessage: "disk full" });

        fake.fault({ method: "POST", pathIncludes: "/api/attachments:upload", status: 200, rawBody: JSON.stringify({ ok: true }) });
        await expect(client.replaceAttachment("att-1", {
            filename: "a.png",
            type: "image/png",
            bytes: Buffer.from([1]),
        })).rejects.toMatchObject({ status: 502, apiMessage: "Memos returned an unexpected upload response" });

        fake.fault({ method: "POST", pathIncludes: "/api/attachments:upload", status: 200, rawBody: JSON.stringify({ uploadId: "u1", maxChunkSize: 5 }) });
        fake.fault({ method: "POST", pathIncludes: "/api/attachments:upload", status: 200, rawBody: JSON.stringify({ uploadId: "u1" }) });
        await expect(client.replaceAttachment("att-1", {
            filename: "a.png",
            type: "image/png",
            bytes: Buffer.from([1, 2]),
        })).rejects.toMatchObject({ status: 502, apiMessage: "Memos returned an unexpected attachment response" });
        expect(fake.faults.every(f => f.remaining === 0)).toBe(true);

        const unauth = new MemosClient({ baseUrl: fake.baseUrl, token: "", fetchImpl: fake.fetch });
        const authErr = await unauth.replaceAttachment("att-1", {
            filename: "a.png",
            type: "image/png",
            bytes: Buffer.from([1]),
        }).catch(e => e);
        expect(MemosClient.isAuthError(authErr)).toBe(true);
    });

    it("wraps network failures during replace", async () => {
        const offline = new MemosClient({
            baseUrl: "http://fake-memos.local",
            token: "t",
            fetchImpl: async () => { throw new TypeError("fetch failed"); },
        });
        const err = await offline.replaceAttachment("att-1", {
            filename: "a.png",
            type: "image/png",
            bytes: Buffer.from([1]),
        }).catch(e => e);
        expect(err).toBeInstanceOf(MemosNetworkError);
        expect(err.message).toMatch(/Memos is unreachable .*POST \/api\/attachments:upload/);
    });
});
