import { describe, expect, it } from "vitest";
import { tagInputTokens, toggleTagInText, toggleTagInput } from "../../src/userplugins/memosNotes/util.ts";

describe("tag input toggles", () => {
    it("adds a missing tag with one space and removes an existing one", () => {
        expect(toggleTagInput("", "work")).toBe("#work");
        expect(toggleTagInput("#work", "ideas")).toBe("#work #ideas");
        expect(toggleTagInput("#work, ideas", "later")).toBe("#work, ideas #later");
        expect(toggleTagInput("ideas, #work", "work")).toBe("ideas");
        expect(toggleTagInput("#work", "work")).toBe("");
        // Removing preserves other tokens, including invalid ones still being edited.
        expect(toggleTagInput("#work bad!! #ideas", "work")).toBe("bad!! #ideas");
    });

    it("leaves invalid tokens intact when adding a tag", () => {
        expect(toggleTagInput("bad!!", "work")).toBe("bad!! #work");
    });

    it("derives tokens from mixed comma and space input", () => {
        expect(tagInputTokens("#work, ideas  #later,")).toEqual(["work", "ideas", "later"]);
        expect(tagInputTokens("bad!! #ok")).toEqual(["bad!!", "ok"]);
        expect(tagInputTokens("   ")).toEqual([]);
    });

    it("toggles tags in note-style text while protecting code, URLs and other tags", () => {
        expect(toggleTagInText("", "plan")).toBe("#plan");
        expect(toggleTagInText("buy milk", "food")).toBe("buy milk #food");
        expect(toggleTagInText("buy milk #food", "food")).toBe("buy milk");
        expect(toggleTagInText("see `#keep` https://x.test/#url #Drop #keep", "Drop"))
            .toBe("see `#keep` https://x.test/#url #keep");
        // A tag that only appears inside code or a URL is not "already present".
        const added = toggleTagInText("see `#keep` https://x.test/#url", "keep");
        expect(added).toBe("see `#keep` https://x.test/#url #keep");
        // Removing the real tag leaves the code/URL copies untouched.
        expect(toggleTagInText(added, "keep")).toBe("see `#keep` https://x.test/#url");
    });

    it("toggles only the exact tag casing", () => {
        expect(toggleTagInText("text #Work", "work")).toBe("text #Work #work");
        expect(toggleTagInText("text #work", "Work")).toBe("text #work #Work");
    });
});
