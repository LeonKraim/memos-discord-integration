// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MemosChatView, { resetViewDraftForTests } from "../../src/userplugins/memosNotes/ui/MemosChatView.tsx";
import type { Note } from "../../src/userplugins/memosNotes/types.ts";
import { makeFakeCore, type FakeCoreOptions } from "../helpers/fake-client.ts";

async function loaded(opts: FakeCoreOptions = {}) {
    const core = makeFakeCore(opts);
    const onClose = vi.fn();
    const utils = render(<MemosChatView client={core.client} onClose={onClose} pollMs={0} />);
    await screen.findByLabelText("New note");
    return { core, onClose, ...utils };
}

function rowIds(container: HTMLElement): Array<string | null> {
    return [...container.querySelectorAll(".mn-bubble-row")].map(r => r.getAttribute("data-note-id"));
}

beforeEach(() => {
    resetViewDraftForTests();
});

afterEach(() => {
    cleanup();
});

describe("Discord-DM chrome: members panel", () => {
    it("shows the Members sidebar with the current user and Memos Notes", async () => {
        await loaded();
        const aside = screen.getByRole("complementary", { name: "Members" });
        expect(aside.querySelector(".mn-members-title")!.textContent).toContain("Members");
        expect(aside.querySelector(".mn-members-count")!.textContent).toBe("—2");
        const names = [...aside.querySelectorAll(".mn-member-name")].map(n => n.textContent);
        expect(names).toEqual(["You", "Memos Notes"]);
        expect(aside.querySelectorAll(".mn-member-avatar")).toHaveLength(2);
    });

    it("hides and shows the member list from the header", async () => {
        const { container } = await loaded();
        const hide = screen.getByRole("button", { name: "Hide Member List" });
        expect(hide.getAttribute("aria-pressed")).toBe("true");
        fireEvent.click(hide);
        expect(screen.queryByRole("complementary", { name: "Members" })).toBeNull();
        expect(container.querySelector(".mn-members")).toBeNull();
        const show = screen.getByRole("button", { name: "Show Member List" });
        expect(show.getAttribute("aria-pressed")).toBe("false");
        fireEvent.click(show);
        expect(screen.getByRole("complementary", { name: "Members" })).toBeTruthy();
    });
});

