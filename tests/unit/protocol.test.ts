import { describe, expect, it } from "vitest";
import {
    APP_NAME,
    CORE_METHODS,
    CORE_VERSION,
    DEFAULT_CORE_PORT,
    LIMITS,
    MAX_NOTE_BYTES,
    MAX_NOTE_CHARS,
    MAX_RPC_BODY_BYTES,
    MEMOS_DEFAULT_URL,
    checkContent,
    errorMessage,
    isUid,
    randomUid,
    utf8Bytes,
} from "../../src/shared/protocol.ts";

describe("protocol constants", () => {
    it("pins the wire contract", () => {
        expect(APP_NAME).toBe("MemosNotes");
        expect(CORE_VERSION).toBe("1.0.0");
        expect(DEFAULT_CORE_PORT).toBe(5321);
        expect(MEMOS_DEFAULT_URL).toBe("http://127.0.0.1:5230");
        expect(MAX_NOTE_CHARS).toBe(2000);
        expect(MAX_NOTE_BYTES).toBe(8000);
        expect(MAX_RPC_BODY_BYTES).toBe(64 * 1024);
        expect(CORE_METHODS).toEqual([
            "health", "status", "listNotes", "createNote", "updateNote", "deleteNote",
            "backupNow", "getSettings", "saveSettings", "tailLogs", "retrySync",
            "getNotePositions", "saveNotePositions",
            "beginAttachment", "appendAttachment", "finishAttachment", "cancelAttachment", "getAttachment",
            "fetchRemoteImage", "replaceAttachment",
        ]);
        expect(new Set(CORE_METHODS).size).toBe(CORE_METHODS.length);
        expect(LIMITS).toMatchObject({
            maxChars: 2000, maxBytes: 8000, maxQuery: 200, maxTag: 64, maxPat: 512, maxPath: 1024,
            minRetention: 1, maxRetention: 100, minIntervalMinutes: 5, maxIntervalMinutes: 10080,
            minCollapseSeconds: 15, maxCollapseSeconds: 3600, maxLogLines: 500,
        });
    });
});

describe("checkContent", () => {
    it("rejects non-strings", () => {
        expect(checkContent(undefined)).toEqual({ ok: false, error: "content must be a string" });
        expect(checkContent(42)).toEqual({ ok: false, error: "content must be a string" });
        expect(checkContent(null).ok).toBe(false);
        expect(checkContent({}).ok).toBe(false);
    });

    it("rejects empty and whitespace-only after trimming and stripping NUL", () => {
        expect(checkContent("")).toEqual({ ok: false, error: "Note cannot be empty" });
        expect(checkContent("   \n\t ")).toEqual({ ok: false, error: "Note cannot be empty" });
        expect(checkContent("\u0000\u0000")).toEqual({ ok: false, error: "Note cannot be empty" });
    });

    it("trims outer whitespace, removes NUL, keeps inner text verbatim", () => {
        expect(checkContent("  hello\u0000 world \n")).toEqual({ ok: true, value: "hello world" });
        expect(checkContent("line1\nline2")).toEqual({ ok: true, value: "line1\nline2" });
        expect(checkContent("emoji 😀")).toEqual({ ok: true, value: "emoji 😀" });
    });

    it("enforces the character limit after normalization", () => {
        const ok = checkContent("a".repeat(2000));
        expect(ok).toEqual({ ok: true, value: "a".repeat(2000) });
        const over = checkContent("a".repeat(2001));
        expect(over).toEqual({ ok: false, error: "Note is too long (2001/2000 characters)" });
        // padding does not count
        expect(checkContent("   " + "a".repeat(2000) + "   ").ok).toBe(true);
    });

    it("enforces the byte limit (multibyte text)", () => {
        // 1500 emoji = 1500 UTF-16 units? each emoji is 2 units = 3000 units, 6000 bytes.
        // Use 3-byte CJK chars to stay under char limit but over byte limit: 2000 * 3 = 6000 < 8000.
        const cjk2000 = "日".repeat(2000);
        expect(utf8Bytes(cjk2000)).toBe(6000);
        expect(checkContent(cjk2000).ok).toBe(true);
        // 4-byte emoji: 1000 emoji = 2000 UTF-16 units = 4000 bytes -> ok
        const emoji1000 = "😀".repeat(1000);
        expect(emoji1000.length).toBe(2000);
        expect(checkContent(emoji1000).ok).toBe(true);
        // 4-byte emoji where chars <= 2000 but bytes > 8000 is impossible (4 bytes/char and 2 units/char => 2000 units = 8000 bytes max)
        // 3-byte chars can't exceed 8000 either with 2000 chars. So build a case with 1999 chars of mixed 4-byte + ASCII:
        // Actually UTF-16 length 2000 with 4-byte chars: max 1000 emoji * 4 = 4000 bytes. Max bytes for <=2000 units is 8000 (using lone? no).
        // 2-byte chars: 2000 * 2 = 4000. So char limit implies byte limit for valid unicode.
        // Still verify utf8Bytes and the message formatter via a direct construction if needed.
        expect(utf8Bytes("é")).toBe(2);
        expect(utf8Bytes("😀")).toBe(4);
    });
});

