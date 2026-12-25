/**
 * The Vencord plugin folder is copied into Vencord on its own, so it carries
 * its own copies of the protocol constants, tag extraction and note helpers.
 * These tests guarantee the copies never drift from src/shared.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { describe, expect, it } from "vitest";
import {
    APP_NAME,
    CORE_METHODS,
    MAX_NOTE_BYTES,
    MAX_NOTE_CHARS,
    checkContent,
    isUid,
} from "../../src/shared/protocol.ts";
import { extractTags as sharedExtract } from "../../src/shared/tags.ts";
import {
    allTags as sharedAllTags,
    applyLocalEdit as sharedApply,
    filterNotes as sharedFilter,
    formatDateDivider as sharedFormatDateDivider,
    formatTime as sharedFormatTime,
    sortConversation as sharedSort,
} from "../../src/shared/notes.ts";
import {
    MAX_NOTE_BYTES as PLUGIN_MAX_BYTES,
    MAX_NOTE_CHARS as PLUGIN_MAX_CHARS,
    PLUGIN_APP_NAME,
    PLUGIN_CORE_METHODS,
} from "../../src/userplugins/memosNotes/types.ts";
import {
    applyLocalEdit,
    collectTags,
    extractTags,
    filterNotes,
    formatDateDivider,
    formatTime,
    humanMinutes,
    randomNoteId,
    sortNotes,
    validateNoteText,
    wasEdited,
} from "../../src/userplugins/memosNotes/util.ts";

const PLUGIN_SRC = resolve(import.meta.dirname, "../../src/userplugins/memosNotes");

function walk(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) out.push(...walk(full));
        else if (/\.(ts|tsx|css)$/.test(name)) out.push(full);
    }
    return out;
}

function sampleNotes() {
    return [
        { id: "n2", content: "second note #b", tags: ["b"], pinned: false, createdAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" },
        { id: "n1", content: "first #a", tags: ["a"], pinned: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
        { id: "n3", content: "second note #a", tags: ["a"], pinned: false, createdAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z" },
    ];
}

describe("plugin constants parity", () => {
    it("mirrors protocol constants and method list", () => {
        expect(PLUGIN_APP_NAME).toBe(APP_NAME);
        expect(PLUGIN_MAX_CHARS).toBe(MAX_NOTE_CHARS);
        expect(PLUGIN_MAX_BYTES).toBe(MAX_NOTE_BYTES);
        expect([...PLUGIN_CORE_METHODS]).toEqual([...CORE_METHODS]);
    });
});

describe("plugin util parity with shared", () => {
    const texts = [
        "", "  hello  ", "hello #world", "a#b #c", "## heading\n#real", "`#code` #real",
        "https://x.test/#frag #ok", "#don't #it's'", "#a-b+c&d_e", "日本語 #タグ",
        "x".repeat(2000), "x".repeat(2001), "\u0000", "😀".repeat(1000),
    ];

    it("extractTags matches for every sample", () => {
        const extra = [
            "foo #bar-baz", "#dup #dup", "#" + "z".repeat(64), "#" + "z".repeat(63),
            "```\n#no\n```\n#yes", "é#no #éok", "😀#emoji", "#one#two",
            "#project/2024 plan", "#a/b/c.", "#book//fiction", "#book/", "#/book",
            "#C++ #--- #&& #Ᲊ #l·l #foo‿bar", "#tag's #users' #rock''roll #O’Brien #OʼBrien",
            "#A‍B #A‌B #A️B #café", "#test🚀 #test👁️ #family👨‍👩‍👧‍👦", "#*️⃣ #‼️ #🫯 #♥ #♥️ #🏻 #️⃣ #first#️⃣",
            "#R&amp;D #R&D &#35;tag &#x23;tag", "\\#escaped #real", "#one,two #one:two",
            "[#label](https://x.test/#frag) #out", "[a #in ![alt #img](u#i)](v#l) #out",
            "$#math$ #out", "[x]: /u#frag\n#out", "inline `#code` #out",
            "#tag1/subtag/subtag2", "#a/b/c #a/b #a", "> #quote", "- #item", "| #cell |\n|---|",
        ];
        for (const t of [...texts, ...extra]) {
            expect(extractTags(t), JSON.stringify(t)).toEqual(sharedExtract(t));
        }
    });

    it("validateNoteText matches checkContent", () => {
        for (const t of texts) {
            const a = validateNoteText(t);
            const b = checkContent(t);
            expect(a.ok).toBe(b.ok);
            if (a.ok && b.ok) expect(a.value).toBe(b.value);
            if (!a.ok && !b.ok) expect(a.error).toBe(b.error);
        }
    });

    it("sortNotes matches sortConversation", () => {
        expect(sortNotes(sampleNotes()).map(n => n.id)).toEqual(sharedSort(sampleNotes()).map(n => n.id));
    });

    it("filterNotes matches shared filterNotes", () => {
        const notes = sampleNotes();
        const opts = [{}, { query: "SECOND" }, { query: "note", tag: "a" }, { tag: "b" }, { query: "zzz" }];
        for (const o of opts) {
            expect(filterNotes(notes, o).map(n => n.id)).toEqual(sharedFilter(notes, o).map(n => n.id));
        }
    });

    it("collectTags matches allTags", () => {
        expect(collectTags(sampleNotes())).toEqual(sharedAllTags(sampleNotes()));
    });

    it("applyLocalEdit matches shared", () => {
        const base = { ...sampleNotes()[1], syncState: "error" as const, error: "x", attachments: [] };
        const now = "2026-03-01T00:00:00.000Z";
        expect(applyLocalEdit(base, { content: "edited #new" }, now)).toEqual(sharedApply(base, { content: "edited #new" }, now));
        expect(applyLocalEdit(base, { pinned: false }, now)).toEqual(sharedApply(base, { pinned: false }, now));
    });

    it("formatTime matches shared", () => {
        const now = new Date(2026, 5, 15, 14, 30, 0);
        for (const iso of [
            new Date(2026, 5, 15, 9, 5).toISOString(),
            new Date(2026, 5, 14, 9, 5).toISOString(),
            new Date(2025, 0, 2, 3, 4).toISOString(),
            "bad",
        ]) {
            expect(formatTime(iso, now)).toBe(sharedFormatTime(iso, now));
        }
    });

    it("formatDateDivider matches shared", () => {
        for (const iso of [
            new Date(2026, 11, 24, 9, 5).toISOString(),
            new Date(2025, 0, 2, 3, 4).toISOString(),
            "bad",
        ]) {
            expect(formatDateDivider(iso)).toBe(sharedFormatDateDivider(iso));
        }
    });
});

describe("plugin-only helpers", () => {
    it("randomNoteId always produces a valid UID", () => {
        for (let i = 0; i < 25; i++) expect(isUid(randomNoteId())).toBe(true);
        expect(randomNoteId(() => 0)).toBe("00000000-0000-4000-8000-000000000000");
    });

    it("wasEdited uses a 1.5s tolerance", () => {
        const base = "2026-01-01T00:00:00.000Z";
        expect(wasEdited({ createdAt: base, updatedAt: "2026-01-01T00:00:01.000Z" })).toBe(false);
        expect(wasEdited({ createdAt: base, updatedAt: "2026-01-01T00:00:01.501Z" })).toBe(true);
        expect(wasEdited({ createdAt: base, updatedAt: "garbage" })).toBe(false);
        expect(wasEdited({ createdAt: "garbage", updatedAt: base })).toBe(false);
    });

    it("humanMinutes formats short and long intervals", () => {
        expect(humanMinutes(0)).toBe("");
        expect(humanMinutes(NaN)).toBe("");
        expect(humanMinutes(15)).toBe("15 min");
        expect(humanMinutes(60)).toBe("1 h");
        expect(humanMinutes(90)).toBe("1.5 h");
        expect(humanMinutes(360)).toBe("6 h");
        expect(humanMinutes(45.5)).toBe("45.5 min");
    });
});

describe("plugin folder self-containment (Vencord copies only this folder)", () => {
    const files = walk(PLUGIN_SRC);

    it("has the expected files", () => {
        const rels = files.map(f => f.slice(PLUGIN_SRC.length + 1).replace(/\\/g, "/"));
        expect(rels).toEqual(expect.arrayContaining([
            "index.tsx", "native.ts", "portal.tsx", "client.ts", "types.ts", "util.ts",
            "physics.ts", "useBubbleDrag.ts", "icons.tsx", "styles.css",
            "ui/MemosChatView.tsx", "ui/NoteBubble.tsx", "ui/SettingsPanel.tsx",
        ]));
    });

    it("never imports from src/shared, src/core or outside the plugin folder", () => {
        const importRe = /(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g;
        const allowedPkgs = [
            "react", "react-dom", "@webpack/common", "@api/ServerList", "@utils/types",
            "electron", "fs", "path", "node:fs", "node:path", "node:os", "node:crypto",
        ];
        for (const file of files) {
            if (file.endsWith(".css")) continue;
            const src = readFileSync(file, "utf-8");
            // strip comments to avoid matching doc examples
            const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
            let m: RegExpExecArray | null;
            while ((m = importRe.exec(code)) !== null) {
                const spec = m[1];
                let ok: boolean;
                if (spec.startsWith(".")) {
                    const resolved = resolve(dirname(file), spec);
                    ok = resolved.startsWith(PLUGIN_SRC + sep);
                    expect(ok, `${file} imports ${spec} -> ${resolved}`).toBe(true);
                    expect(spec.includes("src/core") || spec.includes("src/shared") || spec.includes("../.."), `${file} -> ${spec}`).toBe(false);
                    continue;
                }
                ok = allowedPkgs.includes(spec) || spec === "./styles.css?managed";
                expect(ok, `${file} imports ${spec}`).toBe(true);
            }
        }
    });

    it("index.tsx declares the plugin with name first (Vencord manifest scanner regex)", () => {
        const src = readFileSync(join(PLUGIN_SRC, "index.tsx"), "utf-8");
        expect(src).toMatch(/export default definePlugin\(\{\s*name:\s*"MemosNotes",/);
    });

    it("native.ts exposes only rpc and pickFolder and only talks to the fixed loopback URL", () => {
        const src = readFileSync(join(PLUGIN_SRC, "native.ts"), "utf-8");
        expect(src).toContain("export async function rpc(");
        expect(src).toContain("export async function pickFolder(");
        expect(src).toMatch(/http:\/\/127\.0\.0\.1:\$\{port\}\/rpc/);
        // no dynamic URL from args
        expect(src).not.toMatch(/fetch\(\s*(method|params|title|defaultPath)\b/);
    });

    it("renderer files never reference Node require or arbitrary IPC invoke", () => {
        for (const file of files) {
            if (file.endsWith("native.ts") || file.endsWith(".css")) continue;
            const src = readFileSync(file, "utf-8");
            expect(src, file).not.toMatch(/\brequire\s*\(/);
            expect(src, file).not.toMatch(/\bipcRenderer\b/);
        }
    });
});
