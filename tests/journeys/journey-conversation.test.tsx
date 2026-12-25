// @vitest-environment jsdom
/**
 * Journey 1: a user has a real conversation through the plugin UI and the real
 * core: send, group, filter by tag, copy, edit, pin, delete, reopen.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MemosChatView, { resetViewDraftForTests } from "../../src/userplugins/memosNotes/ui/MemosChatView.tsx";
import { makeJourney, type Journey } from "./journey-harness.ts";

const journeys: Journey[] = [];

beforeEach(() => resetViewDraftForTests());

afterEach(async () => {
    cleanup();
    while (journeys.length) await journeys.pop()!.cleanup();
});

function row(container: HTMLElement, id: string): HTMLElement {
    const el = container.querySelector(`.mn-bubble-row[data-note-id="${id}"]`) as HTMLElement | null;
    if (!el) throw new Error(`row ${id} not found`);
    return el;
}

function rows(container: HTMLElement): HTMLElement[] {
    return [...container.querySelectorAll<HTMLElement>(".mn-bubble-row")];
}

describe("journey: send, organize and edit a conversation", () => {
    it("runs the full note lifecycle against the real core", async () => {
        const writeText = vi.fn(async () => {});
        Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true, writable: true });

        const j = makeJourney();
        journeys.push(j);
        const onClose = vi.fn();
        const { container, unmount } = render(<MemosChatView client={j.client} onClose={onClose} pollMs={25} />);
        const input = (await screen.findByLabelText("New note")) as HTMLTextAreaElement;
        await screen.findByText("No notes yet");
        expect((screen.getByLabelText("Send note") as HTMLButtonElement).disabled).toBe(true);
        expect(screen.getByRole("dialog", { name: "Memos Notes" })).toBeTruthy();

        // --- send 1 with Enter
        fireEvent.change(input, { target: { value: "Buy milk #shopping" } });
        expect((screen.getByLabelText("Send note") as HTMLButtonElement).disabled).toBe(false);
        fireEvent.keyDown(input, { key: "Enter" });
        await waitFor(() => expect(rows(container)).toHaveLength(1), { timeout: 4000 });
        const id1 = rows(container)[0].getAttribute("data-note-id")!;
        await waitFor(() => expect(row(container, id1).getAttribute("data-sync")).toBe("synced"), { timeout: 5000 });
        await waitFor(() => expect(j.fake.getMemoDirect(id1)?.content).toBe("Buy milk #shopping"));
        expect(j.fake.getMemoDirect(id1)?.tags).toContain("shopping");

        // --- send 2 from the Send button, multiline + different tag
        const input2 = screen.getByLabelText("New note") as HTMLTextAreaElement;
        expect(input2.value).toBe("");
        fireEvent.change(input2, { target: { value: "Second note\nwith two lines #work" } });
        fireEvent.click(screen.getByLabelText("Send note"));
        await waitFor(() => expect(rows(container)).toHaveLength(2), { timeout: 4000 });
        const ordered = rows(container).map(r => r.getAttribute("data-note-id")!);
        expect(ordered).toEqual([id1, ordered[1]]);
        const id2: string = ordered[1];
        expect(row(container, id2).textContent).toContain("Second note");
        await waitFor(() => expect(row(container, id2).getAttribute("data-sync")).toBe("synced"), { timeout: 5000 });
        // Consecutive notes from the same author render as a compact group continuation.
        await waitFor(() => expect(row(container, id2).getAttribute("data-grouped")).toBe("true"), { timeout: 5000 });
        expect(row(container, id1).getAttribute("data-grouped")).toBe("false");
        expect(row(container, id2).querySelector(".mn-msg-compact-time")?.textContent).toMatch(/^\[\d{2}:\d{2}\]$/);
        await waitFor(() => expect(j.fake.getMemoDirect(id2)?.content).toContain("#work"));

        // --- tag filter narrows the conversation and All restores it
        const filterGroup = screen.getByRole("group", { name: "Filter by tag" });
        fireEvent.click(within(filterGroup).getByRole("button", { name: "#shopping" }));
        await waitFor(() => expect(rows(container).map(r => r.getAttribute("data-note-id"))).toEqual([id1]));
        fireEvent.click(within(filterGroup).getByRole("button", { name: "All" }));
        await waitFor(() => expect(rows(container)).toHaveLength(2));

        // --- copy note 1 from its tool button
        fireEvent.click(within(row(container, id1)).getByRole("button", { name: "Copy note text" }));
        await waitFor(() => expect(writeText).toHaveBeenCalledWith("Buy milk #shopping"));
        await screen.findByText("Copied note text");
        fireEvent.click(screen.getByLabelText("Dismiss message"));
        await waitFor(() => expect(screen.queryByText("Copied note text")).toBeNull());

        // --- edit note 1 and add a tag
        fireEvent.click(within(row(container, id1)).getByRole("button", { name: "Edit note" }));
        const editor = (await screen.findByLabelText("Edit note text")) as HTMLTextAreaElement;
        expect(editor.value).toBe("Buy milk #shopping");
        fireEvent.change(editor, { target: { value: "Buy oat milk #shopping #urgent" } });
        fireEvent.click(within(row(container, id1)).getByRole("button", { name: "Save" }));
        await waitFor(() => expect(row(container, id1).textContent).toContain("Buy oat milk"), { timeout: 4000 });
        await waitFor(() => expect(row(container, id1).textContent).toContain("edited"), { timeout: 4000 });
        await waitFor(() => expect(j.fake.getMemoDirect(id1)?.content).toBe("Buy oat milk #shopping #urgent"), { timeout: 5000 });
        await waitFor(() =>
            expect(within(screen.getByRole("group", { name: "Filter by tag" })).getByRole("button", { name: "#urgent" })).toBeTruthy(),
        );

        // --- pin into the Pinned section, then unpin back into the flow
        fireEvent.click(within(row(container, id1)).getByRole("button", { name: "Pin note" }));
        await waitFor(() => expect(container.querySelector('section[aria-label="Pinned notes"]')).toBeTruthy(), { timeout: 4000 });
        const pinnedSection = container.querySelector('section[aria-label="Pinned notes"]') as HTMLElement;
        expect(pinnedSection.textContent).toContain("Buy oat milk");
        await waitFor(() => expect(j.fake.getMemoDirect(id1)?.pinned).toBe(true), { timeout: 5000 });

        fireEvent.click(within(row(container, id1)).getByRole("button", { name: "Unpin note" }));
        await waitFor(() => expect(container.querySelector('section[aria-label="Pinned notes"]')).toBeNull(), { timeout: 4000 });
        await waitFor(() => expect(j.fake.getMemoDirect(id1)?.pinned).toBe(false), { timeout: 5000 });

        // --- delete note 2 with confirmation
        fireEvent.click(within(row(container, id2)).getByRole("button", { name: "Delete note" }));
        const confirm = within(row(container, id2)).getByRole("alertdialog", { name: "Confirm delete note" });
        fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
        await waitFor(() => expect(rows(container).map(r => r.getAttribute("data-note-id"))).toEqual([id1]), { timeout: 4000 });
        await waitFor(() => expect(j.fake.getMemoDirect(id2)).toBeUndefined(), { timeout: 5000 });

        // --- close and reopen: everything is still there from the core
        expect(onClose).not.toHaveBeenCalled();
        unmount();
        const reopened = render(<MemosChatView client={j.client} onClose={onClose} pollMs={25} />);
        await waitFor(() => expect(rows(reopened.container)).toHaveLength(1), { timeout: 4000 });
        expect(rows(reopened.container)[0].getAttribute("data-note-id")).toBe(id1);
        expect(rows(reopened.container)[0].textContent).toContain("Buy oat milk");
        expect(fakeListed(j)).toBe(1);
    });
});

function fakeListed(j: Journey): number {
    return [...j.fake.memos.values()].filter(m => m.creator === "users/owner").length;
}
