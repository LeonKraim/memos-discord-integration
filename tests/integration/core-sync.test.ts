/**
 * Integration: real CoreApp + NotesSync + MemosClient against the in-memory
 * FakeMemos REST API (faults, offline queue, auth failures, reconcile).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeApp, type AppHarness } from "../helpers/core-harness.ts";
import { FakeMemos } from "../helpers/fake-memos.ts";
import { UserError } from "../../src/core/errors.ts";
import type { CoreConfig } from "../../src/core/config.ts";
import type {
    BackupResult,
    CoreStatus,
    Note,
    NotePositions,
    PublicSettings,
} from "../../src/shared/protocol.ts";

const harnesses: AppHarness[] = [];

function appFor(opts: Parameters<typeof makeApp>[0] = {}): AppHarness {
    const h = makeApp(opts);
    harnesses.push(h);
    return h;
}

afterEach(async () => {
    while (harnesses.length) {
        const h = harnesses.pop()!;
        try {
            // Let any background kick settle before closing the DB.
            await h.app.syncNow();
        } catch { /* ignore */ }
        await h.dispose();
    }
});

async function createNote(h: AppHarness, content: string, clientId?: string): Promise<Note> {
    const res = (await h.app.rpc("createNote", { content, ...(clientId ? { clientId } : {}) })) as { note: Note };
    return res.note;
}

async function listNotes(h: AppHarness, params: unknown = {}): Promise<Note[]> {
    const res = (await h.app.rpc("listNotes", params)) as { notes: Note[] };
    return res.notes;
}

describe("integration: first-run Memos setup", () => {
    it("creates the owner account, mints a PAT, saves it, and syncs notes", async () => {
        const fake = new FakeMemos();
        const h = appFor({ fake, seeded: false, config: { username: "owner" }, app: { fetchImpl: fake.fetch } });
        expect(h.app.config.pat).toBe("");

        await h.app.ensureReady();

        expect(fake.users.has("owner")).toBe(true);
        expect(h.app.config.pat.length).toBeGreaterThan(8);
        expect(fake.pats.get(h.app.config.pat)?.username).toBe("owner");

        // Persisted to config.json for the next core start.
        const onDisk = JSON.parse(readFileSync(join(h.home, "config.json"), "utf-8")) as { pat: string };
        expect(onDisk.pat).toBe(h.app.config.pat);

        const note = await createNote(h, "first run note #welcome");
        const report = await h.app.syncNow();
        expect(report.ok).toBe(true);
        expect(report.error).toBeUndefined();

        const stored = fake.getMemoDirect(note.id);
        expect(stored?.content).toBe("first run note #welcome");
        expect(stored?.tags).toContain("welcome");

        const status = (await h.app.rpc("status", {})) as CoreStatus;
        expect(status.memos.reachable).toBe(true);
        expect(status.memos.version).toBe("26.11.3");
        expect(status.memos.versionOk).toBe(true);
        expect(status.memos.configured).toBe(true);

        const [listed] = await listNotes(h);
        expect(listed.id).toBe(note.id);
        expect(listed.syncState).toBe("synced");
    });

    it("reports a clear error when Memos is already set up but no token is saved", async () => {
        const fake = new FakeMemos();
        fake.users.set("owner", { username: "owner", password: "pw", displayName: "owner" });
        const h = appFor({ fake, seeded: false, config: { username: "owner" }, app: { fetchImpl: fake.fetch } });

        await expect(h.app.ensureReady()).rejects.toThrow(/access token/i);
        const note = await createNote(h, "needs a token");
        const report = await h.app.syncNow();
        expect(report.ok).toBe(false);
        expect(report.error).toMatch(/access token/i);
        expect(fake.getMemoDirect(note.id)).toBeUndefined();
        const [row] = await listNotes(h);
        expect(row.syncState).toBe("error");
        expect(row.error).toMatch(/access token/i);
    });
});

