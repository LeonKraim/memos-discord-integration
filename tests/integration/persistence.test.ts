/** Integration: data survives core restarts; corrupt config/token/DB state is handled. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CoreApp } from "../../src/core/app.ts";
import { resetLoggerForTests } from "../../src/core/logger.ts";
import type { Note, NotePositions, PublicSettings } from "../../src/shared/protocol.ts";
import { makeTempHome, writeTestConfig, type TempHome } from "../helpers/core-harness.ts";
import { FakeMemos } from "../helpers/fake-memos.ts";

const homes: TempHome[] = [];
const apps: CoreApp[] = [];

afterEach(async () => {
    while (apps.length) {
        try { await apps.pop()!.dispose(); } catch { /* ignore */ }
    }
    while (homes.length) homes.pop()!.cleanup();
});

const PAT = "memos_pat_persist_test";
const TOKEN_HEX = /^[a-f0-9]{64}$/;

function seededFake(): FakeMemos {
    const fake = new FakeMemos();
    fake.users.set("owner", { username: "owner", password: "pw", displayName: "owner" });
    fake.pats.set(PAT, { username: "owner", description: "test" });
    return fake;
}

function openApp(tmp: TempHome, fake: FakeMemos): CoreApp {
    resetLoggerForTests();
    const app = new CoreApp(tmp.paths, { startTimers: false, fetchImpl: fake.fetch, echoLogs: false });
    apps.push(app);
    return app;
}

