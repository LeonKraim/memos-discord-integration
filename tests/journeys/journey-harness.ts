/**
 * Journey harness: wires the real plugin CoreClient + React UI to the real
 * CoreApp + NotesSync + MemosClient against FakeMemos. No mocked client.
 */
import { CoreApp } from "../../src/core/app.ts";
import { UserError } from "../../src/core/errors.ts";
import { resetLoggerForTests } from "../../src/core/logger.ts";
import type { CoreConfig } from "../../src/core/config.ts";
import { createCoreClient, type CoreClient, type FolderPicker, type NativeEnvelope } from "../../src/userplugins/memosNotes/client.ts";
import { makeTempHome, writeTestConfig } from "../helpers/core-harness.ts";
import { FakeMemos } from "../helpers/fake-memos.ts";

export const JOURNEY_PAT = "memos_pat_journey_0123456789";

export function seededFake(): FakeMemos {
    const fake = new FakeMemos();
    fake.users.set("owner", { username: "owner", password: "pw", displayName: "Owner" });
    fake.pats.set(JOURNEY_PAT, { username: "owner", description: "journey" });
    return fake;
}

export interface JourneyOptions {
    fake?: FakeMemos;
    config?: Partial<CoreConfig>;
    pickFolder?: FolderPicker;
}

export interface Journey {
    fake: FakeMemos;
    app: CoreApp;
    client: CoreClient;
    home: string;
    cleanup(): Promise<void>;
}

export function makeJourney(opts: JourneyOptions = {}): Journey {
    resetLoggerForTests();
    const fake = opts.fake ?? seededFake();
    const tmp = makeTempHome("mn-journey-");
    writeTestConfig(tmp.paths, {
        memosUrl: fake.baseUrl,
        memosManage: false,
        username: "owner",
        pat: JOURNEY_PAT,
        ...opts.config,
    });
    const app = new CoreApp(tmp.paths, {
        startTimers: false,
        fetchImpl: fake.fetch,
        echoLogs: false,
    });
    const call = async (method: string, params?: unknown): Promise<NativeEnvelope> => {
        try {
            const result = await app.rpc(method, params);
            return { ok: true, result };
        } catch (e) {
            if (e instanceof UserError) {
                return { ok: false, error: { code: e.code, message: e.message } };
            }
            return { ok: false, error: { code: "internal", message: e instanceof Error ? e.message : String(e) } };
        }
    };
    const client = createCoreClient((method, params) => call(method, params), opts.pickFolder);
    return {
        fake,
        app,
        client,
        home: tmp.home,
        async cleanup() {
            try { await app.syncNow(); } catch { /* ignore */ }
            try { await app.dispose(); } catch { /* ignore */ }
            tmp.cleanup();
        },
    };
}

export async function seedCoreNotes(j: Journey, contents: string[]): Promise<string[]> {
    const ids: string[] = [];
    for (const [i, content] of contents.entries()) {
        // Space creations apart so createdAt (and therefore conversation
        // order) is strictly increasing instead of depending on millisecond ties.
        if (i > 0) await new Promise(r => setTimeout(r, 5));
        const res = (await j.app.rpc("createNote", { content })) as { note: { id: string } };
        ids.push(res.note.id);
    }
    await j.app.syncNow();
    return ids;
}