describe("integration: offline outbox and reconnect", () => {
    it("queues creates/edits/deletes offline and flushes them when Memos returns", async () => {
        const fake = new FakeMemos();
        fake.users.set("owner", { username: "owner", password: "pw", displayName: "owner" });
        fake.pats.set("memos_pat_good", { username: "owner", description: "test" });
        const h = appFor({ fake, seeded: false, config: { pat: "memos_pat_good" }, app: { fetchImpl: fake.fetch } });
        fake.setOffline(true);

        const n1 = await createNote(h, "offline one #a");
        await h.app.syncNow();
        expect(fake.memos.size).toBe(0);
        expect((await listNotes(h)).find(n => n.id === n1.id)?.syncState).toBe("error");

        const n2 = await createNote(h, "offline two");
        await h.app.rpc("updateNote", { id: n1.id, content: "offline one edited #b", pinned: true });
        await h.app.rpc("deleteNote", { id: n2.id });
        await h.app.syncNow();

        fake.setOffline(false);
        const report = await h.app.syncNow();
        expect(report.ok).toBe(true);
        expect(report.error).toBeUndefined();

        const pushed = fake.getMemoDirect(n1.id);
        expect(pushed?.content).toBe("offline one edited #b");
        expect(pushed?.pinned).toBe(true);
        expect(pushed?.tags).toContain("b");
        // Created offline then deleted offline: never reaches Memos.
        expect(fake.getMemoDirect(n2.id)).toBeUndefined();

        const active = await listNotes(h);
        expect(active.map(n => n.id)).toEqual([n1.id]);
        expect(active[0].syncState).toBe("synced");
        expect(active[0].pinned).toBe(true);
    });

    it("pushes a delete after reconnect and removes the tombstone once Memos confirms", async () => {
        const fake = new FakeMemos();
        fake.users.set("owner", { username: "owner", password: "pw", displayName: "owner" });
        fake.pats.set("memos_pat_good", { username: "owner", description: "test" });
        const h = appFor({ fake, seeded: false, config: { pat: "memos_pat_good" }, app: { fetchImpl: fake.fetch } });

        const note = await createNote(h, "to delete");
        await h.app.syncNow();
        expect(fake.getMemoDirect(note.id)).toBeDefined();

        fake.setOffline(true);
        await h.app.rpc("deleteNote", { id: note.id });
        await h.app.syncNow();
        expect(await listNotes(h)).toHaveLength(0);

        fake.setOffline(false);
        await h.app.syncNow();
        expect(fake.getMemoDirect(note.id)).toBeUndefined();
        expect(h.app.state.getNoteRow(note.id)).toBeNull();
    });
});

