// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MemosChatView, { isGroupStart, resetViewDraftForTests } from "../../src/userplugins/memosNotes/ui/MemosChatView.tsx";
import { setShowToastForTests } from "@webpack/common";
import type { Note } from "../../src/userplugins/memosNotes/types.ts";
import { makeFakeCore, type FakeCore, type FakeCoreOptions } from "../helpers/fake-client.ts";

const LONG = Array.from({ length: 9 }, (_, i) => `long line ${i + 1}`).join("\n");

function setClipboard(value: unknown) {
    Object.defineProperty(navigator, "clipboard", { value, configurable: true, writable: true });
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function view(opts: FakeCoreOptions = {}, pollMs = 0, setup?: (core: FakeCore) => void) {
    const core = makeFakeCore(opts);
    setup?.(core);
    const onClose = vi.fn();
    const utils = render(<MemosChatView client={core.client} onClose={onClose} pollMs={pollMs} />);
    return { core, onClose, ...utils };
}

async function loaded(opts: FakeCoreOptions = {}, pollMs = 0, setup?: (core: FakeCore) => void) {
    const r = await view(opts, pollMs, setup);
    await screen.findByLabelText("New note");
    return r;
}

function rowIds(container: HTMLElement): Array<string | null> {
    return [...container.querySelectorAll(".mn-bubble-row")].map(r => r.getAttribute("data-note-id"));
}

function composer() {
    return screen.getByLabelText("New note") as HTMLTextAreaElement;
}

function sendButton() {
    return screen.getByLabelText("Send note") as HTMLButtonElement;
}

beforeEach(() => {
    resetViewDraftForTests();
    setClipboard(undefined);
});

afterEach(() => {
    cleanup();
    setShowToastForTests(undefined);
});

describe("MemosChatView loading and subtitle states", () => {
    it("shows the connecting state before the first refresh resolves", async () => {
        await view();
        expect(screen.getByText("Connecting to Memos Notes…")).toBeTruthy();
        expect(await screen.findByLabelText("New note")).toBeTruthy();
        expect(screen.getByRole("dialog", { name: "Memos Notes" })).toBeTruthy();
        expect(screen.getByTestId("mn-subtitle").textContent).toBe("Synced · Memos 26.11.3");
    });

    async function subtitleFor(opts: FakeCoreOptions) {
        cleanup();
        const r = await view(opts);
        await screen.findByLabelText("New note");
        return screen.getByTestId("mn-subtitle").textContent;
    }

    it("maps status combinations to subtitles", async () => {
        expect(await subtitleFor({ conn: { memosVersion: "" } })).toBe("Synced");
        expect(await subtitleFor({ conn: { memosReachable: false } })).toBe("Memos starting…");
        expect(await subtitleFor({ conn: { needsSetup: true } })).toBe("Setting up Memos…");
        expect(await subtitleFor({ conn: { memosError: "token invalid" } })).toBe("Sync issue");
        expect(await subtitleFor({ notes: [{ content: "a", syncState: "pending" }] })).toBe("1 note waiting to sync");
        expect(await subtitleFor({
            notes: [
                { content: "a", syncState: "pending" },
                { content: "b", syncState: "pending" },
                { content: "c", syncState: "error", error: "bad" },
            ],
        })).toBe("3 notes waiting to sync");
    });

    it("shows a Memos warning banner without blocking the conversation", async () => {
        await loaded({ conn: { memosError: "access token rejected" } });
        const banner = screen.getByText("Memos: access token rejected").closest(".mn-banner")!;
        expect(banner.getAttribute("role")).toBe("status");
        expect(composer()).toBeTruthy();
    });

    it("shows a listNotes failure as a dismissible banner", async () => {
        await loaded({}, 0, core => core.failNext("listNotes", { code: "invalid_input", message: "state database is locked" }));
        const banner = screen.getByText("state database is locked").closest(".mn-banner") as HTMLElement;
        expect(banner.getAttribute("role")).toBe("alert");
        expect(screen.getByText("No notes yet")).toBeTruthy();
        fireEvent.click(within(banner).getByLabelText("Dismiss message"));
        expect(screen.queryByText("state database is locked")).toBeNull();
    });
});

describe("MemosChatView offline handling", () => {
    it("shows the offline screen with reason and help, and Retry recovers", async () => {
        const { core, onClose } = await view({ conn: { online: false } });
        expect(await screen.findByText("Can't reach the Memos Notes core")).toBeTruthy();
        expect(screen.getByRole("alert")).toBeTruthy();
        expect(screen.getByText("Memos Notes core is not running")).toBeTruthy();
        expect(screen.getByText(/install-core\.ps1/)).toBeTruthy();

        // still offline -> stays on the offline screen
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
        expect(screen.getByText("Can't reach the Memos Notes core")).toBeTruthy();

        core.setOnline(true);
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
        expect(await screen.findByLabelText("New note")).toBeTruthy();
        expect(screen.queryByText("Can't reach the Memos Notes core")).toBeNull();
        expect(onClose).not.toHaveBeenCalled();
    });

    it("Close on the offline screen calls onClose", async () => {
        const { onClose } = await view({ conn: { online: false } });
        await screen.findByText("Can't reach the Memos Notes core");
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("treats a status error as offline and allows recovering via Retry", async () => {
        const { core } = await view({}, 0, c => c.failNext("status", { code: "invalid_input", message: "State database corrupt" }));
        expect(await screen.findByText("Can't reach the Memos Notes core")).toBeTruthy();
        expect(screen.getByText("State database corrupt")).toBeTruthy();
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
        expect(await screen.findByLabelText("New note")).toBeTruthy();
        expect(core.callsOf("status").length).toBeGreaterThanOrEqual(2);
    });

    it("keeps the draft and refuses to send once the view knows it is offline", async () => {
        const { core, container } = await loaded({}, 25);
        core.setOnline(false);
        await waitFor(() => expect(screen.getByText(/^Core offline:/)).toBeTruthy(), { timeout: 2000 });
        expect(screen.getByTestId("mn-subtitle").textContent).toBe("Core offline");
        fireEvent.change(composer(), { target: { value: "draft to keep" } });
        await act(async () => { fireEvent.click(sendButton()); });
        expect(core.callsOf("createNote").length).toBe(0);
        expect(composer().value).toBe("draft to keep");
        expect(container.querySelector(".mn-composer-error")!.textContent).toBe("The Memos Notes core isn't reachable right now. Your draft is kept.");
        expect(screen.queryByText("draft to keep", { selector: ".mn-bubble-text" })).toBeNull();
    });

    it("restores the draft and goes offline when a send hits a transport error", async () => {
        const { core, container } = await loaded();
        core.setOnline(false);
        fireEvent.change(composer(), { target: { value: "draft to keep" } });
        await act(async () => { fireEvent.click(sendButton()); });
        expect(core.callsOf("createNote").length).toBe(1);
        expect(composer().value).toBe("draft to keep");
        expect(container.querySelector(".mn-composer-error")!.textContent).toBe("Memos Notes core is not running");
        expect(container.querySelector(".mn-banner-error")!.textContent).toContain("Core offline: Memos Notes core is not running");
        expect(screen.queryByText("draft to keep", { selector: ".mn-bubble-text" })).toBeNull();
        expect(screen.getByTestId("mn-subtitle").textContent).toBe("Core offline");
    });

    it("goes offline on a transport failure and recovers through the banner Retry", async () => {
        const { core } = await loaded({ notes: [{ id: "n1", content: "existing" }] });
        core.setOnline(false);
        await act(async () => { fireEvent.click(screen.getByLabelText("Pin note")); });
        const offlineBanner = screen.getByText(/^Core offline:/).closest(".mn-banner") as HTMLElement;
        expect(offlineBanner.getAttribute("role")).toBe("alert");
        // pin rolled back
        expect(screen.getByLabelText("Pin note")).toBeTruthy();
        core.setOnline(true);
        await act(async () => { fireEvent.click(within(offlineBanner).getByRole("button", { name: "Retry" })); });
        await waitFor(() => expect(screen.queryByText(/^Core offline:/)).toBeNull());
        expect(screen.getByTestId("mn-subtitle").textContent).toBe("Synced · Memos 26.11.3");
    });
});

describe("MemosChatView sending", () => {
    it("sends a trimmed note with a client id and shows it pending then synced via polling", async () => {
        const { core, container } = await loaded({}, 25);
        expect(sendButton().disabled).toBe(true);
        fireEvent.change(composer(), { target: { value: "  hello world #greet  " } });
        expect(sendButton().disabled).toBe(false);
        await act(async () => { fireEvent.click(sendButton()); });
        const payload = core.callsOf("createNote")[0] as { content: string; clientId: string };
        expect(payload.content).toBe("hello world #greet");
        expect(payload.clientId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(composer().value).toBe("");
        expect(await screen.findByText("hello world #greet", { selector: ".mn-bubble-text" })).toBeTruthy();
        expect(screen.getByTitle("Filter by #greet")).toBeTruthy();
        expect(await screen.findByText("Saving…")).toBeTruthy();
        expect(screen.getByTestId("mn-subtitle").textContent).toBe("1 note waiting to sync");

        core.finishSync();
        await waitFor(() => expect(screen.queryByText("Saving…")).toBeNull(), { timeout: 2000 });
        await waitFor(() => expect(screen.getByTestId("mn-subtitle").textContent).toBe("Synced · Memos 26.11.3"), { timeout: 2000 });
        expect(container.querySelector(".mn-bubble")!.className).not.toContain("pending");
    });

    it("sends on Enter, not on Shift+Enter or during IME composition", async () => {
        const { core } = await loaded();
        const ta = composer();
        fireEvent.change(ta, { target: { value: "enter note" } });
        fireEvent.keyDown(ta, { key: "Enter", shiftKey: true });
        expect(core.callsOf("createNote")).toEqual([]);
        const ime = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
        Object.defineProperty(ime, "isComposing", { value: true });
        await act(async () => { ta.dispatchEvent(ime); });
        expect(core.callsOf("createNote")).toEqual([]);
        await act(async () => { fireEvent.keyDown(ta, { key: "Enter" }); });
        expect(core.callsOf("createNote").length).toBe(1);
        expect(await screen.findByText("enter note", { selector: ".mn-bubble-text" })).toBeTruthy();
    });

    it("shows a counter past 1800 chars and blocks notes over 2000 chars", async () => {
        const { core, container } = await loaded();
        fireEvent.change(composer(), { target: { value: "x".repeat(1800) } });
        expect(screen.queryByText("1800/2000")).toBeNull();
        fireEvent.change(composer(), { target: { value: "x".repeat(1801) } });
        expect(screen.getByText("1801/2000").className).toBe("mn-counter");
        fireEvent.change(composer(), { target: { value: "x".repeat(2001) } });
        expect(screen.getByText("2001/2000").className).toContain("mn-counter-over");
        await act(async () => { fireEvent.click(sendButton()); });
        expect(core.callsOf("createNote")).toEqual([]);
        expect(container.querySelector(".mn-composer-error")!.textContent).toBe("Note is too long (2001/2000 characters)");
        expect(composer().value.length).toBe(2001);
        // a valid edit clears the error
        fireEvent.change(composer(), { target: { value: "small" } });
        expect(container.querySelector(".mn-composer-error")).toBeNull();
    });

    it("rejects whitespace-only sends at button level", async () => {
        await loaded();
        fireEvent.change(composer(), { target: { value: "   \n  " } });
        expect(sendButton().disabled).toBe(true);
    });

    it("restores the draft and removes the optimistic bubble when the core rejects the note", async () => {
        const { core, container } = await loaded();
        core.failNext("createNote", { code: "invalid_input", message: "Note rejected by Memos" });
        fireEvent.change(composer(), { target: { value: "keep me" } });
        await act(async () => { fireEvent.click(sendButton()); });
        expect(composer().value).toBe("keep me");
        expect(screen.queryByText("keep me", { selector: ".mn-bubble-text" })).toBeNull();
        expect(container.querySelector(".mn-composer-error")!.textContent).toBe("Note rejected by Memos");
        expect(container.querySelector(".mn-banner-error")).toBeNull();
        expect(screen.getByTestId("mn-subtitle").textContent).toBe("Synced · Memos 26.11.3");
    });

    it("does not send twice from a double click while a send is in flight", async () => {
        const { core } = await loaded();
        let release!: () => void;
        const gate = new Promise<void>(r => { release = r; });
        const original = core.client.createNote.bind(core.client);
        core.client.createNote = async input => {
            const res = await original(input);
            await gate;
            return res;
        };
        fireEvent.change(composer(), { target: { value: "once" } });
        fireEvent.click(sendButton());
        // button is disabled while the first send is in flight
        expect(sendButton().disabled).toBe(true);
        fireEvent.click(sendButton());
        expect(core.callsOf("createNote").length).toBe(1);
        release();
        await act(async () => {});
        expect(await screen.findByText("once", { selector: ".mn-bubble-text" })).toBeTruthy();
    });

    it("replaces the optimistic note with the server note on success", async () => {
        const { core } = await loaded();
        await act(async () => { fireEvent.click(sendButton()); });
        fireEvent.change(composer(), { target: { value: "first" } });
        await act(async () => { fireEvent.click(sendButton()); });
        expect(core.callsOf("createNote").length).toBe(1);
        const bubble = await screen.findByText("first", { selector: ".mn-bubble-text" });
        const row = bubble.closest(".mn-bubble-row")!;
        expect(row.getAttribute("data-sync")).toBe("pending");
        expect(row.getAttribute("data-note-id")).toMatch(/^[0-9a-f-]{36}$/);
    });
});

describe("MemosChatView editing", () => {
    it("edits text, saves via button, and shows the updated note", async () => {
        const { core } = await loaded({ notes: [{ id: "n1", content: "original #tag" }] });
        fireEvent.click(screen.getByLabelText("Edit note"));
        const ta = screen.getByLabelText("Edit note text") as HTMLTextAreaElement;
        expect(ta.value).toBe("original #tag");
        expect(screen.queryByLabelText("Edit note")).toBeNull();
        fireEvent.change(ta, { target: { value: "edited #tag" } });
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
        expect(core.callsOf("updateNote")).toEqual([{ id: "n1", content: "edited #tag" }]);
        await waitFor(() => expect(screen.queryByLabelText("Edit note text")).toBeNull());
        expect(await screen.findByText("edited #tag", { selector: ".mn-bubble-text" })).toBeTruthy();
        expect(screen.queryByText("original #tag", { selector: ".mn-bubble-text" })).toBeNull();
        expect(screen.getByTitle("Filter by #tag")).toBeTruthy();
    });

    it("saves on Enter and cancels on Escape without closing the dialog", async () => {
        const { core, onClose } = await loaded({ notes: [{ id: "n1", content: "before" }] });
        fireEvent.click(screen.getByLabelText("Edit note"));
        fireEvent.change(screen.getByLabelText("Edit note text"), { target: { value: "after" } });
        await act(async () => { fireEvent.keyDown(screen.getByLabelText("Edit note text"), { key: "Enter" }); });
        expect(core.callsOf("updateNote")).toEqual([{ id: "n1", content: "after" }]);
        await waitFor(() => expect(screen.queryByLabelText("Edit note text")).toBeNull());

        fireEvent.click(screen.getByLabelText("Edit note"));
        fireEvent.change(screen.getByLabelText("Edit note text"), { target: { value: "discard me" } });
        fireEvent.keyDown(screen.getByLabelText("Edit note text"), { key: "Escape" });
        await waitFor(() => expect(screen.queryByLabelText("Edit note text")).toBeNull());
        expect(core.callsOf("updateNote").length).toBe(1);
        expect(screen.getByText("after", { selector: ".mn-bubble-text" })).toBeTruthy();
        expect(onClose).not.toHaveBeenCalled();
    });

    it("closes without a core call when the text is unchanged", async () => {
        const { core } = await loaded({ notes: [{ id: "n1", content: "same" }] });
        fireEvent.click(screen.getByLabelText("Edit note"));
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
        expect(core.callsOf("updateNote")).toEqual([]);
        expect(screen.queryByLabelText("Edit note text")).toBeNull();
        expect(screen.getByText("same", { selector: ".mn-bubble-text" })).toBeTruthy();
    });

    it("disables Save for empty text and explains on Enter", async () => {
        const { core } = await loaded({ notes: [{ id: "n1", content: "full" }] });
        fireEvent.click(screen.getByLabelText("Edit note"));
        fireEvent.change(screen.getByLabelText("Edit note text"), { target: { value: "   " } });
        expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
        await act(async () => { fireEvent.keyDown(screen.getByLabelText("Edit note text"), { key: "Enter" }); });
        expect(screen.getByRole("alert").textContent).toBe("Note cannot be empty");
        expect(screen.getByLabelText("Edit note text")).toBeTruthy();
        expect(core.callsOf("updateNote")).toEqual([]);
    });

    it("rolls back and shows a banner when saving fails", async () => {
        const { core, container } = await loaded({ notes: [{ id: "n1", content: "stable" }] });
        core.failNext("updateNote", { code: "internal", message: "Memos write failed" });
        fireEvent.click(screen.getByLabelText("Edit note"));
        fireEvent.change(screen.getByLabelText("Edit note text"), { target: { value: "doomed edit" } });
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
        await waitFor(() => expect(screen.queryByLabelText("Edit note text")).toBeNull());
        expect(screen.getByText("stable", { selector: ".mn-bubble-text" })).toBeTruthy();
        expect(screen.queryByText("doomed edit")).toBeNull();
        expect(container.querySelector(".mn-banner-error")!.textContent).toContain("Memos write failed");
    });

    it("Cancel and Escape from the root both cancel editing", async () => {
        const { core, onClose } = await loaded({ notes: [{ id: "n1", content: "calm" }] });
        fireEvent.click(screen.getByLabelText("Edit note"));
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(screen.queryByLabelText("Edit note text")).toBeNull();
        fireEvent.click(screen.getByLabelText("Edit note"));
        fireEvent.keyDown(screen.getByRole("dialog", { name: "Memos Notes" }), { key: "Escape" });
        expect(screen.queryByLabelText("Edit note text")).toBeNull();
        expect(onClose).not.toHaveBeenCalled();
        expect(core.callsOf("updateNote")).toEqual([]);
    });

    it("backdrop mousedown cancels editing instead of closing the dialog", async () => {
        const { onClose, container } = await loaded({ notes: [{ id: "n1", content: "calm" }] });
        fireEvent.click(screen.getByLabelText("Edit note"));
        fireEvent.mouseDown(container.querySelector(".mn-backdrop")!);
        expect(screen.queryByLabelText("Edit note text")).toBeNull();
        expect(onClose).not.toHaveBeenCalled();
    });
});

describe("MemosChatView per-note tagging", () => {
    it("opens the tag editor from the action bar, prefilled, and saves tags to the note", async () => {
        const { core } = await loaded({
            notes: [{ id: "n1", content: "buy milk #food", tags: ["food"] }],
        });
        fireEvent.click(screen.getByLabelText("Tag note"));
        const input = screen.getByLabelText("Note tags") as HTMLInputElement;
        expect(input.value).toBe("#food");
        expect(screen.queryByLabelText("Tag note")).toBeNull();
        expect(screen.queryByLabelText("Edit note")).toBeNull();

        fireEvent.change(input, { target: { value: "food, urgent" } });
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
        expect(core.callsOf("updateNote")).toEqual([{ id: "n1", content: "buy milk #food #urgent" }]);
        await waitFor(() => expect(screen.queryByLabelText("Note tags")).toBeNull());
        expect(await screen.findByText("buy milk #food #urgent", { selector: ".mn-bubble-text" })).toBeTruthy();
        expect(screen.getAllByRole("button", { name: "#urgent" }).length).toBeGreaterThanOrEqual(2);
        expect(screen.getByTitle("Filter by #urgent")).toBeTruthy();
        // Clicking the new tag chip filters to the note.
        fireEvent.click(screen.getByTitle("Filter by #urgent"));
        expect(rowIds(document.body)).toEqual(["n1"]);
    });

    it("shows every existing tag in the tag editor and toggles them with one click", async () => {
        const { core, container } = await loaded({
            notes: [
                { id: "n1", content: "buy milk #food", tags: ["food"] },
                { id: "n2", content: "read #ideas #work", tags: ["ideas", "work"] },
                { id: "n3", content: "plain", tags: [] },
            ],
        });
        const row = container.querySelector('.mn-bubble-row[data-note-id="n1"]') as HTMLElement;
        fireEvent.click(within(row).getByLabelText("Tag note"));
        const group = screen.getByRole("group", { name: "Existing tags" });
        expect([...group.querySelectorAll("button")].map(b => b.textContent)).toEqual(["#food", "#ideas", "#work"]);
        expect(group.querySelector('button[aria-label="Remove tag #food"]')!.getAttribute("aria-pressed")).toBe("true");
        expect(group.querySelector('button[aria-label="Add tag #ideas"]')!.getAttribute("aria-pressed")).toBe("false");

        fireEvent.click(group.querySelector('button[aria-label="Add tag #ideas"]')!);
        expect((screen.getByLabelText("Note tags") as HTMLInputElement).value).toBe("#food #ideas");
        fireEvent.click(screen.getByRole("button", { name: "Remove tag #food" }));
        expect((screen.getByLabelText("Note tags") as HTMLInputElement).value).toBe("#ideas");
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
        expect(core.callsOf("updateNote")).toEqual([{ id: "n1", content: "buy milk #ideas" }]);
        await waitFor(() => expect(screen.queryByLabelText("Note tags")).toBeNull());
        expect(screen.getAllByRole("button", { name: "#ideas" }).length).toBeGreaterThanOrEqual(2);
    });

    it("removes a tag from the note text without touching code or URLs", async () => {
        const { core } = await loaded({
            notes: [{ id: "n1", content: "see `#keep` https://x.test/#url #Drop #keep", tags: ["Drop", "keep"] }],
        });
        fireEvent.click(screen.getByLabelText("Tag note"));
        const input = screen.getByLabelText("Note tags") as HTMLInputElement;
        expect(input.value).toBe("#Drop #keep");
        fireEvent.change(input, { target: { value: "#keep" } });
        await act(async () => { fireEvent.keyDown(input, { key: "Enter" }); });
        expect(core.callsOf("updateNote")).toEqual([
            { id: "n1", content: "see `#keep` https://x.test/#url #keep" },
        ]);
        await waitFor(() => expect(screen.queryByLabelText("Note tags")).toBeNull());
        expect(screen.queryByTitle("Filter by #Drop")).toBeNull();
    });

    it("Cancel, Escape, and backdrop close the tag editor without saving or closing", async () => {
        const { core, onClose, container } = await loaded({ notes: [{ id: "n1", content: "calm" }] });
        fireEvent.click(screen.getByLabelText("Tag note"));
        fireEvent.change(screen.getByLabelText("Note tags"), { target: { value: "work" } });
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(screen.queryByLabelText("Note tags")).toBeNull();

        fireEvent.click(screen.getByLabelText("Tag note"));
        fireEvent.keyDown(screen.getByLabelText("Note tags"), { key: "Escape" });
        expect(screen.queryByLabelText("Note tags")).toBeNull();

        fireEvent.click(screen.getByLabelText("Tag note"));
        fireEvent.keyDown(screen.getByRole("dialog", { name: "Memos Notes" }), { key: "Escape" });
        expect(screen.queryByLabelText("Note tags")).toBeNull();

        fireEvent.click(screen.getByLabelText("Tag note"));
        fireEvent.mouseDown(container.querySelector(".mn-backdrop")!);
        expect(screen.queryByLabelText("Note tags")).toBeNull();
        expect(onClose).not.toHaveBeenCalled();
        expect(core.callsOf("updateNote")).toEqual([]);
    });

    it("shows validation errors for bad or empty tags without saving", async () => {
        const { core } = await loaded({ notes: [{ id: "n1", content: "#only", tags: ["only"] }] });
        fireEvent.click(screen.getByLabelText("Tag note"));
        const input = screen.getByLabelText("Note tags");
        fireEvent.change(input, { target: { value: "bad!!" } });
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
        expect(screen.getByRole("alert").textContent).toContain("Invalid tag");
        expect(core.callsOf("updateNote")).toEqual([]);

        fireEvent.change(input, { target: { value: "" } });
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
        expect(screen.getByRole("alert").textContent).toBe("A note needs some text besides its tags.");
        expect(core.callsOf("updateNote")).toEqual([]);
        expect(screen.getByLabelText("Note tags")).toBeTruthy();
    });

    it("closes without a core call when the tags are unchanged", async () => {
        const { core } = await loaded({
            notes: [{ id: "n1", content: "keep #one #two", tags: ["one", "two"] }],
        });
        fireEvent.click(screen.getByLabelText("Tag note"));
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
        expect(core.callsOf("updateNote")).toEqual([]);
        expect(screen.queryByLabelText("Note tags")).toBeNull();
    });

    it("rolls back and shows a banner when saving tags fails", async () => {
        const { core, container } = await loaded({
            notes: [{ id: "n1", content: "stable #old", tags: ["old"] }],
        });
        core.failNext("updateNote", { code: "internal", message: "Memos write failed" });
        fireEvent.click(screen.getByLabelText("Tag note"));
        fireEvent.change(screen.getByLabelText("Note tags"), { target: { value: "#new" } });
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
        await waitFor(() => expect(screen.queryByLabelText("Note tags")).toBeNull());
        expect(screen.getByText("stable #old", { selector: ".mn-bubble-text" })).toBeTruthy();
        expect(screen.queryByTitle("Filter by #new")).toBeNull();
        expect(container.querySelector(".mn-banner-error")!.textContent).toContain("Memos write failed");
    });

    it("mutually excludes edit and tag modes on the same note", async () => {
        await loaded({ notes: [{ id: "n1", content: "both #tag", tags: ["tag"] }] });
        fireEvent.click(screen.getByLabelText("Edit note"));
        expect(screen.getByLabelText("Edit note text")).toBeTruthy();
        // Tagging opens from the context menu recipe: cancel edit, then open tag.
        fireEvent.keyDown(screen.getByLabelText("Edit note text"), { key: "Escape" });
        fireEvent.click(screen.getByLabelText("Tag note"));
        expect(screen.getByLabelText("Note tags")).toBeTruthy();
        expect(screen.queryByLabelText("Edit note text")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        fireEvent.click(screen.getByLabelText("Edit note"));
        expect(screen.queryByLabelText("Note tags")).toBeNull();
        expect(screen.getByLabelText("Edit note text")).toBeTruthy();
    });
});

describe("MemosChatView pinning", () => {
    it("pins into the Pinned section and unpins back to the conversation", async () => {
        await loaded({
            notes: [
                { id: "n1", content: "important", createdAt: "2026-12-24T10:00:00.000Z" },
                { id: "n2", content: "other", createdAt: "2026-12-24T10:01:00.000Z" },
            ],
        });
        expect(screen.queryByText("Pinned")).toBeNull();
        expect(screen.getByRole("region", { name: "Notes" })).toBeTruthy();
        expect(screen.queryByText("Conversation")).toBeNull();

        const row = (id: string) => document.querySelector(`[data-note-id="${id}"]`) as HTMLElement;
        await act(async () => { fireEvent.click(within(row("n1")).getByLabelText("Pin note")); });
        expect(await screen.findByRole("region", { name: "Pinned notes" })).toBeTruthy();
        expect(screen.getByText("Pinned")).toBeTruthy();
        expect(screen.getByLabelText("Pinned")).toBeTruthy();
        expect(screen.getByText("Conversation")).toBeTruthy();
        expect(within(screen.getByRole("region", { name: "Pinned notes" })).getByText("important")).toBeTruthy();
        expect(within(screen.getByRole("region", { name: "Notes" })).getByText("other")).toBeTruthy();
        expect(within(row("n1")).getByLabelText("Unpin note").getAttribute("aria-pressed")).toBe("true");

        await act(async () => { fireEvent.click(within(row("n1")).getByLabelText("Unpin note")); });
        await waitFor(() => expect(screen.queryByRole("region", { name: "Pinned notes" })).toBeNull());
        expect(within(row("n1")).getByLabelText("Pin note")).toBeTruthy();
        expect(screen.queryByText("Conversation")).toBeNull();
    });

    it("sends pinned:true to the core and leaves the note in the conversation section", async () => {
        const { core } = await loaded({
            notes: [
                { id: "p1", content: "pinned one", pinned: true },
                { id: "c1", content: "regular one" },
            ],
        });
        expect(screen.getByRole("region", { name: "Pinned notes" })).toBeTruthy();
        expect(screen.getByRole("region", { name: "Notes" })).toBeTruthy();
        await act(async () => { fireEvent.click(screen.getByLabelText("Pin note")); });
        expect(core.callsOf("updateNote")).toEqual([{ id: "c1", pinned: true }]);
    });

    it("rolls back on failure and removes on not_found", async () => {
        const { core, container } = await loaded({ notes: [{ id: "n1", content: "pin target" }] });
        core.failNext("updateNote", { code: "invalid_input", message: "Cannot pin now" });
        await act(async () => { fireEvent.click(screen.getByLabelText("Pin note")); });
        expect(screen.getByLabelText("Pin note")).toBeTruthy();
        expect(container.querySelector(".mn-banner-error")!.textContent).toContain("Cannot pin now");

        core.failNext("updateNote", { code: "not_found", message: "Note not found" });
        await act(async () => { fireEvent.click(screen.getByLabelText("Pin note")); });
        expect(screen.queryByText("pin target")).toBeNull();
        expect(screen.getByText("No notes yet")).toBeTruthy();
    });
});

describe("MemosChatView deleting", () => {
    it("asks for confirmation and cancels without deleting", async () => {
        const { core } = await loaded({ notes: [{ id: "n1", content: "keep" }] });
        fireEvent.click(screen.getByLabelText("Delete note"));
        const confirm = screen.getByRole("alertdialog", { name: "Confirm delete note" });
        expect(confirm).toBeTruthy();
        expect(screen.getByText("keep", { selector: ".mn-bubble-text" })).toBeTruthy();
        fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
        expect(screen.queryByRole("alertdialog")).toBeNull();
        expect(core.callsOf("deleteNote")).toEqual([]);
        expect(screen.getByText("keep", { selector: ".mn-bubble-text" })).toBeTruthy();
    });

    it("deletes after confirmation and refreshes the list", async () => {
        const { core } = await loaded({ notes: [{ id: "n1", content: "bye" }] });
        fireEvent.click(screen.getByLabelText("Delete note"));
        await act(async () => {
            fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
        });
        expect(core.callsOf("deleteNote")).toEqual([{ id: "n1" }]);
        await waitFor(() => expect(screen.queryByText("bye")).toBeNull());
        expect(screen.getByText("No notes yet")).toBeTruthy();
        expect(core.notes.size).toBe(0);
    });

    it("Escape cancels the confirm dialog", async () => {
        await loaded({ notes: [{ id: "n1", content: "keep" }] });
        fireEvent.click(screen.getByLabelText("Delete note"));
        fireEvent.keyDown(screen.getByRole("dialog", { name: "Memos Notes" }), { key: "Escape" });
        expect(screen.queryByRole("alertdialog")).toBeNull();
        expect(screen.getByText("keep", { selector: ".mn-bubble-text" })).toBeTruthy();
    });

    it("restores the note and shows a banner when the delete fails", async () => {
        const { core, container } = await loaded({ notes: [{ id: "n1", content: "stay" }] });
        core.failNext("deleteNote", { code: "internal", message: "Delete failed" });
        fireEvent.click(screen.getByLabelText("Delete note"));
        await act(async () => {
            fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
        });
        expect(screen.getByText("stay", { selector: ".mn-bubble-text" })).toBeTruthy();
        expect(container.querySelector(".mn-banner-error")!.textContent).toContain("Delete failed");
    });

    it("treats not_found as already deleted", async () => {
        const { core } = await loaded({ notes: [{ id: "n1", content: "ghost" }] });
        core.notes.delete("n1");
        core.failNext("deleteNote", { code: "not_found", message: "Note not found" });
        fireEvent.click(screen.getByLabelText("Delete note"));
        await act(async () => {
            fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
        });
        await waitFor(() => expect(screen.getByText("No notes yet")).toBeTruthy());
        expect(screen.queryByText("ghost")).toBeNull();
    });

    it("restores the note and goes offline when deleting offline", async () => {
        const { core, container } = await loaded({ notes: [{ id: "n1", content: "stay" }] });
        core.setOnline(false);
        fireEvent.click(screen.getByLabelText("Delete note"));
        await act(async () => {
            fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
        });
        expect(screen.getByText("stay", { selector: ".mn-bubble-text" })).toBeTruthy();
        expect(container.querySelector(".mn-banner-error")!.textContent).toContain("Core offline:");
        expect(screen.queryByRole("alertdialog")).toBeNull();
    });
});

describe("MemosChatView copy", () => {
    it("copies the note text and shows then dismisses the banner", async () => {
        const writeText = vi.fn(async () => undefined);
        setClipboard({ writeText });
        const { container } = await loaded({ notes: [{ id: "n1", content: "copy this" }] });
        await act(async () => { fireEvent.click(screen.getByLabelText("Copy note text")); });
        expect(writeText).toHaveBeenCalledWith("copy this");
        expect(screen.getByText("Copied note text")).toBeTruthy();
        expect(container.querySelector(".mn-banner-info")!.getAttribute("role")).toBe("status");
        fireEvent.click(screen.getByLabelText("Dismiss message"));
        expect(screen.queryByText("Copied note text")).toBeNull();
    });

    it("explains when the clipboard is missing or rejects", async () => {
        await loaded({ notes: [{ id: "n1", content: "copy this" }] });
        await act(async () => { fireEvent.click(screen.getByLabelText("Copy note text")); });
        expect(screen.getByText("Clipboard is not available here")).toBeTruthy();

        cleanup();
        setClipboard({ writeText: vi.fn(async () => { throw new Error("denied"); }) });
        await loaded({ notes: [{ id: "n2", content: "copy this too" }] });
        await act(async () => { fireEvent.click(screen.getByLabelText("Copy note text")); });
        expect(screen.getByText("Could not copy to clipboard")).toBeTruthy();
    });
});

describe("MemosChatView pinned and detached layout", () => {
    it("renders a pinned floating note once, with no empty Pinned section label", async () => {
        const { container } = await loaded({
            notes: [
                { id: "p1", content: "pinned floating #work", pinned: true, createdAt: "2026-12-24T10:00:00.000Z" },
                { id: "c1", content: "plain note", createdAt: "2026-12-24T10:01:00.000Z" },
            ],
            positions: { p1: { x: 40, y: 60 } },
        });
        const rows = container.querySelectorAll('.mn-bubble-row[data-note-id="p1"]');
        expect(rows).toHaveLength(1);
        expect(rows[0].closest(".mn-float-notes")).toBeTruthy();
        expect(rows[0].className).toContain("mn-bubble-row-floating");
        expect(container.querySelector('section[aria-label="Pinned notes"]')).toBeNull();
        expect(screen.queryByText("Pinned")).toBeNull();
        expect(rowIds(container)).toEqual(["c1", "p1"]);
    });

    it("shows tag-filtered notes in a flat chronological list without pinned or floating arrangement", async () => {
        const { container } = await loaded({
            notes: [
                { id: "c1", content: "earlier #work", createdAt: "2026-12-24T10:00:00.000Z" },
                { id: "p1", content: "pinned #work", pinned: true, createdAt: "2026-12-24T10:01:00.000Z" },
                { id: "f1", content: "floating #work", createdAt: "2026-12-24T10:02:00.000Z" },
                { id: "x1", content: "other #home", createdAt: "2026-12-24T10:03:00.000Z" },
            ],
            positions: { f1: { x: 120, y: 300 } },
        });
        const group = screen.getByRole("group", { name: "Filter by tag" });
        fireEvent.click(within(group).getByRole("button", { name: "#work" }));
        expect(rowIds(container)).toEqual(["c1", "p1", "f1"]);
        expect(container.querySelector('section[aria-label="Pinned notes"]')).toBeNull();
        expect(container.querySelector(".mn-float-notes")).toBeNull();
        expect(container.querySelector(".mn-bubble-row-floating")).toBeNull();
        expect(container.querySelector(".mn-bubble-row-highlight")).toBeNull();
        const f1 = container.querySelector('.mn-bubble-row[data-note-id="f1"]') as HTMLElement;
        expect(f1.style.left).toBe("");
        expect(f1.getAttribute("data-floating")).toBe("false");

        fireEvent.click(within(group).getByRole("button", { name: "All" }));
        expect(container.querySelector('section[aria-label="Pinned notes"]')).toBeTruthy();
        expect(container.querySelector(".mn-float-notes .mn-bubble-row")).toBeTruthy();
        expect(rowIds(container)).toContain("x1");
    });
});

describe("MemosChatView search and tag filters", () => {
    const twoNotes: FakeCoreOptions = {
        notes: [
            { id: "a", content: "alpha note #one", createdAt: "2026-12-24T10:00:00.000Z" },
            { id: "b", content: "beta note #two", createdAt: "2026-12-24T10:01:00.000Z" },
        ],
    };

    it("filters by search text and clears with the button and Escape", async () => {
        const { onClose, container } = await loaded(twoNotes);
        expect(rowIds(container)).toEqual(["a", "b"]);
        fireEvent.change(screen.getByLabelText("Search notes"), { target: { value: "ALPHA" } });
        expect(rowIds(container)).toEqual(["a"]);
        fireEvent.click(screen.getByLabelText("Clear search"));
        expect(rowIds(container)).toEqual(["a", "b"]);
        expect((screen.getByLabelText("Search notes") as HTMLInputElement).value).toBe("");

        fireEvent.change(screen.getByLabelText("Search notes"), { target: { value: "zzz" } });
        expect(screen.getByText("No notes match")).toBeTruthy();
        expect(container.querySelector(".mn-empty-text")!.textContent).toBe("Nothing matches your search for “zzz”.");
        fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
        expect(rowIds(container)).toEqual(["a", "b"]);

        fireEvent.change(screen.getByLabelText("Search notes"), { target: { value: "alpha" } });
        fireEvent.keyDown(screen.getByRole("dialog", { name: "Memos Notes" }), { key: "Escape" });
        expect(rowIds(container)).toEqual(["a", "b"]);
        expect((screen.getByLabelText("Search notes") as HTMLInputElement).value).toBe("");
        expect(onClose).not.toHaveBeenCalled();
    });

    it("filters by tag chips, toggles them off, and uses All", async () => {
        const { container } = await loaded(twoNotes);
        const group = screen.getByRole("group", { name: "Filter by tag" });
        const chip = (name: string) => within(group).getByRole("button", { name });
        expect(chip("All").getAttribute("aria-pressed")).toBe("true");
        fireEvent.click(chip("#one"));
        expect(rowIds(container)).toEqual(["a"]);
        expect(chip("#one").getAttribute("aria-pressed")).toBe("true");
        expect(chip("All").getAttribute("aria-pressed")).toBe("false");
        fireEvent.click(chip("#one"));
        expect(rowIds(container)).toEqual(["a", "b"]);
        fireEvent.click(chip("#two"));
        expect(rowIds(container)).toEqual(["b"]);
        fireEvent.click(chip("All"));
        expect(rowIds(container)).toEqual(["a", "b"]);
        expect(chip("All").getAttribute("aria-pressed")).toBe("true");
    });

    it("clicking a tag inside a bubble filters the conversation", async () => {
        const { container } = await loaded(twoNotes);
        fireEvent.click(screen.getByTitle("Filter by #one"));
        expect(rowIds(container)).toEqual(["a"]);
    });

    it("combines search and tag filters and describes empty results", async () => {
        const { container } = await loaded(twoNotes);
        fireEvent.click(within(screen.getByRole("group", { name: "Filter by tag" })).getByRole("button", { name: "#one" }));
        fireEvent.change(screen.getByLabelText("Search notes"), { target: { value: "beta" } });
        expect(screen.getByText("No notes match")).toBeTruthy();
        expect(container.querySelector(".mn-empty-text")!.textContent).toBe("Nothing tagged #one for “beta”.");
        fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
        expect(rowIds(container)).toEqual(["a", "b"]);
    });

    it("Escape clears the tag filter alone, and shows a tags hint when no tags exist", async () => {
        const { container } = await loaded(twoNotes);
        fireEvent.click(screen.getByTitle("Filter by #two"));
        expect(rowIds(container)).toEqual(["b"]);
        fireEvent.keyDown(screen.getByRole("dialog", { name: "Memos Notes" }), { key: "Escape" });
        expect(rowIds(container)).toEqual(["a", "b"]);

        cleanup();
        const plain = await loaded({ notes: [{ id: "p", content: "no tags here" }] });
        const group = screen.getByRole("group", { name: "Filter by tag" });
        expect(within(group).getByText("No tags yet — add #tag to a note")).toBeTruthy();
        expect(within(group).queryAllByRole("button")).toHaveLength(0);
        expect(screen.getByRole("button", { name: "Add tag" })).toBeTruthy();
        expect(rowIds(plain.container)).toEqual(["p"]);
    });

    it("Add tag inserts a # into the composer, and the sent note becomes a filterable tag", async () => {
        const { container, core } = await loaded();
        const input = composer();
        fireEvent.change(input, { target: { value: "buy milk" } });
        fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
        expect(input.value).toBe("buy milk #");
        expect(document.activeElement).toBe(input);
        fireEvent.change(input, { target: { value: "buy milk #shopping" } });
        await act(async () => {
            fireEvent.keyDown(input, { key: "Enter" });
        });
        await waitFor(() => expect(within(screen.getByRole("group", { name: "Filter by tag" })).getByRole("button", { name: "#shopping" })).toBeTruthy());
        expect(core.callsOf("createNote")[0]).toMatchObject({ content: "buy milk #shopping" });
        fireEvent.click(within(screen.getByRole("group", { name: "Filter by tag" })).getByRole("button", { name: "#shopping" }));
        expect(rowIds(container)).toHaveLength(1);
        expect(container.querySelector(".mn-bubble-row")?.textContent).toContain("buy milk #shopping");
    });

    it("lists all existing tags in the Add tag menu and toggles them into the composer", async () => {
        const { core, container } = await loaded({
            notes: [
                { id: "a", content: "alpha #one", tags: ["one"] },
                { id: "b", content: "beta #two #three", tags: ["two", "three"] },
            ],
        });
        const input = composer();
        const addBtn = screen.getByRole("button", { name: "Add tag" });
        expect(addBtn.getAttribute("aria-haspopup")).toBe("menu");
        expect(addBtn.getAttribute("aria-expanded")).toBe("false");
        fireEvent.click(addBtn);
        expect(addBtn.getAttribute("aria-expanded")).toBe("true");
        const menu = screen.getByRole("menu", { name: "Add tags to your note" });
        expect(within(menu).getByText("Add tags to your note")).toBeTruthy();
        const items = within(menu).getAllByRole("menuitemcheckbox");
        // collectTags sorts alphabetically, so "three" comes before "two".
        expect(items.map(i => i.textContent)).toEqual(["#one", "#three", "#two"]);
        expect(items.every(i => i.getAttribute("aria-checked") === "false")).toBe(true);

        fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "#two" }));
        expect(input.value).toBe("#two");
        expect(within(menu).getByRole("menuitemcheckbox", { name: "#two" }).getAttribute("aria-checked")).toBe("true");
        fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "#one" }));
        expect(input.value).toBe("#two #one");
        fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "#two" }));
        expect(input.value).toBe("#one");
        expect(document.activeElement).toBe(input);

        // New tag reopens the composer for a custom tag and closes the menu.
        fireEvent.click(within(menu).getByRole("menuitem", { name: "New tag…" }));
        expect(input.value).toBe("#one #");
        expect(screen.queryByRole("menu", { name: "Add tags to your note" })).toBeNull();
        expect(document.activeElement).toBe(input);

        // The selected tag rides along when the note is sent.
        fireEvent.change(input, { target: { value: "#one note text #three" } });
        await act(async () => { fireEvent.keyDown(input, { key: "Enter" }); });
        await waitFor(() => expect(core.callsOf("createNote").length).toBe(1));
        expect(core.callsOf("createNote")[0]).toMatchObject({ content: "#one note text #three" });
        await waitFor(() => expect(rowIds(container)).toHaveLength(3));
    });

    it("closes the Add tag menu with Escape, outside click, and the button again", async () => {
        await loaded({ notes: [{ id: "a", content: "alpha #one", tags: ["one"] }] });
        const addBtn = screen.getByRole("button", { name: "Add tag" });
        const menuName = "Add tags to your note";

        fireEvent.click(addBtn);
        expect(screen.getByRole("menu", { name: menuName })).toBeTruthy();
        fireEvent.keyDown(screen.getByRole("menu", { name: menuName }), { key: "Escape" });
        expect(screen.queryByRole("menu", { name: menuName })).toBeNull();
        expect(addBtn.getAttribute("aria-expanded")).toBe("false");

        fireEvent.click(addBtn);
        expect(screen.getByRole("menu", { name: menuName })).toBeTruthy();
        fireEvent.mouseDown(document.body);
        expect(screen.queryByRole("menu", { name: menuName })).toBeNull();

        fireEvent.click(addBtn);
        fireEvent.click(addBtn);
        expect(screen.queryByRole("menu", { name: menuName })).toBeNull();
        expect(composer().value).toBe("");
    });

    it("drops a tag filter when the last note with that tag disappears", async () => {
        await loaded({ notes: [{ id: "only", content: "solo #solo" }] });
        fireEvent.click(screen.getByTitle("Filter by #solo"));
        expect(rowIds(document.body)).toEqual(["only"]);
        fireEvent.click(screen.getByLabelText("Delete note"));
        await act(async () => {
            fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
        });
        await waitFor(() => expect(screen.getByText("No tags yet — add #tag to a note")).toBeTruthy());
        expect(within(screen.getByRole("group", { name: "Filter by tag" })).queryByRole("button", { name: "#solo" })).toBeNull();
        expect(screen.getByText("No notes yet")).toBeTruthy();
    });

    it("shows the empty conversation state when there are no notes at all", async () => {
        const { container } = await loaded();
        expect(screen.getByText("No notes yet")).toBeTruthy();
        expect(rowIds(container)).toEqual([]);
    });
});

