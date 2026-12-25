import { describe, expect, it } from "vitest";
import { MemosApiError, MemosClient, MemosNetworkError } from "../../src/core/memos-client.ts";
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
});