describe("integration: auth and fault resilience", () => {
    it("marks the outbox with an auth hint on 401 and recovers with the right token", async () => {
        const fake = new FakeMemos();
        fake.users.set("owner", { username: "owner", password: "pw", displayName: "owner" });
        fake.pats.set("memos_pat_good", { username: "owner", description: "test" });
        const h = appFor({ fake, seeded: false, config: { pat: "memos_pat_good" }, app: { fetchImpl: fake.fetch } });

        const good = h.app.config.pat;
        h.app.config = { ...h.app.config, pat: "memos_pat_wrong" };
        const note = await createNote(h, "needs the right token");
        const failed = await h.app.syncNow();
        expect(failed.ok).toBe(false);
        expect(failed.error).toMatch(/access token/i);
        expect(fake.memos.size).toBe(0);

        const [row] = await listNotes(h);
        expect(row.syncState).toBe("error");
        expect(row.error).toMatch(/access token/i);
        expect(row.error).not.toContain("memos_pat_wrong");

        h.app.config = { ...h.app.config, pat: good };
        const ok = await h.app.syncNow();
        expect(ok.ok).toBe(true);
        expect(fake.getMemoDirect(note.id)?.content).toBe("needs the right token");
        expect((await listNotes(h))[0].syncState).toBe("synced");
    });

    it("survives a 500 on create and succeeds on retry without duplicating", async () => {
        const fake = new FakeMemos();
        fake.users.set("owner", { username: "owner", password: "pw", displayName: "owner" });
        fake.pats.set("memos_pat_good", { username: "owner", description: "test" });
        const h = appFor({ fake, seeded: false, config: { pat: "memos_pat_good" }, app: { fetchImpl: fake.fetch } });

        // Create while offline first so no background kick consumes the fault.
        fake.setOffline(true);
        const note = await createNote(h, "retry me");
        await h.app.syncNow();
        fake.setOffline(false);

        fake.fault({ method: "POST", pathIncludes: "/api/memos", status: 500, body: { code: 2, message: "boom" } });
        await h.app.syncNow();
        expect(fake.getMemoDirect(note.id)).toBeUndefined();
        const [failedRow] = await listNotes(h);
        expect(failedRow.syncState).toBe("error");
        expect(failedRow.error).toContain("500");

        const ok = await h.app.syncNow();
        expect(ok.ok).toBe(true);
        expect(fake.getMemoDirect(note.id)?.content).toBe("retry me");
        expect([...fake.memos.values()].filter(m => m.uid === note.id)).toHaveLength(1);
        expect((await listNotes(h))[0].syncState).toBe("synced");
    });

    it("does NOT treat a non-JSON 2xx memo list as 'everything deleted'", async () => {
        const fake = new FakeMemos();
        fake.users.set("owner", { username: "owner", password: "pw", displayName: "owner" });
        fake.pats.set("memos_pat_good", { username: "owner", description: "test" });
        const h = appFor({ fake, seeded: false, config: { pat: "memos_pat_good" }, app: { fetchImpl: fake.fetch } });

        const note = await createNote(h, "must survive a proxy error page");
        await h.app.syncNow();
        expect(fake.getMemoDirect(note.id)).toBeDefined();

        fake.fault({ method: "GET", pathIncludes: "/api/memos?", status: 200, rawBody: "<html>login page</html>" });
        const report = await h.app.syncNow();
        expect(report.ok).toBe(false);
        expect(report.error).toMatch(/non-JSON/i);

        // The local note is still there, still synced, not hard-deleted.
        const rows = await listNotes(h);
        expect(rows.map(n => n.id)).toEqual([note.id]);
        expect(fake.getMemoDirect(note.id)).toBeDefined();

        const recovered = await h.app.syncNow();
        expect(recovered.ok).toBe(true);
        expect(await listNotes(h)).toHaveLength(1);
    });

    it("keeps local notes when Memos returns an empty 200 body for the list", async () => {
        const fake = new FakeMemos();
        fake.users.set("owner", { username: "owner", password: "pw", displayName: "owner" });
        fake.pats.set("memos_pat_good", { username: "owner", description: "test" });
        const h = appFor({ fake, seeded: false, config: { pat: "memos_pat_good" }, app: { fetchImpl: fake.fetch } });

        const note = await createNote(h, "survives empty body");
        await h.app.syncNow();
        fake.fault({ method: "GET", pathIncludes: "/api/memos?", status: 200, rawBody: "" });
        const report = await h.app.syncNow();
        expect(report.ok).toBe(false);
        expect(report.error).toMatch(/empty response/i);
        expect((await listNotes(h)).map(n => n.id)).toEqual([note.id]);
    });

    it("does not delete local notes on a Memos JSON 200 without a memos array", async () => {
        const fake = new FakeMemos();
        fake.users.set("owner", { username: "owner", password: "pw", displayName: "owner" });
        fake.pats.set("memos_pat_good", { username: "owner", description: "test" });
        const h = appFor({ fake, seeded: false, config: { pat: "memos_pat_good" }, app: { fetchImpl: fake.fetch } });

        const note = await createNote(h, "survives odd JSON");
        await h.app.syncNow();
        fake.fault({ method: "GET", pathIncludes: "/api/memos?", status: 200, body: { unexpected: true } });
        const report = await h.app.syncNow();
        expect(report.ok).toBe(false);
        expect(report.error).toMatch(/unexpected memo list/i);
        expect((await listNotes(h)).map(n => n.id)).toEqual([note.id]);
    });
});

