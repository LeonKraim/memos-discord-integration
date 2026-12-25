/** Integration: the localhost HTTP RPC server (auth, origin, limits, routing). */
import { afterEach, describe, expect, it } from "vitest";
import { createCoreServer, type CoreServer } from "../../src/core/server.ts";
import { makeApp, type AppHarness } from "../helpers/core-harness.ts";
import { FakeMemos } from "../helpers/fake-memos.ts";

let server: CoreServer | null = null;
let harness: AppHarness | null = null;

afterEach(async () => {
    if (server) {
        await server.close();
        server = null;
    }
    if (harness) {
        try { await harness.app.syncNow(); } catch { /* ignore */ }
        await harness.dispose();
        harness = null;
    }
});

async function setup() {
    const fake = new FakeMemos();
    fake.users.set("owner", { username: "owner", password: "pw", displayName: "owner" });
    fake.pats.set("memos_pat_good", { username: "owner", description: "test" });
    harness = makeApp({ fake, seeded: false, config: { pat: "memos_pat_good" }, app: { fetchImpl: fake.fetch } });
    server = await createCoreServer({ port: 0, token: harness.app.token, app: harness.app });
    const base = `http://127.0.0.1:${server.port}`;
    return { base, token: harness.app.token, fake, h: harness };
}

async function rpc(base: string, token: string, body: unknown, extraHeaders: Record<string, string> = {}) {
    const res = await fetch(`${base}/rpc`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...extraHeaders },
        body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    return { status: res.status, json, text };
}

describe("integration: core HTTP server", () => {
    it("serves /health without auth and rejects non-GET methods", async () => {
        const { base } = await setup();
        const res = await fetch(`${base}/health`);
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ ok: true, app: "MemosNotes" });
        const bad = await fetch(`${base}/health`, { method: "POST" });
        expect(bad.status).toBe(405);
        expect((await bad.json()).error.code).toBe("invalid_input");
    });

    it("rejects missing/wrong bearer tokens, wrong verbs, and cross-origin browser requests", async () => {
        const { base, token } = await setup();
        const noAuth = await fetch(`${base}/rpc`, { method: "POST", body: "{}" });
        expect(noAuth.status).toBe(401);
        expect((await noAuth.json()).error.code).toBe("unauthorized");

        const wrong = await rpc(base, "0".repeat(64), { method: "getSettings" });
        expect(wrong.status).toBe(401);

        const getRpc = await fetch(`${base}/rpc`, { headers: { Authorization: `Bearer ${token}` } });
        expect(getRpc.status).toBe(405);

        const origin = await rpc(base, token, { method: "getSettings" }, { Origin: "https://evil.example" });
        expect(origin.status).toBe(403);
        expect(origin.json.error.code).toBe("unauthorized");
    });

    it("validates JSON bodies, method names and payload size", async () => {
        const { base, token } = await setup();
        const badJson = await rpc(base, token, "{not json");
        expect(badJson.status).toBe(400);
        expect(badJson.json.error.code).toBe("invalid_input");

        const notObject = await rpc(base, token, "[1,2,3]");
        expect(notObject.status).toBe(400);

        const noMethod = await rpc(base, token, { params: {} });
        expect(noMethod.status).toBe(400);

        const unknown = await rpc(base, token, { method: "deleteEverything" });
        expect(unknown.status).toBe(400);
        expect(unknown.json.error.code).toBe("invalid_input");

        const huge = "x".repeat(70 * 1024);
        const tooLarge = await rpc(base, token, JSON.stringify({ method: "createNote", params: { content: huge } }));
        expect(tooLarge.status).toBe(413);
        expect(tooLarge.json.error.code).toBe("invalid_input");
    });

    it("dispatches RPC calls, maps domain errors to HTTP codes, and 404s unknown paths", async () => {
        const { base, token } = await setup();
        const settings = await rpc(base, token, { method: "getSettings" });
        expect(settings.status).toBe(200);
        expect(settings.json.ok).toBe(true);
        expect(settings.json.result.settings.patConfigured).toBe(true);

        const empty = await rpc(base, token, { method: "createNote", params: { content: "" } });
        expect(empty.status).toBe(400);
        expect(empty.json).toMatchObject({ ok: false, error: { code: "invalid_input" } });

        const missing = await rpc(base, token, { method: "updateNote", params: { id: "nope", content: "x" } });
        expect(missing.status).toBe(404);
        expect(missing.json.error.code).toBe("not_found");

        const created = await rpc(base, token, { method: "createNote", params: { content: "over http #api" } });
        expect(created.status).toBe(200);
        expect(created.json.result.note.content).toBe("over http #api");
        expect(created.json.result.note.tags).toEqual(["api"]);

        const listed = await rpc(base, token, { method: "listNotes", params: {} });
        expect(listed.status).toBe(200);
        expect(listed.json.result.notes).toHaveLength(1);

        const notFound = await fetch(`${base}/nope`);
        expect(notFound.status).toBe(404);
        expect((await notFound.json()).error.code).toBe("not_found");
    });

    it("never leaks the core token or PAT in response bodies", async () => {
        const { base, token, h } = await setup();
        const r1 = await rpc(base, token, { method: "getSettings" });
        expect(r1.text).not.toContain(token);
        expect(r1.text).not.toContain("memos_pat_good");
        const r2 = await rpc(base, token, { method: "status" });
        expect(r2.text).not.toContain(token);
        expect(r2.text).not.toContain("memos_pat_good");
        const r3 = await rpc(base, token, { method: "tailLogs", params: { lines: 200 } });
        expect(JSON.stringify(r3.json)).not.toContain("memos_pat_good");
        expect(h.app.token).toMatch(/^[a-f0-9]{64}$/);
    });
});
