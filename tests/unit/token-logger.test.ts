import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initLogger, log, redact, resetLoggerForTests, tailLogs } from "../../src/core/logger.ts";
import { extractBearer, loadOrCreateToken, tokenEquals } from "../../src/core/token.ts";

let dir: string;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mn-token-"));
    resetLoggerForTests();
});
afterEach(() => {
    resetLoggerForTests();
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe("token", () => {
    it("creates a 64-hex token and reuses it", () => {
        const file = join(dir, "sub", "core-token.txt");
        const t1 = loadOrCreateToken(file);
        expect(t1).toMatch(/^[0-9a-f]{64}$/);
        expect(loadOrCreateToken(file)).toBe(t1);
        expect(readFileSync(file, "utf-8").trim()).toBe(t1);
    });

    it("regenerates a corrupt or short token file", () => {
        const file = join(dir, "core-token.txt");
        writeFileSync(file, "not-a-token", "utf-8");
        const t = loadOrCreateToken(file);
        expect(t).toMatch(/^[0-9a-f]{64}$/);
        expect(t).not.toBe("not-a-token");
        writeFileSync(file, "abcd", "utf-8");
        const t2 = loadOrCreateToken(file);
        expect(t2).toMatch(/^[0-9a-f]{64}$/);
        expect(t2).not.toBe(t);
    });

    it("tokenEquals compares constant-time and rejects bad input", () => {
        const t = "a".repeat(64);
        expect(tokenEquals(t, t)).toBe(true);
        expect(tokenEquals("b".repeat(64), t)).toBe(false);
        expect(tokenEquals(t + "x", t)).toBe(false);
        expect(tokenEquals("", t)).toBe(false);
        expect(tokenEquals(undefined, t)).toBe(false);
        expect(tokenEquals(123, t)).toBe(false);
    });

    it("extractBearer parses only well-formed headers", () => {
        expect(extractBearer("Bearer abc123")).toBe("abc123");
        expect(extractBearer("bearer   abc123  ")).toBe("abc123");
        expect(extractBearer("Basic abc123")).toBe("");
        expect(extractBearer("Bearer")).toBe("");
        expect(extractBearer("Bearer a b")).toBe("");
        expect(extractBearer(undefined)).toBe("");
        expect(extractBearer(["Bearer abc"])).toBe("");
    });
});

describe("logger", () => {
    it("redacts PATs, bearer tokens and pat JSON fields", () => {
        expect(redact("token memos_pat_AbC123_-x here")).toBe("token memos_pat_[redacted] here");
        expect(redact("Authorization: Bearer abcdefgh12345678")).toBe("Authorization: Bearer [redacted]");
        expect(redact('{"pat":"memos_pat_whatever"}')).toBe('{"pat":"[redacted]"}');
        expect(redact('{"pat":"anything"}')).toBe('{"pat":"[redacted]"}');
        expect(redact("no secrets here")).toBe("no secrets here");
    });

    it("keeps a ring buffer and tailLogs clamps", () => {
        for (let i = 0; i < 600; i++) log("info", `line-${i}`);
        const tail = tailLogs(10);
        expect(tail).toHaveLength(10);
        expect(tail[9]).toContain("line-599");
        expect(tail[0]).toContain("line-590");
        expect(tailLogs(1)).toHaveLength(1);
        expect(tailLogs(0)).toHaveLength(1);
        expect(tailLogs(9999)).toHaveLength(500);
        expect(tailLogs()).toHaveLength(100);
    });

    it("redacts message and extra fields, and formats levels", () => {
        log("warn", "using memos_pat_secret123", { pat: "memos_pat_extrasecret" });
        const lines = tailLogs(1);
        expect(lines[0]).toContain("WARN");
        expect(lines[0]).not.toContain("memos_pat_secret123");
        expect(lines[0]).not.toContain("memos_pat_extrasecret");
        expect(lines[0]).toContain("[redacted]");
    });

    it("writes to the log file and rotates above 1 MiB", () => {
        const file = join(dir, "logs", "core.log");
        initLogger(file, { echo: false });
        log("info", "hello-file");
        expect(readFileSync(file, "utf-8")).toContain("hello-file");

        // Blow past 1 MiB and log again -> rotation to .1
        writeFileSync(file, "x".repeat(1024 * 1024 + 10), "utf-8");
        log("info", "after-rotate");
        expect(existsSync(file + ".1")).toBe(true);
        expect(statSync(file + ".1").size).toBeGreaterThan(1024 * 1024);
        expect(readFileSync(file, "utf-8")).toContain("after-rotate");
        expect(readdirSync(join(dir, "logs")).sort()).toEqual(["core.log", "core.log.1"]);
    });

    it("does not throw when the log path is unusable", () => {
        const file = join(dir, "blocked");
        mkdirSync(file);
        initLogger(join(file, "core.log")); // dir where file expected -> append fails silently
        expect(() => log("error", "still fine")).not.toThrow();
        expect(tailLogs(1)[0]).toContain("still fine");
    });
});