describe("integration: reconcile with Memos", () => {
    function seededApp() {
        const fake = new FakeMemos();
        fake.users.set("owner", { username: "owner", password: "pw", displayName: "owner" });
        fake.pats.set("memos_pat_good", { username: "owner", description: "test" });
        const h = appFor({ fake, seeded: false, config: { pat: "memos_pat_good" }, app: { fetchImpl: fake.fetch } });
        return { fake, h };
    }

    it("pulls memos added externally and edits made outside the plugin", async () => {
        const { fake, h } = seededApp();
        const external = fake.addMemo({ uid: "remote-1", content: "written in the Memos UI #ext" });
        await h.app.syncNow();

        let notes = await listNotes(h);
        expect(notes.map(n => n.id)).toEqual([external.uid]);
        expect(notes[0].content).toBe("written in the Memos UI #ext");
        expect(notes[0].tags).toContain("ext");
        expect(notes[0].syncState).toBe("synced");

        fake.editMemo(external.uid, { content: "edited in Memos #new", pinned: true });
        await h.app.syncNow();
        notes = await listNotes(h);
        expect(notes[0].content).toBe("edited in Memos #new");
        expect(notes[0].pinned).toBe(true);
        expect(notes[0].tags).toEqual(["new"]);
    });

    it("adopts an external delete but recreates a note edited locally", async () => {
        const { fake, h } = seededApp();
        const clean = await createNote(h, "clean external delete");
        const dirty = await createNote(h, "edited locally");
        await h.app.syncNow();
        expect(fake.memos.size).toBe(2);

        // Clean note deleted remotely -> disappears locally.
        fake.deleteMemoDirect(clean.id);
        // Another note deleted remotely while edited locally -> recreated.
        const before = h.app.state.getNoteRow(dirty.id)!;
        h.app.state.putNote({
            ...before,
            content: "edited locally while offline",
            sync_state: "pending",
        });
        fake.deleteMemoDirect(dirty.id);

        await h.app.syncNow();
        const notes = await listNotes(h);
        expect(notes.map(n => n.id)).toEqual([dirty.id]);
        expect(notes[0].content).toBe("edited locally while offline");
        expect(notes[0].syncState).toBe("synced");
        expect(fake.getMemoDirect(dirty.id)?.content).toBe("edited locally while offline");
    });

    it("local edits win a two-sided conflict and are pushed back to Memos", async () => {
        const { fake, h } = seededApp();
        const note = await createNote(h, "base");
        await h.app.syncNow();

        fake.setOffline(true);
        await h.app.rpc("updateNote", { id: note.id, content: "local version" });
        fake.editMemo(note.id, { content: "remote version" });
        fake.setOffline(false);

        await h.app.syncNow();
        expect(fake.getMemoDirect(note.id)?.content).toBe("local version");
        expect((await listNotes(h))[0].content).toBe("local version");
        expect((await listNotes(h))[0].syncState).toBe("synced");
    });

    it("paginates through all remote memos", async () => {
        const fake = new FakeMemos({ maxPageSize: 2 });
        fake.users.set("owner", { username: "owner", password: "pw", displayName: "owner" });
        fake.pats.set("memos_pat_good", { username: "owner", description: "test" });
        const h = appFor({ fake, seeded: false, config: { pat: "memos_pat_good" }, app: { fetchImpl: fake.fetch } });

        for (let i = 0; i < 5; i++) fake.addMemo({ uid: `m-${i}`, content: `remote ${i}` });
        const report = await h.app.syncNow();
        expect(report.ok).toBe(true);
        const notes = await listNotes(h);
        expect(notes).toHaveLength(5);
        expect(notes.map(n => n.content)).toEqual(["remote 0", "remote 1", "remote 2", "remote 3", "remote 4"]);
    });

    it("ignores other creators and archived memos", async () => {
        const fake = new FakeMemos();
        fake.users.set("owner", { username: "owner", password: "pw", displayName: "owner" });
        fake.pats.set("memos_pat_good", { username: "owner", description: "test" });
        const h = appFor({ fake, seeded: false, config: { pat: "memos_pat_good" }, app: { fetchImpl: fake.fetch } });

        fake.addMemo({ uid: "mine", content: "owned by me" });
        fake.addMemo({ uid: "theirs", content: "someone else", creator: "users/other" });
        const archived = fake.addMemo({ uid: "archived", content: "archived" });
        archived.state = "ARCHIVED";
        await h.app.syncNow();

        expect((await listNotes(h)).map(n => n.id)).toEqual(["mine"]);
    });

    it("replays an offline create whose id already exists remotely without duplicating", async () => {
        const { fake, h } = seededApp();
        fake.setOffline(true);
        const clientId = "note-duplicate-case";
        await createNote(h, "offline local version", clientId);
        await h.app.syncNow();

        fake.addMemo({ uid: clientId, content: "stale server version" });
        fake.setOffline(false);
        await h.app.syncNow();

        expect([...fake.memos.values()].filter(m => m.uid === clientId)).toHaveLength(1);
        expect(fake.getMemoDirect(clientId)?.content).toBe("offline local version");
        const rows = await listNotes(h);
        expect(rows).toHaveLength(1);
        expect(rows[0].syncState).toBe("synced");
    });
});

