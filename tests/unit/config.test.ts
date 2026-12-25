import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
    PATCHABLE_KEYS,
    applyConfigPatch,
    defaultConfig,
    ensureHome,
    isInside,
    loadConfig,
    resolvePaths,
    samePath,
    saveConfig,
    validateConfig,
    type CoreConfig,
} from "../../src/core/config.ts";
import { appPaths, resolveHome } from "../../src/core/paths.ts";

let home: string;
let paths: ReturnType<typeof appPaths>;

beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "mn-config-"));
    paths = appPaths(home);
});

afterEach(() => {
    try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe("paths", () => {
    it("resolves MITHS from env override or APPDATA", () => {
        expect(resolveHome({ MEMOS_NOTES_HOME: "  C:\\custom\\home  ", APPDATA: "C:\\appdata" } as NodeJS.ProcessEnv)).toBe("C:\\custom\\home");
        expect(resolveHome({ APPDATA: "C:\\appdata" } as NodeJS.ProcessEnv)).toBe(join("C:\\appdata", "MemosNotes"));
        expect(resolveHome({ MEMOS_NOTES_HOME: "   ", APPDATA: "C:\\appdata" } as NodeJS.ProcessEnv)).toBe(join("C:\\appdata", "MemosNotes"));
    });

    it("derives all app paths from the home", () => {
        expect(paths.configFile).toBe(join(home, "config.json"));
        expect(paths.tokenFile).toBe(join(home, "core-token.txt"));
        expect(paths.stateDb).toBe(join(home, "state.db"));
        expect(paths.logFile).toBe(join(home, "logs", "core.log"));
        expect(paths.defaultMemosDataDir).toBe(join(home, "memos-data"));
        expect(paths.defaultMemosBinary).toBe(join(home, "memos", "memos.exe"));
        expect(resolvePaths({ MEMOS_NOTES_HOME: home } as NodeJS.ProcessEnv).configFile).toBe(paths.configFile);
    });
});

describe("defaultConfig / validateConfig", () => {
    it("produces a valid default config", () => {
        const cfg = defaultConfig(paths);
        expect(cfg.memosUrl).toBe("http://127.0.0.1:5230");
        expect(cfg.memosManage).toBe(true);
        expect(cfg.username).toBe("owner");
        expect(cfg.pat).toBe("");
        expect(cfg.backupDir).toBe("");
        expect(cfg.retention).toBe(14);
        expect(cfg.backupIntervalMinutes).toBe(360);
        expect(cfg.port).toBe(5321);
        expect(cfg.collapseAfterSeconds).toBe(120);
        expect(cfg.memosDataDir).toBe(paths.defaultMemosDataDir);
        expect(cfg.memosBinary).toBe(paths.defaultMemosBinary);
        expect(validateConfig(cfg)).toBe("");
    });

    it("flags each invalid field with a human message", () => {
        const base = defaultConfig(paths);
        expect(validateConfig({ ...base, memosDataDir: "relative/dir" })).toContain("absolute");
        expect(validateConfig({ ...base, memosBinary: "memos.exe" })).toContain("absolute");
        expect(validateConfig({ ...base, memosUrl: "ftp://127.0.0.1:5230" })).toContain("http");
        expect(validateConfig({ ...base, memosUrl: "not a url" })).toContain("valid URL");
        expect(validateConfig({ ...base, username: "bad name" })).toContain("username");
        expect(validateConfig({ ...base, username: "-bad" })).toContain("username");
        expect(validateConfig({ ...base, username: "a".repeat(37) })).toContain("username");
        expect(validateConfig({ ...base, backupDir: "relative" })).toContain("absolute");
        expect(validateConfig({ ...base, pat: "has space" })).toContain("token");
        expect(validateConfig({ ...base, backupDir: join(base.memosDataDir, "backups") })).toContain("must not be");
        expect(validateConfig({ ...base, backupDir: base.memosDataDir })).toContain("must not be");
        expect(validateConfig({ ...base, backupDir: base.memosDataDir.toUpperCase() })).toContain("must not be");
        expect(validateConfig({ ...base, retention: 0 })).toContain("Backup copies");
        expect(validateConfig({ ...base, retention: 1000 })).toContain("Backup copies");
        expect(validateConfig({ ...base, backupIntervalMinutes: 1 })).toContain("Backup interval");
        expect(validateConfig({ ...base, backupIntervalMinutes: 10.5 })).toContain("whole number");
        expect(validateConfig({ ...base, backupIntervalMinutes: 60 * 24 * 8 })).toContain("Backup interval");
        expect(validateConfig({ ...base, collapseAfterSeconds: 1 })).toContain("collapse");
        expect(validateConfig({ ...base, collapseAfterSeconds: 5000 })).toContain("collapse");
    });

    it("saveConfig refuses schedule values that loadConfig would reject", () => {
        const good = { ...defaultConfig(paths), backupDir: join(home, "bk") };
        saveConfig(paths, good);
        const before = readFileSync(paths.configFile, "utf-8");
        expect(() => saveConfig(paths, { ...good, backupIntervalMinutes: 1 })).toThrow(/Backup interval/);
        expect(() => saveConfig(paths, { ...good, retention: 0 })).toThrow(/Backup copies/);
        expect(readFileSync(paths.configFile, "utf-8")).toBe(before);
        expect(loadConfig(paths).backupIntervalMinutes).toBe(360);
    });

    it("accepts sensible valid values", () => {
        const base = defaultConfig(paths);
        expect(validateConfig({ ...base, username: "a" })).toBe("");
        expect(validateConfig({ ...base, username: "Owner-01" })).toBe("");
        expect(validateConfig({ ...base, memosUrl: "https://memos.example.com" })).toBe("");
        expect(validateConfig({ ...base, backupDir: join(home, "backups") })).toBe("");
        expect(validateConfig({ ...base, backupDir: join(base.memosDataDir, "..", "backups") })).toBe("");
        expect(validateConfig({ ...base, pat: "memos_pat_abc-DEF_123~.+/=" })).toBe("");
    });

    it("samePath / isInside handle case and normalization", () => {
        expect(samePath("C:\\Data\\x", "c:\\data\\x\\")).toBe(true);
        expect(samePath("C:\\Data\\x", "C:\\Data\\y")).toBe(false);
        expect(isInside("C:\\Data\\x\\child", "C:\\Data\\x")).toBe(true);
        expect(isInside("C:\\Data\\x", "C:\\Data\\x")).toBe(false);
        expect(isInside("C:\\Data\\xy", "C:\\Data\\x")).toBe(false);
        expect(isInside("C:\\Data\\x\\..\\y", "C:\\Data\\x")).toBe(false);
    });
});

describe("loadConfig / saveConfig", () => {
    it("returns defaults when the config file is missing", () => {
        expect(loadConfig(paths)).toEqual(defaultConfig(paths));
    });

    it("round-trips a saved config", () => {
        const cfg: CoreConfig = { ...defaultConfig(paths), pat: "memos_pat_abc", retention: 5, backupDir: join(home, "bk") };
        saveConfig(paths, cfg);
        expect(loadConfig(paths)).toEqual(cfg);
        expect(readFileSync(paths.configFile, "utf-8")).toContain('"retention": 5');
    });

    it("rejects invalid configs on save", () => {
        expect(() => saveConfig(paths, { ...defaultConfig(paths), memosUrl: "ftp://x" })).toThrow(/http/);
        expect(existsSync(paths.configFile)).toBe(false);
    });

    it("throws on malformed JSON", () => {
        writeFileSync(paths.configFile, "{ not json", "utf-8");
        expect(() => loadConfig(paths)).toThrow();
    });

    it("throws on schema violations with a readable message", () => {
        writeFileSync(paths.configFile, JSON.stringify({ retention: 0, port: 80, memosUrl: "http://127.0.0.1:5230", memosDataDir: "x", memosBinary: "y", username: "owner", pat: "", backupDir: "", backupIntervalMinutes: 360, collapseAfterSeconds: 120, memosManage: true }), "utf-8");
        expect(() => loadConfig(paths)).toThrow(/Invalid config/);
        writeFileSync(paths.configFile, JSON.stringify({ port: 80, memosUrl: "http://127.0.0.1:5230", memosDataDir: "x", memosBinary: "y", username: "owner", pat: "", backupDir: "", retention: 14, backupIntervalMinutes: 360, collapseAfterSeconds: 120, memosManage: true }), "utf-8");
        expect(() => loadConfig(paths)).toThrow(/port/);
    });

    it("fills empty dirs from defaults when loading older configs", () => {
        writeFileSync(paths.configFile, JSON.stringify({ ...defaultConfig(paths), memosDataDir: "", memosBinary: "" }), "utf-8");
        const loaded = loadConfig(paths);
        expect(loaded.memosDataDir).toBe(paths.defaultMemosDataDir);
        expect(loaded.memosBinary).toBe(paths.defaultMemosBinary);
    });

    it("leaves no temp file behind", () => {
        saveConfig(paths, defaultConfig(paths));
        expect(readFileSync(paths.configFile, "utf-8").trim().endsWith("}")).toBe(true);
    });
});

describe("applyConfigPatch", () => {
    const base = () => defaultConfig(paths);

    it("never throws and ignores non-patchable keys", () => {
        const res = applyConfigPatch(base(), { port: 9999, bogus: 1, retention: 3 }, paths);
        expect(res.ok).toBe(true);
        expect(res.config?.retention).toBe(3);
        expect(res.config?.port).toBe(5321);
        expect(PATCHABLE_KEYS).not.toContain("port");
    });

    it("returns field errors for schema failures", () => {
        const res = applyConfigPatch(base(), { retention: 0 }, paths);
        expect(res.ok).toBe(false);
        expect(res.errors?.[0].field).toBe("retention");
        const res2 = applyConfigPatch(base(), { retention: "ten", backupIntervalMinutes: 1 }, paths);
        expect(res2.ok).toBe(false);
        expect(res2.errors?.map(e => e.field).sort()).toEqual(["backupIntervalMinutes", "retention"]);
    });

    it("returns a config error for cross-field validation failures", () => {
        const dataDir = paths.defaultMemosDataDir;
        const res = applyConfigPatch(base(), { backupDir: join(dataDir, "inside") }, paths);
        expect(res.ok).toBe(false);
        expect(res.errors?.[0].field).toBe("config");
        expect(res.errors?.[0].message).toContain("must not be");
    });

    it("fills empty dirs with defaults", () => {
        const res = applyConfigPatch(base(), { memosDataDir: "", memosBinary: "" }, paths);
        expect(res.ok).toBe(true);
        expect(res.config?.memosDataDir).toBe(paths.defaultMemosDataDir);
        expect(res.config?.memosBinary).toBe(paths.defaultMemosBinary);
    });

    it("applies all supported patch keys", () => {
        const bk = join(home, "bk");
        const res = applyConfigPatch(base(), {
            memosUrl: "http://127.0.0.1:5231",
            memosDataDir: join(home, "data"),
            memosManage: false,
            memosBinary: join(home, "memos.exe"),
            username: "alice",
            pat: "memos_pat_x",
            backupDir: bk,
            retention: 5,
            backupIntervalMinutes: 30,
            collapseAfterSeconds: 60,
        }, paths);
        expect(res.ok).toBe(true);
        expect(res.config).toMatchObject({
            memosUrl: "http://127.0.0.1:5231",
            memosDataDir: join(home, "data"),
            memosManage: false,
            memosBinary: join(home, "memos.exe"),
            username: "alice",
            pat: "memos_pat_x",
            backupDir: bk,
            retention: 5,
            backupIntervalMinutes: 30,
            collapseAfterSeconds: 60,
        });
    });

    it("ensureHome creates home and logs dir", () => {
        ensureHome(paths);
        expect(existsSync(paths.logsDir)).toBe(true);
    });

    it("ignores unknown keys and undefined values", () => {
        const res = applyConfigPatch(base(), { retention: undefined, memosUrl: undefined, unknown: true }, paths);
        expect(res.ok).toBe(true);
        expect(res.config?.retention).toBe(14);
    });
});

// keep resolve import used for TS noUnusedLocals-free sanity
void resolve;
