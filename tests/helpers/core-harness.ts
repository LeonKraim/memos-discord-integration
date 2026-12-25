/**
 * Shared helpers for core tests: temp homes, config seeding, CoreApp creation.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CoreApp, type CoreAppOptions } from "../../src/core/app.ts";
import { defaultConfig, saveConfig, type CoreConfig } from "../../src/core/config.ts";
import { resetLoggerForTests } from "../../src/core/logger.ts";
import { appPaths, type AppPaths } from "../../src/core/paths.ts";
import { FakeMemos } from "./fake-memos.ts";

export interface TempHome {
    home: string;
    paths: AppPaths;
    cleanup(): void;
}

export function makeTempHome(prefix = "mn-test-"): TempHome {
    const home = mkdtempSync(join(tmpdir(), prefix));
    return {
        home,
        paths: appPaths(home),
        cleanup: () => {
            try {
                rmSync(home, { recursive: true, force: true });
            } catch { /* windows can hold files briefly; best effort */ }
        },
    };
}

export function writeTestConfig(paths: AppPaths, overrides: Partial<CoreConfig> = {}): CoreConfig {
    const base = defaultConfig(paths);
    const cfg: CoreConfig = { ...base, memosManage: false, ...overrides };
    if (overrides.backupDir === undefined && overrides.memosDataDir !== undefined) {
        // Caller may relocate data dir; keep backup dir empty unless given.
        cfg.backupDir = "";
    }
    saveConfig(paths, cfg);
    return cfg;
}

/** Seed a fake Memos instance with an owner user and a PAT the core can use. */
export function seedFakeOwner(
    fake: FakeMemos,
    username = "owner",
    pat = "memos_pat_test_owner_token_0123456789",
): string {
    fake.users.set(username, { username, password: "seeded-password", displayName: username });
    fake.pats.set(pat, { username, description: "seeded" });
    return pat;
}

export interface HarnessOptions {
    fake?: FakeMemos;
    config?: Partial<CoreConfig>;
    app?: CoreAppOptions;
    /** Seed owner+PAT into the fake and put that PAT in config (skips first-run setup). */
    seeded?: boolean;
}

export interface AppHarness extends TempHome {
    app: CoreApp;
    cfg: CoreConfig;
    dispose(): Promise<void>;
}

export function makeApp(opts: HarnessOptions = {}): AppHarness {
    resetLoggerForTests();
    const tmp = makeTempHome();
    const fake = opts.fake;
    const overrides: Partial<CoreConfig> = {
        memosUrl: fake?.baseUrl ?? "http://127.0.0.1:1",
        memosManage: false,
        username: "owner",
        ...opts.config,
    };
    if (fake && opts.seeded) {
        const pat = seedFakeOwner(fake, overrides.username ?? "owner");
        overrides.pat = pat;
    }
    const cfg = writeTestConfig(tmp.paths, overrides);
    const app = new CoreApp(tmp.paths, {
        startTimers: false,
        fetchImpl: fake?.fetch,
        echoLogs: false,
        ...opts.app,
    });
    return {
        ...tmp,
        app,
        cfg,
        async dispose() {
            await app.dispose();
            tmp.cleanup();
        },
    };
}

export function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}