describe("integration: timestamps adopted from Memos", () => {
    it("uses Memos' clock for a freshly synced note so clock skew does not mark it edited", async () => {
        // FakeMemos' clock starts in 2026-01-01 while the test machine clock is
        // years ahead; a freshly created note must still have updated === created.
        const fake = new FakeMemos();
        const h = appFor({ fake, seeded: true });
        const note = await createNote(h, "freshly synced");
        await h.app.syncNow();

        const stored = fake.getMemoDirect(note.id);
        expect(stored).toBeTruthy();
        const [row] = await listNotes(h);
        expect(row.createdAt).toBe(stored!.createTime);
        expect(row.updatedAt).toBe(stored!.updateTime);
        expect(Date.parse(row.updatedAt) - Date.parse(row.createdAt)).toBe(0);
    });

    it("keeps the local edit time when Memos lags behind after a PATCH", async () => {
        const fake = new FakeMemos();
        const h = appFor({ fake, seeded: true });
        const note = await createNote(h, "original");
        await h.app.syncNow();
        await new Promise(r => setTimeout(r, 10));
        await h.app.rpc("updateNote", { id: note.id, content: "changed" });
        await h.app.syncNow();

        const [row] = await listNotes(h);
        expect(row.content).toBe("changed");
        expect(Date.parse(row.updatedAt) - Date.parse(row.createdAt)).toBeGreaterThan(0);
    });
});

