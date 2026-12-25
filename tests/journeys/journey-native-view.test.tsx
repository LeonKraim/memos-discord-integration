// @vitest-environment jsdom
/**
 * Journey 3: Discord-native shell interactions against the real core:
 * unavailable-feature notices, native toast, member list toggle, pinned view,
 * and the native context menu actions.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MemosChatView, { resetViewDraftForTests } from "../../src/userplugins/memosNotes/ui/MemosChatView.tsx";
import { getLastContextMenu, resetContextMenuForTests, setShowToastForTests } from "@webpack/common";
import { makeJourney, seedCoreNotes, type Journey } from "./journey-harness.ts";

const journeys: Journey[] = [];

beforeEach(() => {
    resetViewDraftForTests();
    resetContextMenuForTests();
});

afterEach(async () => {
    setShowToastForTests(undefined);
    resetContextMenuForTests();
    cleanup();
    while (journeys.length) await journeys.pop()!.cleanup();
});

function row(container: HTMLElement, id: string): HTMLElement {
    return container.querySelector(`.mn-bubble-row[data-note-id="${id}"]`) as HTMLElement;
}

describe("journey: native Discord shell", () => {
    it("gives feedback for unsupported native actions, toggles members and pinned view", async () => {
        const j = makeJourney();
        journeys.push(j);
        const [a] = await seedCoreNotes(j, ["a pinned candidate #view", "another note"]);
        const { container } = render(<MemosChatView client={j.client} onClose={vi.fn()} pollMs={25} />);
        await waitFor(() => expect(row(container, a)).toBeTruthy(), { timeout: 4000 });

        // Composer pickers open real in-app dialogs now; Gift still explains itself.
        expect(screen.queryByRole("button", { name: "Add tag" })).toBeNull();
        fireEvent.click(screen.getByLabelText("Send a gift"));
        await screen.findByText("Gifts aren't part of Memos Notes.");
        fireEvent.click(screen.getByLabelText("Dismiss message"));

        fireEvent.click(screen.getByLabelText("Open GIF picker"));
        await screen.findByRole("dialog", { name: "GIF picker" });
        fireEvent.keyDown(screen.getByLabelText("Search GIFs"), { key: "Escape" });
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "GIF picker" })).toBeNull());
        fireEvent.click(screen.getByLabelText("Open sticker picker"));
        await screen.findByRole("dialog", { name: "Sticker picker" });
        fireEvent.keyDown(screen.getByRole("dialog", { name: "Sticker picker" }), { key: "Escape" });
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Sticker picker" })).toBeNull());
        fireEvent.click(screen.getByLabelText("Add Emoji"));
        await screen.findByRole("dialog", { name: "Emoji picker" });
        fireEvent.keyDown(screen.getByLabelText("Search emoji"), { key: "Escape" });
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Emoji picker" })).toBeNull());

        fireEvent.click(screen.getByLabelText("Start Voice Call"));
        await screen.findByText("Voice calls aren't part of Memos Notes.");
        fireEvent.click(screen.getByLabelText("Start Video Call"));
        await screen.findByText("Video calls aren't part of Memos Notes.");
        fireEvent.click(screen.getByLabelText("Invite to Group DM"));
        await screen.findByText("Group invites aren't part of Memos Notes.");
        fireEvent.click(screen.getByLabelText("Dismiss message"));

        // Members sidebar hides and shows again.
        expect(screen.getByLabelText("Members")).toBeTruthy();
        expect(container.querySelector(".mn-members")).not.toBeNull();
        fireEvent.click(screen.getByLabelText("Hide Member List"));
        await waitFor(() => expect(container.querySelector(".mn-members")).toBeNull());
        fireEvent.click(screen.getByLabelText("Show Member List"));
        await waitFor(() => expect(container.querySelector(".mn-members")).not.toBeNull());

        // Pinned popover on a conversation with nothing pinned -> Discord's
        // empty placeholder, while the conversation itself stays put.
        fireEvent.click(screen.getByLabelText("Pinned Messages"));
        await screen.findByText("This conversation doesn't have any pinned notes... yet.");
        expect(row(container, a)).toBeTruthy();
        fireEvent.mouseDown(container.querySelector(".mn-scroll")!);
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Pinned Messages" })).toBeNull());

        // Pin via UI, then the popover lists it without rearranging the rows.
        fireEvent.click(within(row(container, a)).getByRole("button", { name: "Pin note" }));
        await waitFor(() => expect(within(row(container, a)).getByRole("button", { name: "Unpin note" })).toBeTruthy(), { timeout: 4000 });
        fireEvent.click(screen.getByLabelText("Pinned Messages"));
        const pop = await screen.findByRole("dialog", { name: "Pinned Messages" });
        await waitFor(() => expect(pop.textContent).toContain("a pinned candidate"));
        expect(pop.textContent).not.toContain("another note");
        const shown = [...container.querySelectorAll<HTMLElement>(".mn-bubble-row")].map(r => r.getAttribute("data-note-id"));
        expect(shown).toHaveLength(2);
        expect(shown).toContain(a);
        fireEvent.click(screen.getByRole("button", { name: "Pinned Messages" }));
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Pinned Messages" })).toBeNull());
    });

    it("uses native toast for copy and the native context menu for note actions", async () => {
        const toast = vi.fn();
        setShowToastForTests(toast);
        const writeText = vi.fn(async () => {});
        Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true, writable: true });
        const j = makeJourney();
        journeys.push(j);
        const [a] = await seedCoreNotes(j, ["context menu note #ctx", "second note"]);
        const { container } = render(<MemosChatView client={j.client} onClose={vi.fn()} pollMs={25} />);
        await waitFor(() => expect(row(container, a)).toBeTruthy(), { timeout: 4000 });

        // Right-click opens Discord's native context menu through ContextMenuApi.
        fireEvent.contextMenu(row(container, a));
        const menu = getLastContextMenu();
        expect(menu).toBeTruthy();
        expect(menu!.closed).toBe(false);
        const renderedMenu = render(menu!.render);
        expect(within(renderedMenu.container).getByRole("menu").getAttribute("data-nav-id")).toBe("memos-notes-note-context");
        const items = within(renderedMenu.container).getAllByRole("menuitem").map(i => i.textContent);
        expect(items).toEqual(["Edit Note", "Tag Note", "Pin Note", "Copy Note Text", "Delete Note"]);

        // Copy Note Text from the native menu copies and raises a native toast.
        fireEvent.click(within(renderedMenu.container).getByRole("menuitem", { name: "Copy Note Text" }));
        await waitFor(() => expect(writeText).toHaveBeenCalledWith("context menu note #ctx"));
        expect(toast).toHaveBeenCalledWith({ text: "Copied note text", variant: "success" });
        expect(container.querySelector(".mn-banner")).toBeNull();
        renderedMenu.unmount();
        resetContextMenuForTests();

        // Pin Note from the native menu updates the core.
        fireEvent.contextMenu(row(container, a));
        const renderedMenu2 = render(getLastContextMenu()!.render);
        fireEvent.click(within(renderedMenu2.container).getByRole("menuitem", { name: "Pin Note" }));
        await waitFor(() => expect(j.fake.getMemoDirect(a)?.pinned).toBe(true), { timeout: 5000 });
        renderedMenu2.unmount();
        resetContextMenuForTests();

        // Tag Note from the native menu opens the inline tag editor and saves to Memos.
        fireEvent.contextMenu(row(container, a));
        const renderedMenuTag = render(getLastContextMenu()!.render);
        fireEvent.click(within(renderedMenuTag.container).getByRole("menuitem", { name: "Tag Note" }));
        renderedMenuTag.unmount();
        resetContextMenuForTests();
        const tagInput = (await within(row(container, a)).findByLabelText("Note tags")) as HTMLInputElement;
        expect(tagInput.value).toBe("#ctx");
        // Existing tags from other notes are offered as one-click toggles.
        const activeGroup = within(row(container, a)).getByRole("group", { name: "Existing tags" });
        expect([...activeGroup.querySelectorAll("button")].map(b => b.textContent)).toEqual(["#ctx"]);
        fireEvent.click(within(activeGroup).getByRole("button", { name: "Remove tag #ctx" }));
        expect(tagInput.value).toBe("");
        fireEvent.click(within(activeGroup).getByRole("button", { name: "Add tag #ctx" }));
        expect(tagInput.value).toBe("#ctx");
        fireEvent.change(tagInput, { target: { value: "#ctx #menu" } });
        await act(async () => { fireEvent.keyDown(tagInput, { key: "Enter" }); });
        await waitFor(() => expect(j.fake.getMemoDirect(a)?.content).toContain("#menu"), { timeout: 5000 });
        await waitFor(() => expect(row(container, a)?.textContent).toContain("#menu"), { timeout: 5000 });
        await waitFor(() => expect(within(row(container, a)).queryByLabelText("Note tags")).toBeNull(), { timeout: 4000 });

        // The toolbar still lists every tag as a filter chip, with no top-right Add tag button.
        const filterGroup = screen.getByRole("group", { name: "Filter by tag" });
        expect(within(filterGroup).getAllByRole("button").map(b => b.textContent)).toEqual(["All", "#ctx", "#menu"]);
        expect(screen.queryByRole("button", { name: "Add tag" })).toBeNull();

        // Delete Note from the native menu asks for confirmation, then deletes.
        const second = [...j.fake.memos.values()].find(m => m.content === "second note")!;
        fireEvent.contextMenu(row(container, second.uid));
        const renderedMenu3 = render(getLastContextMenu()!.render);
        fireEvent.click(within(renderedMenu3.container).getByRole("menuitem", { name: "Delete Note" }));
        const confirm = await within(row(container, second.uid)).findByRole("alertdialog", { name: "Confirm delete note" });
        fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
        await waitFor(() => expect(row(container, second.uid)).toBeNull(), { timeout: 4000 });
        await waitFor(() => expect(j.fake.getMemoDirect(second.uid)).toBeUndefined(), { timeout: 5000 });
        renderedMenu3.unmount();
    });
});