describe("MemosChatView ordering and collapse", () => {
    it("orders notes oldest first and keeps pinned notes in their own section", async () => {
        const notes: Array<Partial<Note> & { content: string; id?: string }> = [];
        for (let i = 0; i < 30; i++) {
            notes.push({
                id: `n-${String(i).padStart(2, "0")}`,
                content: `note ${i}`,
                createdAt: new Date(Date.UTC(2026, 11, 24, 0, i)).toISOString(),
            });
        }
        const { container } = await loaded({ notes });
        const ids = rowIds(container);
        expect(ids.length).toBe(30);
        expect(ids[0]).toBe("n-00");
        expect(ids[29]).toBe("n-29");
        const pinnedSection = container.querySelector('section[aria-label="Pinned notes"]');
        expect(pinnedSection).toBeNull();
        expect(container.querySelector('section[aria-label="Notes"] .mn-section-label')).toBeNull();
    });

    it("renders only pinned notes in the Pinned section when none are unpinned", async () => {
        await loaded({ notes: [{ id: "p1", content: "pinned only", pinned: true }] });
        expect(screen.getByRole("region", { name: "Pinned notes" })).toBeTruthy();
        expect(screen.getByText("Pinned")).toBeTruthy();
        expect(screen.queryByRole("region", { name: "Notes" })).toBeNull();
        expect(screen.queryByText("Conversation")).toBeNull();
    });

    it("collapses long notes older than the configured delay and expands on demand", async () => {
        const old = new Date(Date.now() - 120_000).toISOString();
        const { container } = await loaded({
            settings: { collapseAfterSeconds: 30 },
            notes: [{ id: "long", content: LONG, createdAt: old, updatedAt: old }],
        });
        expect(await screen.findByRole("button", { name: "Show more" })).toBeTruthy();
        expect(container.querySelector(".mn-bubble")!.className).toContain("mn-bubble-clamped");
        fireEvent.click(screen.getByRole("button", { name: "Show more" }));
        expect(container.querySelector(".mn-bubble")!.className).not.toContain("mn-bubble-clamped");
        expect(screen.getByRole("button", { name: "Show less" })).toBeTruthy();
    });

    it("keeps fresh long notes expanded", async () => {
        const fresh = new Date().toISOString();
        const { container } = await loaded({
            settings: { collapseAfterSeconds: 30 },
            notes: [{ id: "long", content: LONG, createdAt: fresh, updatedAt: fresh }],
        });
        expect(container.querySelector(".mn-bubble")!.className).not.toContain("mn-bubble-clamped");
        expect(screen.getByRole("button", { name: "Show less" })).toBeTruthy();
    });

    it("renders HTML-ish note text as plain text", async () => {
        const evil = '<img src=x onerror="alert(1)">';
        const { container } = await loaded({ notes: [{ id: "x", content: evil }] });
        expect(container.querySelector("img")).toBeNull();
        expect(screen.getByText(evil, { selector: ".mn-bubble-text" })).toBeTruthy();
    });
});

