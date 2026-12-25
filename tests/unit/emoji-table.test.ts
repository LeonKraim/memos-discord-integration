import { describe, expect, it } from "vitest";
import {
    MEMOS_EMOJI_MAX_UNITS as SHARED_MAX,
    MEMOS_EMOJI_SEQUENCES as SHARED_SEQS,
    MEMOS_EMOJI_STARTERS as SHARED_STARTERS,
} from "../../src/shared/memosEmojiTable.ts";
import {
    MEMOS_EMOJI_MAX_UNITS as PLUGIN_MAX,
    MEMOS_EMOJI_SEQUENCES as PLUGIN_SEQS,
    MEMOS_EMOJI_STARTERS as PLUGIN_STARTERS,
} from "../../src/userplugins/memosNotes/memosEmojiTable.ts";

describe("Memos emoji table copies", () => {
    it("keeps the shared and self-contained plugin tables identical", () => {
        expect(PLUGIN_SEQS.size).toBe(SHARED_SEQS.size);
        expect(SHARED_SEQS.size).toBe(3944);
        expect(PLUGIN_MAX).toBe(SHARED_MAX);
        expect(PLUGIN_MAX).toBe(15);
        expect([...SHARED_SEQS].join(" ")).toBe([...PLUGIN_SEQS].join(" "));
        expect([...SHARED_STARTERS].sort((a, b) => a - b)).toEqual([...PLUGIN_STARTERS].sort((a, b) => a - b));
    });

    it("contains representative fully-qualified sequences and their prefixes", () => {
        for (const seq of ["😀", "©️", "1️⃣", "🇺🇸", "👨‍👩‍👧‍👦", "👨🏻‍❤️‍👨🏼", "🏴󠁧󠁢󠁳󠁣󠁴󠁿"]) {
            expect(SHARED_SEQS.has(seq), JSON.stringify(seq)).toBe(true);
        }
        for (const seq of ["1⃣", "©", "☝️🏻", "👨🏻‍❤️‍👨", "🏴󠁧󠁢󠁳󠁣󠁴"]) {
            expect(SHARED_SEQS.has(seq), JSON.stringify(seq)).toBe(false);
        }
    });
});
