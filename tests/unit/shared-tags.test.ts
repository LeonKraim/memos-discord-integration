import { describe, expect, it } from "vitest";
import { extractTags, formatTag } from "../../src/shared/tags.ts";

describe("shared/tags extractTags", () => {
    it("extracts simple hashtags anywhere they start a tag", () => {
        expect(extractTags("hello #world")).toEqual(["world"]);
        expect(extractTags("#first thing")).toEqual(["first"]);
        expect(extractTags("line\n#next")).toEqual(["next"]);
        expect(extractTags("(paren) #inside, then #after.")).toEqual(["inside", "after"]);
    });

    it("matches Memos' no-whitespace boundary rule (a # always introduces a tag)", () => {
        expect(extractTags("a#b")).toEqual(["b"]);
        expect(extractTags("1#b")).toEqual(["b"]);
        expect(extractTags("x-#b")).toEqual(["b"]);
        expect(extractTags("x_#b")).toEqual(["b"]);
        expect(extractTags("x&#b")).toEqual(["b"]);
        expect(extractTags("x+#b")).toEqual(["b"]);
        expect(extractTags("x/#b")).toEqual(["b"]);
    });

    it("ignores ## headings (but recognizes a keycap after #)", () => {
        expect(extractTags("## Heading")).toEqual([]);
        expect(extractTags("## Heading\n#real")).toEqual(["real"]);
        expect(extractTags("#")).toEqual([]);
        expect(extractTags("##")).toEqual([]);
        expect(extractTags("##️⃣")).toEqual(["#️⃣"]);
    });

    it("skips fenced code, inline code and URLs", () => {
        expect(extractTags("`#nope` #yes")).toEqual(["yes"]);
        expect(extractTags("```\n#fence #fence2\n```\n#out")).toEqual(["out"]);
        expect(extractTags("https://example.com/#frag #real")).toEqual(["real"]);
        expect(extractTags("http://x.test/a#b")).toEqual([]);
    });

    it("continues across & + - _ ' and unicode", () => {
        expect(extractTags("#a-b")).toEqual(["a-b"]);
        expect(extractTags("#a+b")).toEqual(["a+b"]);
        expect(extractTags("#r&d")).toEqual(["r&d"]);
        expect(extractTags("#_private")).toEqual(["_private"]);
        expect(extractTags("#-dash")).toEqual(["-dash"]);
        expect(extractTags("#+plus")).toEqual(["+plus"]);
        expect(extractTags("#don't")).toEqual(["don't"]);
        expect(extractTags("#café")).toEqual(["café"]);
        expect(extractTags("#日本語")).toEqual(["日本語"]);
        expect(extractTags("#тег")).toEqual(["тег"]);
    });

    it("parses hierarchical slash tags and expands parent tags like Memos", () => {
        expect(extractTags("#tag1/subtag")).toEqual(["tag1", "tag1/subtag"]);
        expect(extractTags("#tag1/subtag/subtag2")).toEqual(["tag1", "tag1/subtag", "tag1/subtag/subtag2"]);
        expect(extractTags("#project/2024.")).toEqual(["project", "project/2024"]);
        expect(extractTags("#work-log/2024/q1")).toEqual(["work-log", "work-log/2024", "work-log/2024/q1"]);
        expect(extractTags("#book/")).toEqual(["book"]);
        expect(extractTags("#book//fiction")).toEqual(["book"]);
        expect(extractTags("#book/fiction/")).toEqual(["book", "book/fiction"]);
        expect(extractTags("#/book")).toEqual([]);
        expect(extractTags("foo/́bar #x")).toEqual(["x"]);
        expect(extractTags("#foo/́bar")).toEqual(["foo", "foo/bar"]);
    });

    it("excludes tags in markdown links, code, math, HTML and reference definitions", () => {
        expect(extractTags("[#label](https://x.test/#frag) #out")).toEqual(["out"]);
        expect(extractTags("[a #in ![alt #img](u#i)](v#l) #out")).toEqual(["out"]);
        expect(extractTags("<a href=\"#x\">#in</a> #out")).toEqual(["in", "out"]);
        expect(extractTags("$#math$ #out")).toEqual(["out"]);
        expect(extractTags("[x]: /u#frag\n#out")).toEqual(["out"]);
        expect(extractTags("inline `#code` #out")).toEqual(["out"]);
    });

    it("handles XID extensions, combining marks, ignorables and apostrophies like Memos", () => {
        expect(extractTags("#C++")).toEqual(["C++"]);
        expect(extractTags("#---")).toEqual(["---"]);
        expect(extractTags("#&&")).toEqual(["&&"]);
        expect(extractTags("#Ᲊ")).toEqual(["Ᲊ"]);
        expect(extractTags("#l·l")).toEqual(["l·l"]);
        expect(extractTags("#foo‿bar")).toEqual(["foo‿bar"]);
        expect(extractTags("#tag's")).toEqual(["tag's"]);
        expect(extractTags("#сім'я")).toEqual(["сім'я"]);
        expect(extractTags("#O’Brien")).toEqual(["O’Brien"]);
        expect(extractTags("#OʼBrien")).toEqual(["OʼBrien"]);
        expect(extractTags("#café's")).toEqual(["café's"]);
        expect(extractTags("#'tag")).toEqual([]);
        expect(extractTags("#users'")).toEqual(["users"]);
        expect(extractTags("#rock''roll")).toEqual(["rock"]);
        expect(extractTags("#O‘Brien")).toEqual(["O"]);
        expect(extractTags("#foo-'bar")).toEqual(["foo-"]);
        expect(extractTags("#foo'1️⃣")).toEqual(["foo"]);
        expect(extractTags("#A‍'B")).toEqual(["A"]);
        expect(extractTags("#price€")).toEqual(["price"]);
        expect(extractTags("#€budget")).toEqual([]);
        expect(extractTags("#v²")).toEqual(["v"]);
        expect(extractTags("#‍foo")).toEqual(["foo"]);
        expect(extractTags("#A‍B")).toEqual(["AB"]);
        expect(extractTags("#A‌B")).toEqual(["AB"]);
        expect(extractTags("#A️B")).toEqual(["AB"]);
        expect(extractTags("#‍‌")).toEqual([]);
        expect(extractTags("#́foo")).toEqual(["foo"]);
        expect(extractTags("#́")).toEqual([]);
        expect(extractTags("#café")).toEqual(["café"]);
    });

    it("keeps combining marks inside a tag and allows tags after one", () => {
        const tag = extractTags("#éx");
        expect(tag).toEqual(["éx"]);
        expect(extractTags("é#x")).toEqual(["x"]);
    });

    it("parses emoji tags and keycap sequences like Memos", () => {
        expect(extractTags("#test🚀")).toEqual(["test🚀"]);
        expect(extractTags("#test👁️")).toEqual(["test👁️"]);
        expect(extractTags("#family👨‍👩‍👧‍👦")).toEqual(["family👨‍👩‍👧‍👦"]);
        expect(extractTags("#*️⃣")).toEqual(["*️⃣"]);
        expect(extractTags("#‼️")).toEqual(["‼️"]);
        expect(extractTags("#🫯")).toEqual(["🫯"]);
        expect(extractTags("#♥")).toEqual([]);
        expect(extractTags("#♥️")).toEqual(["♥️"]);
        expect(extractTags("#🏻")).toEqual([]);
        expect(extractTags("#️⃣")).toEqual([]);
        expect(extractTags("＃tag")).toEqual([]);
        expect(extractTags("﹟tag")).toEqual([]);
        expect(extractTags("#first#️⃣")).toEqual(["first#️⃣"]);
    });

    it("matches Memos' exact fully-qualified emoji table (no over/under-matching)", () => {
        // Keycaps require VS16; a bare keycap after # falls back to plain XID.
        expect(extractTags("#1⃣")).toEqual(["1"]);
        expect(extractTags("#1️⃣")).toEqual(["1️⃣"]);
        expect(extractTags("#*⃣")).toEqual([]);
        // VS16 and a skin-tone modifier are alternatives, not composable.
        expect(extractTags("#☝️🏻")).toEqual(["☝️"]);
        expect(extractTags("#☝🏻")).toEqual(["☝🏻"]);
        // Only fully-qualified ZWJ sequences match as one emoji; mismatched
        // skin tones are not in the table (matches Go's parser).
        expect(extractTags("#👨🏻‍❤️‍👨🏼")).toEqual(["👨🏻‍❤️‍👨🏼"]);
        expect(extractTags("#👨🏻‍❤️‍👨")).toEqual(["👨🏻❤️👨"]);
        // Subdivision flags and ©️ are in the table; bare © is not.
        expect(extractTags("#🏴")).toEqual(["🏴"]);
        expect(extractTags("#🏴󠁧󠁢󠁳󠁣󠁴󠁿")).toEqual(["🏴󠁧󠁢󠁳󠁣󠁴󠁿"]);
        expect(extractTags("#©️")).toEqual(["©️"]);
        expect(extractTags("#©")).toEqual([]);
    });

    it("stops at HTML character references and ignores numeric references", () => {
        expect(extractTags("#R&amp;D")).toEqual(["R"]);
        expect(extractTags("#R&D")).toEqual(["R&D"]);
        expect(extractTags("&#35;tag")).toEqual([]);
        expect(extractTags("&#x23;tag")).toEqual([]);
        expect(extractTags("&#x23;tag #real")).toEqual(["real"]);
    });

    it("does not cap tag length", () => {
        const long = "a".repeat(101);
        expect(extractTags("#" + long)).toEqual([long]);
        expect(extractTags("#" + "a".repeat(200) + " #short")).toEqual(["a".repeat(200), "short"]);
    });

    it("allows an emoji before a tag (not a word char)", () => {
        expect(extractTags("😀#hi")).toEqual(["hi"]);
    });

    it("dedupes while keeping first-seen order", () => {
        expect(extractTags("#b #a #b #c #a")).toEqual(["b", "a", "c"]);
    });

    it("does not chain a tag into the next ascii word after stop chars", () => {
        expect(extractTags("#one,two")).toEqual(["one"]);
        expect(extractTags("#one:two")).toEqual(["one"]);
        expect(extractTags("#one#two")).toEqual(["one", "two"]);
    });

    it("skips escaped hashes", () => {
        expect(extractTags("\\#notatag #real")).toEqual(["real"]);
        expect(extractTags("\\\\#real")).toEqual(["real"]);
    });

    it("returns [] for empty or hashless text", () => {
        expect(extractTags("")).toEqual([]);
        expect(extractTags("plain message")).toEqual([]);
    });

    it("formatTag prefixes with a hash", () => {
        expect(formatTag("todo")).toBe("#todo");
        expect(formatTag("")).toBe("#");
    });
});
