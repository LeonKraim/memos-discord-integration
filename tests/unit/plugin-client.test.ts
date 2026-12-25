import { describe, expect, it, vi } from "vitest";
import {
    cleanErrorMessage,
    createCoreClient,
    normalizeEnvelope,
    type NativeCall,
} from "../../src/userplugins/memosNotes/client.ts";
import { PLUGIN_CORE_METHODS } from "../../src/userplugins/memosNotes/types.ts";

describe("cleanErrorMessage", () => {
    it("strips electron IPC prefixes and error names", () => {
        expect(cleanErrorMessage(new Error("Error invoking remote method 'memosNotes:rpc': Error: boom"))).toBe("boom");
        expect(cleanErrorMessage(new Error("Error: plain"))).toBe("plain");
        expect(cleanErrorMessage(new Error("Uncaught Error: whoops"))).toBe("whoops");
        expect(cleanErrorMessage("string failure")).toBe("string failure");
        expect(cleanErrorMessage("")).toBe("Unknown error");
        expect(cleanErrorMessage(null)).toBe("null");
    });
});

describe("normalizeEnvelope", () => {
    it("accepts ok envelopes and error envelopes", () => {
        expect(normalizeEnvelope({ ok: true, result: { a: 1 } })).toEqual({ ok: true, result: { a: 1 } });
        expect(normalizeEnvelope({ ok: false, error: { code: "not_found", message: "gone" } })).toEqual({
            ok: false, error: { code: "not_found", message: "gone" },
        });
    });

    it("fills defaults for malformed errors and rejects other shapes", () => {
        expect(normalizeEnvelope({ ok: false, error: {} })).toEqual({
            ok: false, error: { code: "unknown", message: "Unknown error" },
        });
        expect(normalizeEnvelope({ ok: false, error: { code: 7, message: "" } })).toEqual({
            ok: false, error: { code: "unknown", message: "Unknown error" },
        });
        const bad = normalizeEnvelope({ ok: "yes" });
        expect(bad.ok).toBe(false);
        expect(normalizeEnvelope(null)).toEqual({ ok: false, error: { code: "core_bad_response", message: "Unexpected response from the Memos Notes core" } });
        expect(normalizeEnvelope("nope").ok).toBe(false);
        expect(normalizeEnvelope({ ok: false }).ok).toBe(false);
    });
});

describe("createCoreClient", () => {
    it("routes every method with the right params and unwraps results", async () => {
        const calls: Array<{ method: string; params: unknown }> = [];
        const call: NativeCall = async (method, params) => {
            calls.push({ method, params });
            return { ok: true, result: { method, params } };
        };
        const c = createCoreClient(call);

        await c.health();
        await c.status();
        await c.listNotes();
        await c.listNotes({ query: "q", tag: "t" });
        await c.createNote({ content: "hi", clientId: "id-1" });
        await c.updateNote({ id: "id-1", content: "x", pinned: true });
        await c.deleteNote("id-1");
        await c.retrySync();
        await c.backupNow();
        await c.getSettings();
        await c.saveSettings({ retention: 3 });
        await c.tailLogs();
        await c.tailLogs(25);

        expect(calls).toEqual([
            { method: "health", params: undefined },
            { method: "status", params: undefined },
            { method: "listNotes", params: {} },
            { method: "listNotes", params: { query: "q", tag: "t" } },
            { method: "createNote", params: { content: "hi", clientId: "id-1" } },
            { method: "updateNote", params: { id: "id-1", content: "x", pinned: true } },
            { method: "deleteNote", params: { id: "id-1" } },
            { method: "retrySync", params: undefined },
            { method: "backupNow", params: undefined },
            { method: "getSettings", params: undefined },
            { method: "saveSettings", params: { retention: 3 } },
            { method: "tailLogs", params: undefined },
            { method: "tailLogs", params: { lines: 25 } },
        ]);
    });

    it("rejects methods outside the allow-list without calling the bridge", async () => {
        const call = vi.fn<NativeCall>();
        const c = createCoreClient(call);
        const res = await c.invoke("createdNote" as never, {});
        expect(res).toEqual({ ok: false, error: { code: "invalid_input", message: "Unknown core method: createdNote" } });
        expect(call).not.toHaveBeenCalled();
        expect(PLUGIN_CORE_METHODS).toContain("createNote");
    });

    it("propagates core error envelopes", async () => {
        const c = createCoreClient(async () => ({ ok: false, error: { code: "not_found", message: "Note not found" } }));
        expect(await c.deleteNote("x")).toEqual({ ok: false, error: { code: "not_found", message: "Note not found" } });
    });

    it("maps thrown bridge errors to core_unavailable and keeps the message", async () => {
        const c = createCoreClient(async () => {
            throw new Error("Error invoking remote method 'x': Error: bridge exploded");
        });
        const res = await c.status();
        expect(res).toEqual({ ok: false, error: { code: "core_unavailable", message: "bridge exploded" } });
        if (!res.ok) expect(c.isOfflineError(res.error.code)).toBe(true);
    });

    it("maps malformed bridge responses to core_bad_response", async () => {
        const c = createCoreClient(async () => "garbage");
        const res = await c.health();
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.error.code).toBe("core_bad_response");
    });

    it("isOfflineError recognizes transport-ish codes only", () => {
        const c = createCoreClient(async () => ({ ok: true, result: null }));
        expect(c.isOfflineError("core_offline")).toBe(true);
        expect(c.isOfflineError("core_timeout")).toBe(true);
        expect(c.isOfflineError("core_unavailable")).toBe(true);
        expect(c.isOfflineError("core_not_installed")).toBe(true);
        expect(c.isOfflineError("core_unauthorized")).toBe(false);
        expect(c.isOfflineError("invalid_input")).toBe(false);
        expect(c.isOfflineError("core_bad_response")).toBe(false);
        expect(c.isOfflineError("not_found")).toBe(false);
    });

    describe("pickFolder", () => {
        it("reports unsupported when no picker is wired", async () => {
            const c = createCoreClient(async () => ({ ok: true, result: null }));
            expect(await c.pickFolder("Pick")).toEqual({ ok: false, error: { code: "unsupported", message: "Folder picker is not available here" } });
        });

        it("returns the picked path, nulls empty/cancel, and maps exceptions", async () => {
            const c = createCoreClient(async () => ({ ok: true, result: null }), async title => {
                if (title === "ok") return "C:\\Picked";
                if (title === "cancel") return null;
                if (title === "empty") return "";
                throw new Error("dialog broke");
            });
            expect(await c.pickFolder("ok")).toEqual({ ok: true, value: "C:\\Picked" });
            expect(await c.pickFolder("cancel")).toEqual({ ok: true, value: null });
            expect(await c.pickFolder("empty")).toEqual({ ok: true, value: null });
            expect(await c.pickFolder("boom")).toEqual({ ok: false, error: { code: "picker_failed", message: "dialog broke" } });
        });

        it("forwards title and defaultPath to the picker", async () => {
            const picker = vi.fn(async () => "C:\\X");
            const c = createCoreClient(async () => ({ ok: true, result: null }), picker);
            await c.pickFolder("Choose backup folder", "C:\\Current");
            expect(picker).toHaveBeenCalledWith("Choose backup folder", "C:\\Current");
        });
    });
});