describe("MemosChatView sync retry", () => {
    it("retries sync and refreshes notes", async () => {
        const { core } = await loaded({
            notes: [{ id: "e1", content: "broken", syncState: "error", error: "Memos rejected the access token" }],
        });
        expect(screen.getByText("Not saved: Memos rejected the access token")).toBeTruthy();
        const before = core.callsOf("listNotes").length;
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Retry/ })); });
        expect(core.retryCount).toBe(1);
        expect(screen.getByText("Retrying sync…")).toBeTruthy();
        expect(core.callsOf("listNotes").length).toBeGreaterThan(before);
    });

    it("shows an error banner when retry fails", async () => {
        const { core, container } = await loaded({
            notes: [{ id: "e1", content: "broken", syncState: "error", error: "bad" }],
        });
        core.retryFailure = { code: "invalid_input", message: "Sync is locked" };
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Retry/ })); });
        expect(core.retryCount).toBe(1);
        expect(container.querySelector(".mn-banner-error")!.textContent).toContain("Sync is locked");
        expect(screen.queryByText("Retrying sync…")).toBeNull();
    });

    it("goes offline when retry hits a transport error", async () => {
        const { core, container } = await loaded({
            notes: [{ id: "e1", content: "broken", syncState: "error", error: "bad" }],
        });
        core.retryFailure = { code: "core_offline", message: "Core gone" };
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Retry/ })); });
        expect(container.querySelector(".mn-banner-error")!.textContent).toContain("Core gone");
        expect(screen.getByText(/^Core offline:/)).toBeTruthy();
    });
});