describe("integration: persistence across restarts", () => {
    it("keeps notes, positions, settings, PAT and core token across a reopen", async () => {
        resetLoggerForTests();
        const tmp = makeTempHome("mn-persist-");
        homes.push(tmp);
        writeTestConfig(tmp.paths, {
            memosUrl: "http://127.0.0.1:1",
            memosManage: false,
            username: "owner",
            pat: PAT,
        });
        const fake = seededFake();
        const app1 = openApp(tmp, fake);
        const token1 = app1.token;
        expect(token1).toMatch(TOKEN_HEX);

        const created = (await app1.rpc("createNote", { content: "persist me #keep" })) as { note: Note };
        await app1.syncNow();
        await app1.rpc("saveNotePositions", { positions: { [created.note.id]: { x: 321, y: 123 } } });
        await app1.rpc("saveSettings", { retention: 9, collapseAfterSeconds: 240 });
        await app1.syncNow();
        await app1.dispose();
        apps.pop();

        const app2 = openApp(tmp, fake);
        expect(app2.token).toBe(token1);
        const notes = ((await app2.rpc("listNotes", {})) as { notes: Note[] }).notes;
        expect(notes).toHaveLength(1);
        expect(notes[0].id).toBe(created.note.id);
        expect(notes[0].content).toBe("persist me #keep");
        expect(notes[0].tags).toEqual(["keep"]);
        expect(notes[0].syncState).toBe("synced");

        const positions = (await app2.rpc("getNotePositions", {})) as { positions: NotePositions };
        expect(positions.positions[created.note.id]).toEqual({ x: 321, y: 123 });
        const settings = (await app2.rpc("getSettings", {})) as { settings: PublicSettings };
        expect(settings.settings.retention).toBe(9);
        expect(settings.settings.collapseAfterSeconds).toBe(240);
        expect(settings.settings.patConfigured).toBe(true);
        expect(app2.config.pat).toBe(PAT);
        await app2.syncNow();
    });

    it("finishes a delete that was queued before shutdown", async () => {
        resetLoggerForTests();
        const tmp = makeTempHome("mn-persist-del-");
        homes.push(tmp);
        writeTestConfig(tmp.paths, { memosUrl: "http://127.0.0.1:1", memosManage: false, pat: PAT });
        const fake = seededFake();
        const app1 = openApp(tmp, fake);
        const created = (await app1.rpc("createNote", { content: "delete across restart" })) as { note: Note };
        await app1.syncNow();
        expect(fake.getMemoDirect(created.note.id)).toBeDefined();

        fake.setOffline(true);
        await app1.rpc("deleteNote", { id: created.note.id });
        await app1.syncNow();
        expect(fake.getMemoDirect(created.note.id)).toBeDefined();
        await app1.dispose();
        apps.pop();

        fake.setOffline(false);
        const app2 = openApp(tmp, fake);
        expect(((await app2.rpc("listNotes", {})) as { notes: Note[] }).notes).toHaveLength(0);
        await app2.syncNow();
        expect(fake.getMemoDirect(created.note.id)).toBeUndefined();
        expect(app2.state.getNoteRow(created.note.id)).toBeNull();
        await app2.syncNow();
    });

    it("regenerates a corrupt token file and persists the new token", async () => {
        resetLoggerForTests();
        const tmp = makeTempHome("mn-token-");
        homes.push(tmp);
        writeTestConfig(tmp.paths, { memosUrl: "http://127.0.0.1:1", memosManage: false, pat: PAT });
        mkdirSync(tmp.home, { recursive: true });
        writeFileSync(tmp.paths.tokenFile, "not-a-valid-token", "utf-8");
        const fake = seededFake();
        const app = openApp(tmp, fake);
        expect(app.token).toMatch(TOKEN_HEX);
        expect(readFileSync(tmp.paths.tokenFile, "utf-8").trim()).toBe(app.token);
    });

    it("starts with defaults after a corrupt config and repairs it on save", async () => {
        resetLoggerForTests();
        const tmp = makeTempHome("mn-corrupt-config-");
        homes.push(tmp);
        mkdirSync(tmp.home, { recursive: true });
        writeFileSync(tmp.paths.configFile, "{ this is not json", "utf-8");
        const fake = seededFake();
        const app = openApp(tmp, fake);
        expect(app.configError).toBeTruthy();
        const got = (await app.rpc("getSettings", {})) as { settings: PublicSettings };
        expect(got.settings.memosUrl).toBe("http://127.0.0.1:5230");
        expect(got.settings.retention).toBe(14);

        const status = await app.rpc("status", {});
        expect(status).toBeTruthy();

        await app.rpc("saveSettings", {
            memosUrl: "http://127.0.0.1:1",
            pat: PAT,
            retention: 5,
        });
        expect(app.configError).toBeNull();
        const disk = JSON.parse(readFileSync(tmp.paths.configFile, "utf-8")) as { retention: number; pat: string };
        expect(disk.retention).toBe(5);
        expect(disk.pat).toBe(PAT);
        await app.rpc("createNote", { content: "after repair" });
        await app.syncNow();
        await app.syncNow();
    });

    it("rejects an out-of-range config value on load rather than silently using it", async () => {
        resetLoggerForTests();
        const tmp = makeTempHome("mn-bad-config-");
        homes.push(tmp);
        mkdirSync(tmp.home, { recursive: true });
        writeFileSync(
            tmp.paths.configFile,
            JSON.stringify({ memosUrl: "http://127.0.0.1:1", retention: 0, backupIntervalMinutes: 1 }),
            "utf-8",
        );
        const fake = seededFake();
        const app = openApp(tmp, fake);
        expect(app.configError).toMatch(/Invalid config/);
        expect(app.config.retention).toBe(14);
        const settings = (await app.rpc("getSettings", {})) as { settings: PublicSettings };
        expect(settings.settings.retention).toBe(14);
    });

    it("rejects a corrupt state.db loudly at startup instead of wiping it", async () => {
        resetLoggerForTests();
        const tmp = makeTempHome("mn-corrupt-db-");
        homes.push(tmp);
        writeTestConfig(tmp.paths, { memosUrl: "http://127.0.0.1:1", memosManage: false, pat: PAT });
        mkdirSync(tmp.home, { recursive: true });
        writeFileSync(tmp.paths.stateDb, "this is not a sqlite database at all, just junk bytes", "utf-8");
        expect(() => new CoreApp(tmp.paths, { startTimers: false, fetchImpl: seededFake().fetch, echoLogs: false })).toThrow();
        // The corrupt file was not silently replaced with an empty database.
        expect(readFileSync(tmp.paths.stateDb, "utf-8")).toContain("not a sqlite database");
    });
});
