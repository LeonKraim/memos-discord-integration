import { describe, expect, it } from "vitest";
import {
    MemosApiError,
    MemosClient,
    MemosNetworkError,
    checkMemosVersion,
    normalizeMemo,
    parseVersion,
} from "../../src/core/memos-client.ts";
import { FakeMemos, seedToken } from "../helpers/memos-bits.ts";

function clientFor(fake: FakeMemos, token?: string, extra: { timeoutMs?: number; fetchImpl?: typeof fetch } = {}) {
    return new MemosClient({
        baseUrl: fake.baseUrl,
        token: token ?? "memos_pat_owner_token",
        fetchImpl: extra.fetchImpl ?? fake.fetch,
        timeoutMs: extra.timeoutMs,
    });
}

function seeded(): { fake: FakeMemos; token: string } {
    const fake = new FakeMemos();
    const token = seedToken(fake);
    return { fake, token };
}

describe("parseVersion / checkMemosVersion", () => {
    it("parses v-prefixed and bare versions", () => {
        expect(parseVersion("26.11.3")).toEqual({ major: 26, minor: 11, patch: 3 });
        expect(parseVersion("v26.10.0")).toEqual({ major: 26, minor: 10, patch: 0 });
        expect(parseVersion("26.11")).toEqual({ major: 26, minor: 11, patch: 0 });
        expect(parseVersion("26.11.3-rc1")).toEqual({ major: 26, minor: 11, patch: 3 });
        expect(parseVersion("")).toBeNull();
        expect(parseVersion(undefined)).toBeNull();
        expect(parseVersion("banana")).toBeNull();
    });

    it("targets 26.10 and 26.11, tolerates other 26.x, rejects others", () => {
        expect(checkMemosVersion("26.10.0")).toEqual({ ok: true, okMajor: true });
        expect(checkMemosVersion("26.11.3")).toEqual({ ok: true, okMajor: true });
        expect(checkMemosVersion("26.12.0")).toEqual({ ok: true, okMajor: false });
        expect(checkMemosVersion("26.9.0")).toEqual({ ok: true, okMajor: false });
        expect(checkMemosVersion("27.0.0")).toEqual({ ok: false, okMajor: false });
        expect(checkMemosVersion("25.11.0")).toEqual({ ok: false, okMajor: false });
        expect(checkMemosVersion(undefined)).toEqual({ ok: false, okMajor: false });
        expect(checkMemosVersion("garbage")).toEqual({ ok: false, okMajor: false });
    });
});

describe("normalizeMemo", () => {
    it("fills defaults for sparse objects", () => {
        expect(normalizeMemo(null)).toEqual({
            uid: "", name: "memos/", creator: "", content: "", visibility: "PRIVATE",
            pinned: false, state: "NORMAL", tags: [], createTime: "", updateTime: "", attachments: [], parent: undefined,
        });
    });

    it("derives uid from name when uid is absent and filters junk", () => {
        const m = normalizeMemo({
            name: "memos/abc-123",
            creator: "users/owner",
            content: "hi",
            pinned: true,
            state: "ARCHIVED",
            tags: ["ok", 5, null, "two"],
            createTime: "2026-01-01T00:00:00Z",
            updateTime: "2026-01-02T00:00:00Z",
            attachments: [{ name: "a.png", filename: "a.png", type: "image/png", size: 10 }, null, { bogus: true }],
            parent: "memos/parent",
        });
        expect(m.uid).toBe("abc-123");
        expect(m.pinned).toBe(true);
        expect(m.state).toBe("ARCHIVED");
        expect(m.tags).toEqual(["ok", "two"]);
        expect(m.attachments).toEqual([
            { name: "a.png", filename: "a.png", type: "image/png", size: 10 },
            { name: "", filename: "", type: "", size: 0 },
        ]);
        expect(m.parent).toBe("memos/parent");
    });

    it("prefers explicit uid and clears empty parent", () => {
        const m = normalizeMemo({ uid: "u1", name: "memos/other", parent: "" });
        expect(m.uid).toBe("u1");
        expect(m.parent).toBeUndefined();
    });
});

