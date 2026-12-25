// @vitest-environment jsdom
/**
 * Journey: Memos hierarchical tags through the Discord-native Tag Note editor
 * against the real core and FakeMemos (which mirrors Memos' tag grammar).
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MemosChatView, { resetViewDraftForTests } from "../../src/userplugins/memosNotes/ui/MemosChatView.tsx";
import { getLastContextMenu, resetContextMenuForTests } from "@webpack/common";
import { makeJourney, seedCoreNotes, type Journey } from "./journey-harness.ts";

const journeys: Journey[] = [];

beforeEach(() => {
    resetViewDraftForTests();
    resetContextMenuForTests();
});

afterEach(async () => {
    resetContextMenuForTests();
    cleanup();
    while (journeys.length) await journeys.pop()!.cleanup();
});

function row(container: HTMLElement, id: string): HTMLElement {
    return container.querySelector(`.mn-bubble-row[data-note-id="${id}"]`) as HTMLElement;
}

function openTagEditor(rowEl: HTMLElement): void {
    fireEvent.contextMenu(rowEl);
    const menu = render(getLastContextMenu()!.render);
    fireEvent.click(within(menu.container).getByRole("menuitem", { name: "Tag Note" }));
    menu.unmount();
    resetContextMenuForTests();
}

describe("journey: hierarchical tags in Tag Note", () => {
    it("round-trips server hierarchy tags without mutating content and keeps markdown links intact", async () => {
        const j = makeJourney();
        journeys.push(j);
        const markdown = "[docs #guide](https://x.test/#frag) #real";
        const [a, b] = await seedCoreNotes(j, ["plan #project/2024 launch", markdown]);

        // FakeMemos mirrors Memos' server-side extraction: parents included.
        expect(j.fake.getMemoDirect(a)?.tags).toEqual(["project", "project/2024"]);
        expect(j.fake.getMemoDirect(b)?.tags).toEqual(["real"]);

        const { container } = render(<MemosChatView client={j.client} onClose={vi.fn()} pollMs={25} />);
        await waitFor(() => expect(row(container, a)).toBeTruthy(), { timeout: 4000 });

        // Opening Tag Note on a hierarchical note and saving unchanged makes
        // no request and leaves content byte-identical.
        openTagEditor(row(container, a));
        let tagInput = (await within(row(container, a)).findByLabelText("Note tags")) as HTMLInputElement;
        expect(tagInput.value).toBe("#project #project/2024");
        const patchCount = j.fake.requestsFor("PATCH", "/api/memos");
        fireEvent.keyDown(tagInput, { key: "Enter" });
        await waitFor(() => expect(within(row(container, a)).queryByLabelText("Note tags")).toBeNull(), { timeout: 4000 });
        expect(j.fake.getMemoDirect(a)?.content).toBe("plan #project/2024 launch");
        expect(j.fake.getMemoDirect(a)?.tags).toEqual(["project", "project/2024"]);
        expect(j.fake.requestsFor("PATCH", "/api/memos")).toBe(patchCount);

        // Removing the child tag keeps the implied parent tag in the text.
        openTagEditor(row(container, a));
        tagInput = (await within(row(container, a)).findByLabelText("Note tags")) as HTMLInputElement;
        const group = within(row(container, a)).getByRole("group", { name: "Existing tags" });
        fireEvent.click(within(group).getByRole("button", { name: "Remove tag #project/2024" }));
        expect(tagInput.value).toBe("#project");
        fireEvent.keyDown(tagInput, { key: "Enter" });
        await waitFor(() => expect(j.fake.getMemoDirect(a)?.content).toBe("plan #project launch"), { timeout: 5000 });
        expect(j.fake.getMemoDirect(a)?.tags).toEqual(["project"]);

        // Adding the child back appends it without duplicating the parent.
        openTagEditor(row(container, a));
        tagInput = (await within(row(container, a)).findByLabelText("Note tags")) as HTMLInputElement;
        fireEvent.change(tagInput, { target: { value: "#project #project/2024" } });
        fireEvent.keyDown(tagInput, { key: "Enter" });
        await waitFor(() => expect(j.fake.getMemoDirect(a)?.content).toBe("plan #project launch #project/2024"), { timeout: 5000 });
        expect(j.fake.getMemoDirect(a)?.tags).toEqual(["project", "project/2024"]);

        // Markdown links are never rewritten or turned into tags.
        openTagEditor(row(container, b));
        tagInput = (await within(row(container, b)).findByLabelText("Note tags")) as HTMLInputElement;
        expect(tagInput.value).toBe("#real");
        fireEvent.change(tagInput, { target: { value: "#real #extra" } });
        fireEvent.keyDown(tagInput, { key: "Enter" });
        await waitFor(() => expect(j.fake.getMemoDirect(b)?.content).toBe(`${markdown} #extra`), { timeout: 5000 });
        expect(j.fake.getMemoDirect(b)?.tags).toEqual(["real", "extra"]);

        openTagEditor(row(container, b));
        tagInput = (await within(row(container, b)).findByLabelText("Note tags")) as HTMLInputElement;
        fireEvent.change(tagInput, { target: { value: "" } });
        fireEvent.keyDown(tagInput, { key: "Enter" });
        await waitFor(() => expect(j.fake.getMemoDirect(b)?.content).toBe("[docs #guide](https://x.test/#frag)"), { timeout: 5000 });
        expect(j.fake.getMemoDirect(b)?.tags).toEqual([]);
    });
});