describe("integration: RPC validation, settings, positions, backup", () => {
    function seededApp(config: Partial<CoreConfig> = {}) {
        const fake = new FakeMemos();
        fake.users.set("owner", { username: "owner", password: "pw", displayName: "owner" });
        fake.pats.set("memos_pat_good", { username: "owner", description: "test" });
        const h = appFor({ fake, seeded: false, config: { pat: "memos_pat_good", ...config }, app: { fetchImpl: fake.fetch } });
        return { fake, h };
    }

    it("validates note input and never returns tombstones for a deleted id", async () => {
        const { h } = seededApp();
        await expect(h.app.rpc("createNote", { content: "   " })).rejects.toBeInstanceOf(UserError);
        await expect(h.app.rpc("createNote", { content: 42 })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("updateNote", { id: "missing", content: "x" })).rejects.toMatchObject({ code: "not_found" });
        await expect(h.app.rpc("updateNote", { id: "missing" })).rejects.toThrow();

        const note = await createNote(h, "to be deleted");
        await h.app.syncNow();
        await h.app.rpc("deleteNote", { id: note.id });
        await expect(h.app.rpc("deleteNote", { id: note.id })).rejects.toMatchObject({ code: "not_found" });
        // Reusing a deleted client id must not resurrect the tombstone.
        const fresh = await createNote(h, "fresh note", note.id);
        expect(fresh.id).not.toBe(note.id);
        expect(fresh.content).toBe("fresh note");
        await expect(h.app.rpc("updateNote", { id: note.id, content: "zombie" })).rejects.toMatchObject({ code: "not_found" });
    });

    it("deduplicates retries with the same clientId and trims content", async () => {
        const { h } = seededApp();
        const a = await createNote(h, "  same text #tag  ", "client-fixed-1");
        const b = await createNote(h, "different text", "client-fixed-1");
        expect(a.id).toBe("client-fixed-1");
        expect(b.id).toBe("client-fixed-1");
        expect(b.content).toBe("  same text #tag  ".trim());
        expect(await listNotes(h)).toHaveLength(1);
    });

    it("enforces content limits and tag extraction through RPC", async () => {
        const { h } = seededApp();
        await expect(h.app.rpc("createNote", { content: "x".repeat(2001) })).rejects.toMatchObject({ code: "invalid_input" });
        const note = await createNote(h, "alpha #one #two");
        expect(note.tags).toEqual(["one", "two"]);
        const filtered = await listNotes(h, { tag: "one" });
        expect(filtered.map(n => n.id)).toEqual([note.id]);
        expect(await listNotes(h, { query: "does-not-match" })).toHaveLength(0);
        await expect(h.app.rpc("listNotes", { query: 5 })).rejects.toMatchObject({ code: "invalid_input" });
    });

    it("saves valid settings, rejects invalid ones, and never exposes the PAT", async () => {
        const { h } = seededApp();
        const got = (await h.app.rpc("getSettings", {})) as { settings: PublicSettings };
        expect(got.settings.patConfigured).toBe(true);
        expect("pat" in (got.settings as unknown as Record<string, unknown>)).toBe(false);

        const saved = (await h.app.rpc("saveSettings", {
            retention: 30,
            backupIntervalMinutes: 60,
            collapseAfterSeconds: 300,
            memosUrl: "http://127.0.0.1:5230",
        })) as { settings: PublicSettings };
        expect(saved.settings.retention).toBe(30);
        expect(saved.settings.backupIntervalMinutes).toBe(60);
        expect(saved.settings.collapseAfterSeconds).toBe(300);
        expect(saved.settings.patConfigured).toBe(true);
        const disk = JSON.parse(readFileSync(join(h.home, "config.json"), "utf-8")) as { pat: string; retention: number };
        expect(disk.pat).toBe("memos_pat_good");
        expect(disk.retention).toBe(30);

        await expect(h.app.rpc("saveSettings", { retention: 0 })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("saveSettings", { backupIntervalMinutes: 1 })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("saveSettings", { collapseAfterSeconds: 5 })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("saveSettings", { username: "someone-else" })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("saveSettings", { backupDir: join(h.app.config.memosDataDir, "nested") })).rejects.toMatchObject({
            code: "invalid_input",
        });
        await expect(h.app.rpc("saveSettings", { backupDir: "relative\\backups" })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("saveSettings", "not-an-object")).rejects.toMatchObject({ code: "invalid_input" });
        // Unchanged after failed saves.
        expect(h.app.config.retention).toBe(30);
    });

    it("replaces or clears the PAT through settings without logging it", async () => {
        const { h } = seededApp();
        await h.app.rpc("saveSettings", { pat: "  memos_pat_new_token  " });
        expect(h.app.config.pat).toBe("memos_pat_new_token");
        await h.app.rpc("saveSettings", { pat: "" });
        expect(h.app.config.pat).toBe("");
        const logs = (await h.app.rpc("tailLogs", { lines: 200 })) as { lines: string[] };
        expect(logs.lines.join("\n")).not.toContain("memos_pat_new_token");
        expect(logs.lines.join("\n")).not.toContain("memos_pat_good");
    });

    it("persists free note positions and rejects malformed ones", async () => {
        const { h } = seededApp();
        const initial = (await h.app.rpc("getNotePositions", {})) as { positions: NotePositions };
        expect(initial.positions).toEqual({});

        const saved = (await h.app.rpc("saveNotePositions", {
            positions: { "note-a": { x: 120.4, y: -30.6 }, "note-b": { x: 999999999, y: 5 } },
        })) as { ok: true; positions: NotePositions };
        expect(saved.positions["note-a"]).toEqual({ x: 120, y: -31 });
        expect(saved.positions["note-b"]).toEqual({ x: 1000000, y: 5 });

        const again = (await h.app.rpc("getNotePositions", {})) as { positions: NotePositions };
        expect(again.positions).toEqual(saved.positions);

        await expect(h.app.rpc("saveNotePositions", { positions: [] })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("saveNotePositions", { positions: { a: { x: "1", y: 2 } } })).rejects.toMatchObject({
            code: "invalid_input",
        });
        await expect(h.app.rpc("saveNotePositions", { positions: { a: { x: 1, y: null } } })).rejects.toMatchObject({
            code: "invalid_input",
        });
        expect(((await h.app.rpc("getNotePositions", {})) as { positions: NotePositions }).positions).toEqual(saved.positions);
    });

    it("reports notes counts and supports bounded log tails", async () => {
        const { h } = seededApp();
        await createNote(h, "one");
        await createNote(h, "two");
        await h.app.syncNow();
        const status = (await h.app.rpc("status", {})) as CoreStatus;
        expect(status.notes.total).toBe(2);
        expect(status.notes.pending).toBe(0);
        expect(status.notes.error).toBe(0);

        const tail = (await h.app.rpc("tailLogs", { lines: 3 })) as { lines: string[] };
        expect(Array.isArray(tail.lines)).toBe(true);
        expect(tail.lines.length).toBeLessThanOrEqual(3);
        await expect(h.app.rpc("tailLogs", { lines: 0 })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("tailLogs", { lines: 100000 })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("tailLogs", { lines: "5" })).rejects.toMatchObject({ code: "invalid_input" });
        await expect(h.app.rpc("notARealMethod", {})).rejects.toMatchObject({ code: "invalid_input" });
    });

    it("runs a backup through RPC, records status, and prunes by retention", async () => {
        const fake = new FakeMemos();
        fake.users.set("owner", { username: "owner", password: "pw", displayName: "owner" });
        fake.pats.set("memos_pat_good", { username: "owner", description: "test" });
        const h = appFor({ fake, seeded: false, config: { pat: "memos_pat_good", memosManage: false } });
        const { mkdirSync } = await import("node:fs");
        const { DatabaseSync } = await import("node:sqlite");
        const dataDir = h.app.config.memosDataDir;
        const backupDir = join(h.home, "my-backups");
        mkdirSync(join(dataDir, "assets", "attachments"), { recursive: true });
        const db = new DatabaseSync(join(dataDir, "memos_prod.db"));
        db.exec("CREATE TABLE memo (id TEXT PRIMARY KEY, content TEXT NOT NULL)");
        db.prepare("INSERT INTO memo (id, content) VALUES (?, ?)").run("m1", "hello");
        db.close();

        const saved = (await h.app.rpc("saveSettings", { backupDir, retention: 1 })) as { settings: PublicSettings };
        expect(saved.settings.backupDir).toBe(backupDir);

        const first = (await h.app.rpc("backupNow", {})) as BackupResult;
        expect(first.ok).toBe(true);
        expect(first.snapshot).toMatch(/^backup-\d{8}-\d{6}/);
        expect(first.memoCount).toBe(1);
        const status1 = (await h.app.rpc("status", {})) as CoreStatus;
        expect(status1.backup.configured).toBe(true);
        expect(status1.backup.lastOk).toBe(true);
        expect(status1.backup.snapshots).toBe(1);

        const second = (await h.app.rpc("backupNow", {})) as BackupResult;
        expect(second.ok).toBe(true);
        expect(second.snapshot).not.toBe(first.snapshot);
        const status2 = (await h.app.rpc("status", {})) as CoreStatus;
        expect(status2.backup.snapshots).toBe(1);
        expect(status2.backup.lastSnapshot).toBe(second.snapshot);
    });

    it("reports backupNow failure when no backup folder or no Memos data exists", async () => {
        const { fake, h } = seededApp();
        const noDir = (await h.app.rpc("backupNow", {})) as BackupResult;
        expect(noDir.ok).toBe(false);
        expect(noDir.error).toMatch(/No backup folder/i);

        const backupDir = join(h.home, "backups");
        await h.app.rpc("saveSettings", { backupDir });
        const missing = (await h.app.rpc("backupNow", {})) as BackupResult;
        expect(missing.ok).toBe(false);
        expect(missing.error).toMatch(/data folder not found/i);
        expect(fake.memos.size).toBe(0);

        const status = (await h.app.rpc("status", {})) as CoreStatus;
        expect(status.backup.lastOk).toBe(false);
        expect(status.backup.lastError).toMatch(/data folder not found/i);
    });

    it("surfaces an unsupported Memos version in status without breaking notes", async () => {
        const fake = new FakeMemos({ version: "0.24.0" });
        fake.users.set("owner", { username: "owner", password: "pw", displayName: "owner" });
        fake.pats.set("memos_pat_good", { username: "owner", description: "test" });
        const h = appFor({ fake, seeded: false, config: { pat: "memos_pat_good" }, app: { fetchImpl: fake.fetch } });
        const status = (await h.app.rpc("status", {})) as CoreStatus;
        expect(status.memos.reachable).toBe(true);
        expect(status.memos.version).toBe("0.24.0");
        expect(status.memos.versionOk).toBe(false);
        expect(status.memos.error).toMatch(/Unsupported Memos version/);
    });

    it("shows an offline Memos status with the probe error", async () => {
        const fake = new FakeMemos();
        fake.setOffline(true);
        const h = appFor({ fake, seeded: false, app: { fetchImpl: fake.fetch } });
        const status = (await h.app.rpc("status", {})) as CoreStatus;
        expect(status.memos.reachable).toBe(false);
        expect(status.memos.running).toBe(false);
        expect(status.memos.error).toBeTruthy();
    });
});