describe("MemosClient against FakeMemos", () => {
    it("getProfile needs no auth", async () => {
        const { fake, token } = seeded();
        const c = clientFor(fake, token);
        const p = await c.getProfile();
        expect(p.version).toBe("26.11.3");
        expect(p.needsSetup).toBe(false);
        const req = fake.requests.find(r => r.path === "/api/instance/profile")!;
        expect(req.hasAuth).toBe(false);
    });

    it("signIn, createUser, createPersonalAccessToken flow", async () => {
        const fake = new FakeMemos();
        const c = clientFor(fake, "");
        await c.createUser("owner", "pw", "Owner");
        const sign = await c.signIn("owner", "pw");
        expect(sign.accessToken).toMatch(/^session_/);
        const pat = await c.createPersonalAccessToken(sign.accessToken, "owner", "desc");
        expect(pat).toMatch(/^memos_pat_fake_/);
        const authed = clientFor(fake, pat);
        const created = await authed.createMemo({ uid: "note-1", content: "hello" });
        expect(created.uid).toBe("note-1");
        expect(created.creator).toBe("users/owner");
        expect(created.visibility).toBe("PRIVATE");
    });

    it("sends auth header on memo calls and JSON content type for bodies", async () => {
        const { fake, token } = seeded();
        const seen: Array<{ url: string; method?: string; headers?: Record<string, string>; body?: string }> = [];
        const fetchImpl: typeof fetch = async (input, init) => {
            seen.push({
                url: String(input),
                method: init?.method,
                headers: init?.headers as Record<string, string>,
                body: init?.body as string | undefined,
            });
            return fake.fetch(input, init);
        };
        const c = clientFor(fake, token, { fetchImpl });
        await c.createMemo({ uid: "abc", content: "hello #tag" });
        expect(seen[0].url).toBe(`${fake.baseUrl}/api/memos?memoId=abc`);
        expect(seen[0].headers?.Authorization).toBe(`Bearer ${token}`);
        expect(seen[0].headers?.["Content-Type"]).toBe("application/json");
        expect(JSON.parse(seen[0].body!)).toEqual({ content: "hello #tag", visibility: "PRIVATE" });
    });

    it("strips a trailing slash from baseUrl", async () => {
        const { fake, token } = seeded();
        const c = new MemosClient({ baseUrl: fake.baseUrl + "///", token, fetchImpl: fake.fetch });
        expect(c.baseUrl).toBe(fake.baseUrl);
        await expect(c.getProfile()).resolves.toMatchObject({ version: "26.11.3" });
    });

    it("CRUD lifecycle: create, get, update masks, delete (404 allowed)", async () => {
        const { fake, token } = seeded();
        const c = clientFor(fake, token);
        await c.createMemo({ uid: "n1", content: "v1" });

        const got = await c.getMemo("n1");
        expect(got.content).toBe("v1");

        const byContent = await c.updateMemo("n1", { content: "v2 #x" });
        expect(byContent.content).toBe("v2 #x");
        expect(byContent.tags).toEqual(["x"]);
        expect(fake.requests.at(-1)?.path).toBe("/api/memos/n1?updateMask=content");

        const byPinned = await c.updateMemo("n1", { pinned: true });
        expect(byPinned.pinned).toBe(true);
        expect(byPinned.content).toBe("v2 #x");
        expect(fake.requests.at(-1)?.path).toBe("/api/memos/n1?updateMask=pinned");

        const both = await c.updateMemo("n1", { content: "v3", pinned: false });
        expect(both.content).toBe("v3");
        expect(both.pinned).toBe(false);
        expect(fake.requests.at(-1)?.path).toBe("/api/memos/n1?updateMask=content%2Cpinned");

        // empty patch falls back to a GET, not a PATCH
        const before = fake.requests.length;
        const noop = await c.updateMemo("n1", {});
        expect(noop.uid).toBe("n1");
        expect(fake.requests.slice(before).map(r => r.method)).toEqual(["GET"]);

        await c.deleteMemo("n1");
        expect(fake.getMemoDirect("n1")).toBeUndefined();
        // deleting again is allowed (404 swallowed)
        await expect(c.deleteMemo("n1")).resolves.toBeUndefined();
    });

    it("surfaces API errors with status/code/message", async () => {
        const { fake, token } = seeded();
        const c = clientFor(fake, token);
        await expect(c.getMemo("missing")).rejects.toSatisfy((e: unknown) =>
            e instanceof MemosApiError && e.status === 404 && e.apiCode === 5 && e.apiMessage === "memo not found",
        );
        // duplicate create -> 409 code 6
        await c.createMemo({ uid: "dup", content: "one" });
        await expect(c.createMemo({ uid: "dup", content: "two" })).rejects.toSatisfy((e: unknown) => MemosClient.isDuplicate(e));
        expect(MemosClient.isDuplicate(new MemosApiError(409, undefined, "conflict"))).toBe(true);
        expect(MemosClient.isDuplicate(new MemosApiError(400, 6, "code 6"))).toBe(true);
        expect(MemosClient.isDuplicate(new MemosApiError(500, undefined, "x"))).toBe(false);
        expect(MemosClient.isNotFound(new MemosApiError(404, 99, "x"))).toBe(true);
        expect(MemosClient.isAuthError(new MemosApiError(401, 16, "x"))).toBe(true);
        expect(MemosClient.isAuthError(new MemosApiError(403, 7, "x"))).toBe(true);
        expect(MemosClient.isAuthError(new MemosApiError(500, undefined, "x"))).toBe(false);
    });

    it("parses faults: 500 JSON code, non-JSON body, string code", async () => {
        const { fake, token } = seeded();
        const c = clientFor(fake, token);

        fake.fault({ method: "GET", pathIncludes: "/api/memos/x", status: 500, body: { code: 2, message: "boom" } });
        await expect(c.getMemo("x")).rejects.toSatisfy((e: unknown) =>
            e instanceof MemosApiError && e.status === 500 && e.apiCode === 2 && e.apiMessage === "boom",
        );

        fake.fault({ method: "GET", pathIncludes: "/api/memos/x", status: 502, rawBody: "<html>bad gateway</html>" });
        await expect(c.getMemo("x")).rejects.toSatisfy((e: unknown) =>
            e instanceof MemosApiError && e.status === 502 && e.apiCode === undefined && e.apiMessage === "<html>bad gateway</html>",
        );

        fake.fault({ method: "GET", pathIncludes: "/api/memos/x", status: 409, rawBody: '{"code":"6","message":"already"}' });
        await expect(c.getMemo("x")).rejects.toSatisfy((e: unknown) => MemosClient.isDuplicate(e) && (e as MemosApiError).apiCode === 6);

        // error: string field fallback
        fake.fault({ method: "GET", pathIncludes: "/api/memos/x", status: 400, body: { error: "bad request field" } });
        await expect(c.getMemo("x")).rejects.toSatisfy((e: unknown) => (e as MemosApiError).apiMessage === "bad request field");
    });

    it("maps thrown fetch failures to MemosNetworkError and timeouts distinctly", async () => {
        const { fake, token } = seeded();
        fake.setOffline(true);
        const c = clientFor(fake, token);
        await expect(c.getMemo("a")).rejects.toSatisfy((e: unknown) =>
            e instanceof MemosNetworkError && /Memos is unreachable \(GET \/api\/memos\/a\)/.test(e.message),
        );
        const t = new Error("timed out");
        t.name = "TimeoutError";
        const timeoutClient = new MemosClient({
            baseUrl: "http://x.test",
            token,
            timeoutMs: 1234,
            fetchImpl: async () => { throw t; },
        });
        await expect(timeoutClient.getMemo("a")).rejects.toSatisfy((e: unknown) =>
            e instanceof MemosNetworkError && e.message === "Memos request timed out after 1234ms (GET /api/memos/a)",
        );
        const abort = new Error("aborted");
        abort.name = "AbortError";
        const abortClient = new MemosClient({ baseUrl: "http://x.test", token, fetchImpl: async () => { throw abort; } });
        await expect(abortClient.getProfile()).rejects.toSatisfy((e: unknown) => /timed out/.test((e as Error).message));
    });

    it("lists memos across pages and guards against looping page tokens", async () => {
        const { fake, token } = seeded();
        fake.maxPageSize = 2;
        for (let i = 0; i < 5; i++) fake.addMemo({ uid: `m${i}`, content: `memo ${i}` });
        const c = clientFor(fake, token);

        const all = await c.listMemos({ pageSize: 100 });
        expect(all.map(m => m.uid).sort()).toEqual(["m0", "m1", "m2", "m3", "m4"]);
        expect(fake.requestsFor("GET", "/api/memos?")).toBeGreaterThanOrEqual(3);

        fake.requests = [];
        const capped = await c.listMemos({ pageSize: 2, maxPages: 1 });
        expect(capped).toHaveLength(2);
        expect(fake.requestsFor("GET", "/api/memos")).toBe(1);
    });

    it("stops pagination if the server repeats a page token", async () => {
        const fetchImpl: typeof fetch = async (input) => {
            const u = String(input);
            if (u.includes("pageToken=p2")) {
                return new Response(JSON.stringify({ memos: [{ uid: "b", name: "memos/b", creator: "users/owner", content: "2", state: "NORMAL" }], nextPageToken: "p2" }), { status: 200 });
            }
            if (u.includes("pageToken=p1")) {
                return new Response(JSON.stringify({ memos: [{ uid: "a", name: "memos/a", creator: "users/owner", content: "1", state: "NORMAL" }], nextPageToken: "p2" }), { status: 200 });
            }
            return new Response(JSON.stringify({ memos: [], nextPageToken: "p1" }), { status: 200 });
        };
        const c = new MemosClient({ baseUrl: "http://loop.test", token: "t", fetchImpl });
        const list = await c.listMemos();
        expect(list.map(m => m.uid)).toEqual(["a", "b"]);
    });

    it("accepts a bare array list response and missing nextPageToken", async () => {
        const fetchImpl: typeof fetch = async () =>
            new Response(JSON.stringify([{ uid: "a", name: "memos/a", creator: "users/owner", content: "x" }]), { status: 200 });
        const c = new MemosClient({ baseUrl: "http://arr.test", token: "t", fetchImpl });
        const list = await c.listMemos();
        expect(list.map(m => m.uid)).toEqual(["a"]);
    });

    it("throws on an empty token from sign-in or PAT creation", async () => {
        const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({}), { status: 200 });
        const c = new MemosClient({ baseUrl: "http://e.test", fetchImpl });
        await expect(c.signIn("u", "p")).rejects.toThrow(/access token/);
        await expect(c.createPersonalAccessToken("s", "u", "d")).rejects.toThrow(/personal access token/);
    });

    it("createUser falls back displayName and rejects duplicates", async () => {
        const fake = new FakeMemos();
        const c = clientFor(fake, "");
        await c.createUser("owner", "pw");
        expect(fake.users.get("owner")?.displayName).toBe("owner");
        await expect(c.createUser("owner", "pw")).rejects.toSatisfy((e: unknown) => (e as MemosApiError).status === 409);
    });

    it("createPersonalAccessToken encodes the username and requires the session owner", async () => {
        const fake = new FakeMemos();
        const c = clientFor(fake, "");
        await c.createUser("owner", "pw");
        const other = await c.createUser("other", "pw2");
        expect(other.username).toBe("other");
        const sign = await c.signIn("owner", "pw");
        await expect(c.createPersonalAccessToken(sign.accessToken, "other", "x")).rejects.toSatisfy(
            (e: unknown) => (e as MemosApiError).status === 403,
        );
    });

    it("decodes uid names with slashes never happens because uid is encoded", async () => {
        const { fake, token } = seeded();
        const c = clientFor(fake, token);
        await c.createMemo({ uid: "weird-uid", content: "x" });
        await expect(c.getMemo("weird-uid")).resolves.toMatchObject({ uid: "weird-uid", content: "x" });
        expect(fake.requests.at(-1)?.path).toBe("/api/memos/weird-uid");
    });
});