describe("Discord-DM chrome: header and composer icons", () => {
    it("has native header controls in Discord's order and explains unavailable features", async () => {
        const { container } = await loaded();
        expect(screen.getByRole("button", { name: "Edit Memos Notes" })).toBeTruthy();
        // Same toolbar order as Discord's own DM header (voice, video, pinned,
        // invite, members) with search last at the far right.
        const labels = [...container.querySelectorAll(".mn-header-actions > button")].map(b => b.getAttribute("aria-label"));
        expect(labels).toEqual([
            "Start Voice Call",
            "Start Video Call",
            "Pinned Messages",
            "Invite to Group DM",
            "Hide Member List",
        ]);
        const actions = container.querySelector(".mn-header-actions")!;
        expect(actions.lastElementChild!.classList.contains("mn-search")).toBe(true);

        fireEvent.click(screen.getByRole("button", { name: "Start Voice Call" }));
        expect(screen.getByText("Voice calls aren't part of Memos Notes.")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Start Video Call" }));
        expect(screen.getByText("Video calls aren't part of Memos Notes.")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Invite to Group DM" }));
        expect(screen.getByText("Group invites aren't part of Memos Notes.")).toBeTruthy();
    });

    it("uses Discord's own solid-fill top bar icons and title opens channel settings", async () => {
        const { container } = await loaded();
        const voice = screen.getByRole("button", { name: "Start Voice Call" });
        expect(voice.querySelector("svg")!.getAttribute("viewBox")).toBe("0 0 24 24");
        expect(voice.querySelector("path")!.getAttribute("fill")).toBe("currentColor");
        // Clicking the channel title opens settings, like Discord's "Edit Group".
        fireEvent.click(screen.getByRole("button", { name: "Edit Memos Notes" }));
        expect(screen.getByRole("region", { name: "Memos Notes settings" })).toBeTruthy();
    });

    it("has the native composer buttons and wires pickers, drawing, audio, and files", async () => {
        const { container } = await loaded();
        for (const name of [
            "Attach files",
            "Send a gift",
            "Open GIF picker",
            "Open sticker picker",
            "Add Emoji",
            "Open drawing editor",
            "Record audio",
            "Send note",
        ]) {
            expect(screen.getByLabelText(name), name).toBeTruthy();
        }
        const fileInput = screen.getByLabelText("Choose files to attach") as HTMLInputElement;
        expect(fileInput.type).toBe("file");
        expect(fileInput.multiple).toBe(true);
        expect(container.querySelector(".mn-hidden-input")).toBe(fileInput);

        // Gift is the one composer action still explained away.
        fireEvent.click(screen.getByLabelText("Send a gift"));
        expect(screen.getByText("Gifts aren't part of Memos Notes.")).toBeTruthy();
        fireEvent.click(screen.getByLabelText("Dismiss message"));

        // Pickers open real panels and toggle closed with their own buttons.
        fireEvent.click(screen.getByLabelText("Open GIF picker"));
        expect(screen.getByRole("dialog", { name: "GIF picker" })).toBeTruthy();
        fireEvent.click(screen.getByLabelText("Open GIF picker"));
        expect(screen.queryByRole("dialog", { name: "GIF picker" })).toBeNull();

        fireEvent.click(screen.getByLabelText("Open sticker picker"));
        expect(screen.getByRole("dialog", { name: "Sticker picker" })).toBeTruthy();
        fireEvent.mouseDown(document.body);
        expect(screen.queryByRole("dialog", { name: "Sticker picker" })).toBeNull();

        fireEvent.click(screen.getByLabelText("Add Emoji"));
        expect(screen.getByRole("dialog", { name: "Emoji picker" })).toBeTruthy();
        fireEvent.click(screen.getByLabelText("Add Emoji"));
        expect(screen.queryByRole("dialog", { name: "Emoji picker" })).toBeNull();
    });

    it("keeps the status subtitle available to assistive tech only", async () => {
        await loaded();
        const subtitle = screen.getByTestId("mn-subtitle");
        expect(subtitle.className).toContain("mn-sr-only");
        expect(subtitle.textContent).toBe("Synced · Memos 26.11.3");
    });
});

describe("Discord-DM chrome: pinned messages popover", () => {
    const notes = [
        { id: "p1", content: "pinned one", pinned: true, createdAt: "2026-12-24T10:00:00.000Z" },
        { id: "c1", content: "plain one", createdAt: "2026-12-24T10:01:00.000Z" },
        { id: "c2", content: "plain two", createdAt: "2026-12-24T10:02:00.000Z" },
    ] as Array<Partial<Note> & { content: string; id: string }>;

    it("opens a Discord-style Pinned Messages popover without touching the conversation", async () => {
        const { container } = await loaded({ notes });
        const btn = screen.getByRole("button", { name: "Pinned Messages" });
        expect(btn.getAttribute("aria-expanded")).toBe("false");
        expect(btn.getAttribute("aria-haspopup")).toBe("dialog");
        expect(rowIds(container)).toEqual(["p1", "c1", "c2"]);
        expect(screen.queryByRole("dialog", { name: "Pinned Messages" })).toBeNull();

        fireEvent.click(btn);
        expect(btn.getAttribute("aria-expanded")).toBe("true");
        const pop = screen.getByRole("dialog", { name: "Pinned Messages" });
        expect(pop.textContent).toContain("Pinned Messages");
        expect(within(pop).getByRole("list", { name: "Pinned notes" })).toBeTruthy();
        expect(within(pop).getByText("pinned one")).toBeTruthy();
        expect(within(pop).queryByText("plain one")).toBeNull();
        expect(pop.textContent).toContain("Protip:");
        expect(pop.textContent).toContain("You can pin a note from its context menu.");
        // The conversation behind the popover stays exactly as it was.
        expect(rowIds(container)).toEqual(["p1", "c1", "c2"]);
        expect(container.querySelector('section[aria-label="Notes"]')).toBeTruthy();

        fireEvent.click(btn);
        expect(screen.queryByRole("dialog", { name: "Pinned Messages" })).toBeNull();
        expect(btn.getAttribute("aria-expanded")).toBe("false");
        expect(rowIds(container)).toEqual(["p1", "c1", "c2"]);
    });

    it("shows Discord's empty placeholder when nothing is pinned", async () => {
        const { container } = await loaded({ notes: [{ id: "c1", content: "plain", createdAt: "2026-12-24T10:00:00.000Z" }] });
        fireEvent.click(screen.getByRole("button", { name: "Pinned Messages" }));
        const pop = screen.getByRole("dialog", { name: "Pinned Messages" });
        expect(pop.textContent).toContain("This conversation doesn't have any pinned notes... yet.");
        expect(rowIds(container)).toEqual(["c1"]);
        expect(container.querySelector(".mn-empty")).toBeNull();
    });

    it("lists every pinned note even while a search or tag filter hides the conversation", async () => {
        await loaded({ notes });
        fireEvent.change(screen.getByLabelText("Search notes"), { target: { value: "no such note" } });
        fireEvent.click(screen.getByRole("button", { name: "Pinned Messages" }));
        const pop = screen.getByRole("dialog", { name: "Pinned Messages" });
        expect(within(pop).getByText("pinned one")).toBeTruthy();
    });

    it("jumps to a pinned note, highlights it, and clears filters hiding it", async () => {
        const { container } = await loaded({ notes });
        fireEvent.change(screen.getByLabelText("Search notes"), { target: { value: "no such note" } });
        fireEvent.click(screen.getByRole("button", { name: "Pinned Messages" }));
        const pop = screen.getByRole("dialog", { name: "Pinned Messages" });
        fireEvent.click(within(pop).getByRole("button", { name: "Jump to pinned note: pinned one" }));
        expect(screen.queryByRole("dialog", { name: "Pinned Messages" })).toBeNull();
        expect((screen.getByLabelText("Search notes") as HTMLInputElement).value).toBe("");
        const row = container.querySelector('.mn-bubble-row[data-note-id="p1"]') as HTMLElement;
        expect(row).toBeTruthy();
        expect(row.className).toContain("mn-bubble-row-highlight");
        expect(row.getAttribute("data-highlighted")).toBe("true");
        await waitFor(
            () => expect(container.querySelector('.mn-bubble-row[data-note-id="p1"]')?.getAttribute("data-highlighted")).toBe("false"),
            { timeout: 3000 },
        );
    });

    it("unpinning from the popover does not jump or highlight the note", async () => {
        await loaded({ notes });
        fireEvent.click(screen.getByRole("button", { name: "Pinned Messages" }));
        const pop = screen.getByRole("dialog", { name: "Pinned Messages" });
        await act(async () => { fireEvent.click(within(pop).getByLabelText("Unpin note")); });
        expect(screen.getByRole("dialog", { name: "Pinned Messages" })).toBeTruthy();
        expect(screen.queryByRole("dialog", { name: "Pinned Messages" })?.querySelector(".mn-bubble-row-highlight")).toBeNull();
        expect(document.querySelector(".mn-bubble-row-highlight")).toBeNull();
    });

    it("closes on Escape, outside click, and unpins from the popover", async () => {
        const { core, container } = await loaded({ notes });
        fireEvent.click(screen.getByRole("button", { name: "Pinned Messages" }));
        const pop = screen.getByRole("dialog", { name: "Pinned Messages" });
        fireEvent.keyDown(pop, { key: "Escape" });
        expect(screen.queryByRole("dialog", { name: "Pinned Messages" })).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Pinned Messages" }));
        fireEvent.mouseDown(container.querySelector(".mn-scroll")!);
        expect(screen.queryByRole("dialog", { name: "Pinned Messages" })).toBeNull();

        fireEvent.click(screen.getByRole("button", { name: "Pinned Messages" }));
        const pop2 = screen.getByRole("dialog", { name: "Pinned Messages" });
        await act(async () => { fireEvent.click(within(pop2).getByLabelText("Unpin note")); });
        expect(core.callsOf("updateNote")).toContainEqual({ id: "p1", pinned: false });
        expect(within(pop2).queryByText("pinned one")).toBeNull();
        expect(within(pop2).getByText("This conversation doesn't have any pinned notes... yet.")).toBeTruthy();
        // The conversation itself keeps the row (now unpinned).
        expect(rowIds(container)).toEqual(["p1", "c1", "c2"]);
    });
});

describe("Discord-DM chrome: date dividers", () => {
    it("groups the conversation timeline by calendar day", async () => {
        const { container } = await loaded({
            notes: [
                { id: "a", content: "day one", createdAt: new Date(2026, 11, 23, 10, 0).toISOString() },
                { id: "b", content: "day two morning", createdAt: new Date(2026, 11, 24, 9, 0).toISOString() },
                { id: "c", content: "day two later", createdAt: new Date(2026, 11, 24, 11, 0).toISOString() },
                { id: "d", content: "day three", createdAt: new Date(2026, 11, 25, 8, 0).toISOString() },
            ] as Array<Partial<Note> & { content: string; id: string }>,
        });
        const labels = [...container.querySelectorAll(".mn-date-divider-label")].map(e => e.textContent);
        expect(labels).toEqual(["23 December 2026", "24 December 2026", "25 December 2026"]);
        const section = container.querySelector('section[aria-label="Notes"]')!;
        expect(section.querySelectorAll(".mn-date-divider")).toHaveLength(3);
        // The same-day notes share one divider.
        const dividers = [...section.children].filter(el => el.classList.contains("mn-date-divider"));
        expect(dividers).toHaveLength(3);
        expect(within(section as HTMLElement).getByText("day two morning")).toBeTruthy();
    });

    it("shows a single divider for a single-day conversation", async () => {
        const { container } = await loaded({
            notes: [
                { id: "a", content: "one", createdAt: new Date(2026, 11, 24, 9, 0).toISOString() },
                { id: "b", content: "two", createdAt: new Date(2026, 11, 24, 11, 0).toISOString() },
            ] as Array<Partial<Note> & { content: string; id: string }>,
        });
        expect([...container.querySelectorAll(".mn-date-divider-label")].map(e => e.textContent)).toEqual(["24 December 2026"]);
    });
});