describe("MemosChatView settings overlay", () => {
    it("opens settings, closes on Escape without closing the dialog", async () => {
        const { onClose } = await loaded();
        fireEvent.click(screen.getByRole("button", { name: "Edit Memos Notes" }));
        expect(screen.getByRole("region", { name: "Memos Notes settings" })).toBeTruthy();
        fireEvent.keyDown(screen.getByRole("dialog", { name: "Memos Notes" }), { key: "Escape" });
        expect(screen.queryByRole("region", { name: "Memos Notes settings" })).toBeNull();
        expect(onClose).not.toHaveBeenCalled();
    });

    it("closes settings on Cancel and on backdrop mousedown without closing the dialog", async () => {
        const { onClose, container } = await loaded();
        fireEvent.click(screen.getByRole("button", { name: "Edit Memos Notes" }));
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(screen.queryByRole("region", { name: "Memos Notes settings" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Edit Memos Notes" }));
        fireEvent.mouseDown(container.querySelector(".mn-backdrop")!);
        expect(screen.queryByRole("region", { name: "Memos Notes settings" })).toBeNull();
        expect(onClose).not.toHaveBeenCalled();
    });

    it("saves settings from the overlay, shows a banner, and enables backups", async () => {
        const { core } = await loaded();
        fireEvent.click(screen.getByRole("button", { name: "Edit Memos Notes" }));
        const region = screen.getByRole("region", { name: "Memos Notes settings" });
        fireEvent.change(document.getElementById("mn-set-backupdir")!, { target: { value: "C:\\Backups" } });
        await act(async () => { fireEvent.click(within(region).getByRole("button", { name: "Save settings" })); });
        expect(core.savedPatches).toContainEqual({ backupDir: "C:\\Backups" });
        await waitFor(() => expect(screen.queryByRole("region", { name: "Memos Notes settings" })).toBeNull());
        expect(screen.getByText("Settings saved")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Edit Memos Notes" }));
        const reopened = screen.getByRole("region", { name: "Memos Notes settings" });
        expect((within(reopened).getByRole("button", { name: "Back up now" }) as HTMLButtonElement).disabled).toBe(false);
    });

    it("runs a backup from inside the settings panel and refreshes on completion", async () => {
        const { core } = await loaded({ settings: { backupDir: "C:\\Backups" } });
        fireEvent.click(screen.getByRole("button", { name: "Edit Memos Notes" }));
        const region = screen.getByRole("region", { name: "Memos Notes settings" });
        const before = core.callsOf("listNotes").length;
        await act(async () => { fireEvent.click(within(region).getByRole("button", { name: "Back up now" })); });
        expect(core.backupCount).toBe(1);
        expect(within(region).getByText(/^Backup saved: backup-/)).toBeTruthy();
        await waitFor(() => expect(core.callsOf("listNotes").length).toBeGreaterThan(before));
    });

    it("keeps the overlay open when saving settings fails", async () => {
        const { core } = await loaded();
        core.saveFailure = { code: "invalid_input", message: "memosUrl is invalid" };
        fireEvent.click(screen.getByRole("button", { name: "Edit Memos Notes" }));
        const region = screen.getByRole("region", { name: "Memos Notes settings" });
        fireEvent.change(document.getElementById("mn-set-url")!, { target: { value: "nope" } });
        await act(async () => { fireEvent.click(within(region).getByRole("button", { name: "Save settings" })); });
        expect(within(region).getByRole("alert").textContent).toContain("memosUrl is invalid");
        expect(screen.getByRole("region", { name: "Memos Notes settings" })).toBeTruthy();
        expect(screen.queryByText("Settings saved")).toBeNull();
    });
});

describe("MemosChatView closing and draft persistence", () => {
    it("closes via the backdrop and Escape when idle", async () => {
        const second = await loaded();
        fireEvent.mouseDown(second.container.querySelector(".mn-backdrop")!);
        expect(second.onClose).toHaveBeenCalledTimes(1);

        cleanup();
        const third = await loaded();
        fireEvent.keyDown(screen.getByRole("dialog", { name: "Memos Notes" }), { key: "Escape" });
        expect(third.onClose).toHaveBeenCalledTimes(1);
    });

    it("never discards a typed draft on Escape", async () => {
        const { onClose } = await loaded();
        fireEvent.change(composer(), { target: { value: "typed but unsent" } });
        fireEvent.keyDown(screen.getByRole("dialog", { name: "Memos Notes" }), { key: "Escape" });
        expect(onClose).not.toHaveBeenCalled();
        expect(composer().value).toBe("typed but unsent");
    });

    it("keeps the draft across unmount and remount", async () => {
        const first = await loaded();
        fireEvent.change(composer(), { target: { value: "persisted draft" } });
        first.unmount();
        await loaded();
        expect(composer().value).toBe("persisted draft");
    });

    it("Escape after clearing a filter still won't close while a draft exists", async () => {
        const { onClose } = await loaded({ notes: [{ id: "a", content: "alpha" }] });
        fireEvent.change(screen.getByLabelText("Search notes"), { target: { value: "alpha" } });
        fireEvent.change(composer(), { target: { value: "half a thought" } });
        fireEvent.keyDown(screen.getByRole("dialog", { name: "Memos Notes" }), { key: "Escape" });
        expect((screen.getByLabelText("Search notes") as HTMLInputElement).value).toBe("");
        expect(onClose).not.toHaveBeenCalled();
        expect(composer().value).toBe("half a thought");
    });
});

describe("MemosChatView dragging", () => {
    it("lets a bubble be dragged and dropped at a floating position", async () => {
        const { container } = await loaded({ notes: [{ id: "n1", content: "drag me" }] });
        const bubble = container.querySelector(".mn-bubble") as HTMLElement;
        const row = container.querySelector(".mn-bubble-row") as HTMLElement;
        fireEvent.pointerDown(bubble, { clientX: 100, clientY: 100, button: 0 });
        expect(row.className).toContain("mn-bubble-row-dragging");
        expect(bubble.className).toContain("mn-bubble-dragging");
        fireEvent.pointerMove(window, { clientX: 180, clientY: 140 });
        // The whole note rect moves, not just the inner bubble.
        expect(row.style.transform).toMatch(/translate3d\(/);
        expect(bubble.style.transform).toBe("");
        await act(async () => {
            fireEvent.pointerUp(window);
        });
        // Detaching moves the row into the floating layer, so re-query it.
        const floated = container.querySelector(".mn-bubble-row") as HTMLElement;
        expect(floated.className).toContain("mn-bubble-row-floating");
        expect(floated.className).not.toContain("mn-bubble-row-dragging");
        expect(floated.style.left).toBe("80px");
        expect(floated.style.top).toBe("40px");
        await waitFor(() => expect(floated.style.transform).toBe(""), { timeout: 4000 });
    });

    it("can drag a note by its avatar and header, not only the bubble text", async () => {
        const { container } = await loaded({ notes: [{ id: "n1", content: "drag me" }] });
        const row = container.querySelector(".mn-bubble-row") as HTMLElement;
        const avatar = container.querySelector(".mn-msg-avatar") as HTMLElement;
        fireEvent.pointerDown(avatar, { clientX: 100, clientY: 100, button: 0 });
        expect(row.className).toContain("mn-bubble-row-dragging");
        fireEvent.pointerMove(window, { clientX: 160, clientY: 130 });
        expect(row.style.transform).toMatch(/translate3d\(/);
        await act(async () => {
            fireEvent.pointerUp(window);
        });
        const floated = container.querySelector(".mn-bubble-row") as HTMLElement;
        expect(floated.className).toContain("mn-bubble-row-floating");
        expect(floated.style.left).toBe("60px");
        expect(floated.style.top).toBe("30px");
        await waitFor(() => expect(floated.style.transform).toBe(""), { timeout: 4000 });
    });

    it("does not drag from a tool button", async () => {
        const { container } = await loaded({ notes: [{ id: "n1", content: "drag me" }] });
        const row = container.querySelector(".mn-bubble-row") as HTMLElement;
        fireEvent.pointerDown(screen.getByLabelText("Edit note"), { clientX: 100, clientY: 100, button: 0 });
        fireEvent.pointerMove(window, { clientX: 180, clientY: 140 });
        fireEvent.pointerUp(window);
        expect(row.style.transform).toBe("");
        expect(screen.queryByLabelText("Edit note text")).toBeNull();
    });
});

describe("MemosChatView polling", () => {
    it("picks up externally added, edited and deleted notes", async () => {
        const { core } = await view({ notes: [{ id: "a", content: "first" }] }, 25);
        await screen.findByText("first");
        core.externalAdd({ id: "b", content: "second" });
        await screen.findByText("second", {}, { timeout: 2000 });
        core.markNote("a", { content: "first edited" });
        await screen.findByText("first edited", {}, { timeout: 2000 });
        core.notes.delete("b");
        await waitFor(() => expect(screen.queryByText("second")).toBeNull(), { timeout: 2000 });
    });

    it("skips polls while the document is hidden and resumes when visible", async () => {
        const { core } = await view({}, 20);
        await screen.findByLabelText("New note");
        Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
        await sleep(30);
        const base = core.callsOf("status").length;
        await sleep(120);
        expect(core.callsOf("status").length).toBe(base);
        Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
        await waitFor(() => expect(core.callsOf("status").length).toBeGreaterThan(base), { timeout: 2000 });
    });

    it("recovers from a poll-discovered outage via the offline banner", async () => {
        const { core } = await view({}, 25);
        await screen.findByLabelText("New note");
        core.setOnline(false);
        await waitFor(() => expect(screen.getByText(/^Core offline:/)).toBeTruthy(), { timeout: 2000 });
        core.setOnline(true);
        const banner = screen.getByText(/^Core offline:/).closest(".mn-banner") as HTMLElement;
        await act(async () => { fireEvent.click(within(banner).getByRole("button", { name: "Retry" })); });
        await waitFor(() => expect(screen.queryByText(/^Core offline:/)).toBeNull(), { timeout: 2000 });
        expect(screen.getByTestId("mn-subtitle").textContent).toBe("Synced · Memos 26.11.3");
    });
});

describe("Discord-native grouping, timestamps, and toasts", () => {
    const at = (h: number, m: number, day = 24) => new Date(2026, 11, day, h, m, 0).toISOString();

    it("groups consecutive notes from the same author within seven minutes", () => {
        const first = { id: "a", content: "one", createdAt: at(10, 0), updatedAt: at(10, 0), tags: [], pinned: false, syncState: "synced" as const, attachments: [] };
        expect(isGroupStart(undefined, first)).toBe(true);
        expect(isGroupStart(first, { ...first, id: "b", createdAt: at(10, 6) })).toBe(false);
        expect(isGroupStart(first, { ...first, id: "c", createdAt: at(10, 8) })).toBe(true);
        expect(isGroupStart({ ...first, createdAt: at(10, 6) }, { ...first, id: "d", createdAt: at(10, 7) })).toBe(false);
        expect(isGroupStart({ ...first, createdAt: at(23, 58) }, { ...first, id: "e", createdAt: at(0, 3, 25) })).toBe(true);
        expect(isGroupStart({ ...first, createdAt: "garbage" }, { ...first, id: "f", createdAt: at(10, 1) })).toBe(true);
    });

    it("renders grouped notes compactly and starts a new group after a gap", async () => {
        const { container } = await loaded({
            notes: [
                { id: "n1", content: "first", createdAt: at(10, 0), updatedAt: at(10, 0), tags: [] },
                { id: "n2", content: "second", createdAt: at(10, 2), updatedAt: at(10, 2), tags: [] },
                { id: "n3", content: "third", createdAt: at(10, 20), updatedAt: at(10, 20), tags: [] },
            ],
        });
        const rows = [...container.querySelectorAll(".mn-bubble-row")];
        expect(rows).toHaveLength(3);
        expect(rows.map(r => r.getAttribute("data-grouped"))).toEqual(["false", "true", "false"]);
        expect(rows[1].querySelector(".mn-msg-compact-time")!.textContent).toMatch(/^\[\d{2}:\d{2}\]$/);
        expect(rows[0].querySelector(".mn-time")!.textContent).toMatch(/^ — \d{2}\/\d{2}\/2026 \d{2}:\d{2}$/);
    });

    it("uses Discord's native showToast for copy feedback when available", async () => {
        const toast = vi.fn();
        setShowToastForTests(toast);
        setClipboard({ writeText: vi.fn(async () => undefined) });
        await loaded({ notes: [{ id: "n1", content: "copy this" }] });
        await act(async () => { fireEvent.click(screen.getByLabelText("Copy note text")); });
        expect(toast).toHaveBeenCalledWith({ text: "Copied note text", variant: "success" });
        expect(screen.queryByText("Copied note text")).toBeNull();
    });
});
