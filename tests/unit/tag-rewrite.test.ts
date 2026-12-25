import { describe, expect, it } from "vitest";
import {
    extractTags,
    parseTagsInput,
    rewriteTags,
    toggleTagInText,
    toggleTagInput,
} from "../../src/userplugins/memosNotes/util.ts";

describe("plugin tag input parsing (Memos 26.11.3 grammar)", () => {
    it("accepts hierarchical, nested, emoji and long tags", () => {
        expect(parseTagsInput("project/2024")).toEqual({ ok: true, tags: ["project/2024"] });
        expect(parseTagsInput("#project/2024, work-log/2024/q1")).toEqual({
            ok: true,
            tags: ["project/2024", "work-log/2024/q1"],
        });
        expect(parseTagsInput("#test🚀 #family👨‍👩‍👧‍👦 #*️⃣ #🫯")).toEqual({
            ok: true,
            tags: ["test🚀", "family👨‍👩‍👧‍👦", "*️⃣", "🫯"],
        });
        const long = "a".repeat(101);
        expect(parseTagsInput(long)).toEqual({ ok: true, tags: [long] });
        expect(parseTagsInput("C++ O’Brien foo‿bar café")).toEqual({
            ok: true,
            tags: ["C++", "O’Brien", "foo‿bar", "café"],
        });
        expect(parseTagsInput("#foo‿bar")).toEqual({ ok: true, tags: ["foo‿bar"] });
    });

    it("rejects incomplete or partial tags instead of storing them", () => {
        for (const bad of ["/project", "project/", "a//b", "#️⃣", "R&amp;D", "tag#x", "a b"]) {
            const result = parseTagsInput(bad);
            // "a b" is two valid tokens, so only assert the genuinely invalid forms.
            if (bad === "a b") continue;
            expect(result.ok, bad).toBe(false);
        }
    });
});

describe("plugin rewriteTags keeps the real grammar intact", () => {
    it("removes hierarchical tags without corrupting their slashes or neighbours", () => {
        expect(rewriteTags("plan #project/2024 launch #other", ["other"]))
            .toBe("plan launch #other");
        expect(rewriteTags("#a/b/c.", ["a/b/c"])).toBe("#a/b/c.");
        expect(rewriteTags("x #book/ y", [])).toBe("x / y");
        expect(rewriteTags("x #book//fiction y", [])).toBe("x //fiction y");
    });

    it("adds and keeps tags with slashes, emoji, apostrophes and long names", () => {
        expect(rewriteTags("hello", ["project/2024"])).toBe("hello #project/2024");
        expect(rewriteTags("project #project/2024", ["project/2024"]))
            .toBe("project #project/2024");
        expect(rewriteTags("ship #test🚀", ["test🚀", "next🫯"]))
            .toBe("ship #test🚀 #next🫯");
        expect(rewriteTags("ship #test🚀", [])).toBe("ship");
        const long = "a".repeat(101);
        expect(rewriteTags("#" + long + " note", [])).toBe("note");
        expect(rewriteTags("note", [long])).toBe("note #" + long);
        expect(rewriteTags("from #O’Brien", ["O’Brien"])).toBe("from #O’Brien");
        expect(rewriteTags("from #O’Brien", [])).toBe("from");
    });

    it("stops at character references without leaving half-emitted tags", () => {
        expect(extractTags("#R&amp;D")).toEqual(["R"]);
        expect(rewriteTags("R #R&amp;D", [])).toBe("R &amp;D");
        expect(rewriteTags("R &amp;D", ["R"])).toBe("R &amp;D #R");
        expect(rewriteTags("&#35;tag #real", [])).toBe("&#35;tag");
    });

    it("never touches code spans or URLs while rewriting", () => {
        const content = "see `#not #project/2024` and https://x.test/#frag #drop #keep/me";
        expect(rewriteTags(content, ["keep/me"])).toBe(
            "see `#not #project/2024` and https://x.test/#frag #keep/me",
        );
        expect(rewriteTags(content, ["test🚀"])).toBe(
            "see `#not #project/2024` and https://x.test/#frag #test🚀",
        );
    });

    it("toggles hierarchical and emoji tags in text and tag inputs", () => {
        expect(toggleTagInText("note", "project/2024")).toBe("note #project/2024");
        // Removing a child keeps the implied parent tag; removing a parent
        // removes descendant tokens so Memos no longer extracts the parent.
        expect(toggleTagInText("note #project/2024", "project/2024")).toBe("note #project");
        expect(toggleTagInText("note #project/2024", "project")).toBe("note");
        expect(toggleTagInText("#project/2024", "project/2024")).toBe("#project");
        expect(toggleTagInText("note", "test🚀")).toBe("note #test🚀");
        expect(toggleTagInput("#a/b", "a/b")).toBe("");
        expect(toggleTagInput("#a/b", "c/d")).toBe("#a/b #c/d");
    });

    it("round-trips server hierarchy tags without mutating content", () => {
        for (const [content, tags] of [
            ["plan #project/2024 launch", ["project", "project/2024"]],
            ["#a/b/c #project/2024", ["a", "a/b", "a/b/c", "project", "project/2024"]],
            ["plain note", []],
        ] as const) {
            const result = rewriteTags(content, tags);
            expect(result).toBe(content);
            expect(extractTags(result)).toEqual(tags);
        }
    });

    it("keeps, replaces and removes hierarchical tags sanely", () => {
        expect(rewriteTags("plan #project/2024 launch", ["project"]))
            .toBe("plan #project launch");
        expect(rewriteTags("plan #project launch", ["project/2024"]))
            .toBe("plan #project launch #project/2024");
        expect(rewriteTags("plan #project #project/2024 launch", ["project"]))
            .toBe("plan #project launch");
        expect(rewriteTags("plan #a/b #a/c", ["a"])).toBe("plan #a");
    });

    it("protects markdown link labels, destinations and reference definitions", () => {
        const content = "[docs #guide](https://x.test/#frag) and #real\n\n[ref]: /u#frag";
        expect(extractTags(content)).toEqual(["real"]);
        expect(rewriteTags(content, ["real"])).toBe(content);
        expect(rewriteTags(content, ["real", "extra"]))
            .toBe("[docs #guide](https://x.test/#frag) and #real\n\n[ref]: /u#frag\n\n#extra");
        expect(rewriteTags(content, []))
            .toBe("[docs #guide](https://x.test/#frag) and\n\n[ref]: /u#frag");
        const linked = "[#label](https://x.test/#frag)";
        expect(extractTags(linked)).toEqual([]);
        expect(rewriteTags(linked, [])).toBe(linked);
        expect(rewriteTags(linked, ["real"])).toBe("[#label](https://x.test/#frag) #real");
    });
});