describe("isUid / randomUid", () => {
    it("accepts alnum strings with internal hyphens", () => {
        expect(isUid("abc")).toBe(true);
        expect(isUid("a")).toBe(true);
        expect(isUid("a-b-c")).toBe(true);
        expect(isUid("A1")).toBe(true);
        expect(isUid("a".repeat(36))).toBe(true);
    });

    it("rejects bad shapes", () => {
        expect(isUid("")).toBe(false);
        expect(isUid("-abc")).toBe(false);
        expect(isUid("abc-")).toBe(false);
        expect(isUid("a b")).toBe(false);
        expect(isUid("a_b")).toBe(false);
        expect(isUid("a/b")).toBe(false);
        expect(isUid("a".repeat(37))).toBe(false);
        expect(isUid(123)).toBe(false);
        expect(isUid(null)).toBe(false);
        expect(isUid("memos/abc")).toBe(false);
    });

    it("generates UID-shaped ids", () => {
        for (let i = 0; i < 20; i++) {
            const id = randomUid();
            expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
            expect(isUid(id)).toBe(true);
        }
    });

    it("uses the injected random source deterministically", () => {
        expect(randomUid(() => 0)).toBe("00000000-0000-4000-8000-000000000000");
        expect(randomUid(() => 0.999999)).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
    });
});

describe("errorMessage", () => {
    it("extracts messages from errors and strings", () => {
        expect(errorMessage(new Error("boom"))).toBe("boom");
        expect(errorMessage("text")).toBe("text");
        expect(errorMessage(123)).toBe("123");
    });
});

describe("checkNotePositions", () => {
    it("accepts and rounds finite positions", async () => {
        const { checkNotePositions } = await import("../../src/shared/protocol.ts");
        expect(checkNotePositions({ a: { x: 1.4, y: -2.6 }, b: { x: 1e9, y: -1e9 } })).toEqual({
            ok: true,
            value: { a: { x: 1, y: -3 }, b: { x: 1e6, y: -1e6 } },
        });
        expect(checkNotePositions({})).toEqual({ ok: true, value: {} });
    });

    it("rejects non-objects, arrays, bad entries and non-finite numbers", async () => {
        const { checkNotePositions } = await import("../../src/shared/protocol.ts");
        for (const bad of [null, undefined, [], "x", 1, { a: null }, { a: [] }, { "": { x: 1, y: 2 } }, { a: { x: "1", y: 2 } }, { a: { x: 1 } }, { a: { x: NaN, y: 1 } }, { a: { x: 1, y: Infinity } }]) {
            expect(checkNotePositions(bad).ok, JSON.stringify(bad) ?? String(bad)).toBe(false);
        }
    });

    it("enforces the max positions limit", async () => {
        const { checkNotePositions } = await import("../../src/shared/protocol.ts");
        const many: Record<string, { x: number; y: number }> = {};
        for (let i = 0; i <= LIMITS.maxPositions; i++) many[`n${i}`] = { x: i, y: 0 };
        const res = checkNotePositions(many);
        expect(res.ok).toBe(false);
        expect(res.error).toMatch(/too many/);
    });
});
