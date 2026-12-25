import { describe, expect, it } from "vitest";
import { formatCompactTime, formatDiscordTimestamp } from "../../src/userplugins/memosNotes/util.ts";

describe("Discord timestamp formats", () => {
    it("formats message header timestamps as DD/MM/YYYY HH:MM (24h local)", () => {
        const d = new Date(2026, 11, 24, 20, 44, 30);
        expect(formatDiscordTimestamp(d.toISOString())).toBe("24/12/2026 20:44");
        const single = new Date(2026, 0, 5, 9, 7, 0);
        expect(formatDiscordTimestamp(single.toISOString())).toBe("05/01/2026 09:07");
    });

    it("formats compact grouped hover timestamps as HH:MM", () => {
        const d = new Date(2026, 11, 24, 20, 44, 30);
        expect(formatCompactTime(d.toISOString())).toBe("20:44");
        const midnight = new Date(2026, 11, 24, 0, 3, 0);
        expect(formatCompactTime(midnight.toISOString())).toBe("00:03");
    });

    it("returns an empty string for invalid timestamps", () => {
        expect(formatDiscordTimestamp("not a date")).toBe("");
        expect(formatCompactTime("not a date")).toBe("");
    });
});
