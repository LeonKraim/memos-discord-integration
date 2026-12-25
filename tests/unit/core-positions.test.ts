import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CoreApp } from "../../src/core/app.ts";
import { appPaths } from "../../src/core/paths.ts";

let home: string;
let app: CoreApp;

beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "mn-positions-"));
    app = new CoreApp(appPaths(home), { startTimers: false });
});

afterEach(async () => {
    try { await app.dispose(); } catch { /* ignore */ }
    try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe("core note positions RPC", () => {
    it("starts empty and round-trips saved positions", async () => {
        expect(await app.rpc("getNotePositions", undefined)).toEqual({ positions: {} });
        const saved = await app.rpc("saveNotePositions", { positions: { a: { x: 10.6, y: 20.4 }, b: { x: -5, y: 0 } } });
        expect(saved).toEqual({ ok: true, positions: { a: { x: 11, y: 20 }, b: { x: -5, y: 0 } } });
        expect(await app.rpc("getNotePositions", {})).toEqual({ positions: { a: { x: 11, y: 20 }, b: { x: -5, y: 0 } } });
    });

    it("survives reopening the core on the same home", async () => {
        await app.rpc("saveNotePositions", { positions: { n1: { x: 320, y: 140 } } });
        await app.dispose();
        app = new CoreApp(appPaths(home), { startTimers: false });
        expect(await app.rpc("getNotePositions", undefined)).toEqual({ positions: { n1: { x: 320, y: 140 } } });
    });

    it("clears positions with an empty object", async () => {
        await app.rpc("saveNotePositions", { positions: { n1: { x: 1, y: 2 } } });
        expect(await app.rpc("saveNotePositions", { positions: {} })).toEqual({ ok: true, positions: {} });
        expect(await app.rpc("getNotePositions", undefined)).toEqual({ positions: {} });
    });

    it("rejects malformed position payloads", async () => {
        const badInputs: unknown[] = [
            undefined,
            { positions: null },
            { positions: [] },
            { positions: { a: null } },
            { positions: { a: [] } },
            { positions: { a: { x: "1", y: 2 } } },
            { positions: { a: { x: 1 } } },
            { positions: { a: { x: Number.NaN, y: 2 } } },
            { positions: { a: { x: 1, y: Number.POSITIVE_INFINITY } } },
            { positions: { "": { x: 1, y: 2 } } },
        ];
        for (const params of badInputs) {
            await expect(app.rpc("saveNotePositions", params)).rejects.toThrow(/positions|position|finite|key/i);
        }
        // Nothing bad was stored.
        expect(await app.rpc("getNotePositions", undefined)).toEqual({ positions: {} });
    });

    it("clamps extreme coordinates to a sane range", async () => {
        const saved = await app.rpc("saveNotePositions", { positions: { far: { x: 1e12, y: -1e12 } } }) as { positions: Record<string, { x: number; y: number }> };
        expect(saved.positions.far).toEqual({ x: 1e6, y: -1e6 });
    });

    it("still rejects unknown methods", async () => {
        await expect(app.rpc("saveNotePositionz", {})).rejects.toThrow(/Unknown method/);
    });
});
