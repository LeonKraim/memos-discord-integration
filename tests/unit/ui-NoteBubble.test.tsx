// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getLastContextMenu, resetContextMenuForTests } from "@webpack/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NoteBubble, { isLongContent, type NoteBubbleProps } from "../../src/userplugins/memosNotes/ui/NoteBubble.tsx";
import type { Note } from "../../src/userplugins/memosNotes/types.ts";
import { formatDiscordTimestamp } from "../../src/userplugins/memosNotes/util.ts";

const NOW = new Date("2026-12-24T12:00:00.000Z");
const NOW_MS = NOW.getTime();

function makeNote(partial: Partial<Note> = {}): Note {
    return {
        id: "note-1",
        content: "hello world #greet",
        tags: ["greet"],
        pinned: false,
        createdAt: new Date(NOW_MS - 5000).toISOString(),
        updatedAt: new Date(NOW_MS - 5000).toISOString(),
        syncState: "synced",
        attachments: [],
        ...partial,
    };
}

function makeProps(partial: Partial<NoteBubbleProps> = {}, noteOverrides: Partial<Note> = {}): NoteBubbleProps {
    return {
        note: makeNote(noteOverrides),
        now: NOW,
        collapseAfterSeconds: 120,
        editing: false,
        editText: "",
        editError: "",
        tagging: false,
        tagText: "",
        tagError: "",
        existingTags: [],
        confirmingDelete: false,
        onEditStart: vi.fn(),
        onEditChange: vi.fn(),
        onEditSave: vi.fn(),
        onEditCancel: vi.fn(),
        onTagStart: vi.fn(),
        onTagChange: vi.fn(),
        onTagSave: vi.fn(),
        onTagCancel: vi.fn(),
        onTagToggle: vi.fn(),
        onDeleteAsk: vi.fn(),
        onDeleteConfirm: vi.fn(),
        onDeleteCancel: vi.fn(),
        onTogglePin: vi.fn(),
        onCopy: vi.fn(),
        onTagClick: vi.fn(),
        onRetry: vi.fn(),
        ...partial,
    };
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("isLongContent", () => {
    it("uses 320 chars and 7 lines thresholds", () => {
        expect(isLongContent("a".repeat(320))).toBe(false);
        expect(isLongContent("a".repeat(321))).toBe(true);
        expect(isLongContent("a\nb\nc\nd\ne\nf")).toBe(false); // 6 lines
        expect(isLongContent("a\nb\nc\nd\ne\nf\ng")).toBe(true); // 7 lines
        expect(isLongContent("")).toBe(false);
    });
});

describe("NoteBubble rendering", () => {
    it("renders content, tags, time, and sync attributes", () => {
        const props = makeProps({}, { id: "abc", content: "hello #one #two", tags: ["one", "two"] });
        const { container } = render(<NoteBubble {...props} />);
        const row = container.querySelector(".mn-bubble-row")!;
        expect(row.getAttribute("data-note-id")).toBe("abc");
        expect(row.getAttribute("data-sync")).toBe("synced");
        expect(screen.getByRole("article", { name: "Note" })).toBeTruthy();
        expect(screen.getByText("hello #one #two")).toBeTruthy();
        expect(screen.getAllByTitle(/^Filter by #/).map(b => b.textContent)).toEqual(["#one", "#two"]);
        expect(screen.queryByText("edited")).toBeNull();
        expect(screen.queryByText("Saving…")).toBeNull();
        expect(screen.queryByLabelText("Pinned")).toBeNull();
    });

    it("does not interpret HTML in note content", () => {
        const evil = '<img src=x onerror="alert(1)"><b>bold</b>';
        const { container } = render(<NoteBubble {...makeProps({}, { content: evil, tags: [] })} />);
        expect(container.querySelector("img")).toBeNull();
        expect(container.querySelector("b")).toBeNull();
        expect(screen.getByText(evil)).toBeTruthy();
    });

    it("renders no tag row when there are no tags", () => {
        const { container } = render(<NoteBubble {...makeProps({}, { tags: [] })} />);
        expect(container.querySelector(".mn-tags")).toBeNull();
    });

    it("renders URLs as clickable links with a YouTube media card", () => {
        const url = "https://www.youtube.com/watch?v=_wYypJeDQ3k&list=RDZUvGLxnqCaY&index=5";
        const { container } = render(<NoteBubble {...makeProps({}, { content: `listen ${url}`, tags: [] })} />);
        const link = screen.getByRole("link", { name: url }) as HTMLAnchorElement;
        expect(link.getAttribute("href")).toBe(url);
        expect(link.getAttribute("target")).toBe("_blank");
        expect(link.getAttribute("rel")).toBe("noopener noreferrer");
        expect(link.hasAttribute("data-no-drag")).toBe(true);
        const play = screen.getByRole("button", { name: "Play YouTube video _wYypJeDQ3k" });
        expect(container.querySelector(".mn-embed-youtube")).toBeTruthy();
        fireEvent.click(play);
        const frame = container.querySelector("iframe.mn-embed-yt-frame") as HTMLIFrameElement;
        expect(frame.getAttribute("src")).toBe("https://www.youtube.com/embed/_wYypJeDQ3k?rel=0");
        expect(frame.getAttribute("src")).not.toContain("autoplay");
    });

    it("opens a direct image link in the lightbox and does not drag from links", () => {
        const onOpenImage = vi.fn();
        const { container } = render(
            <NoteBubble {...makeProps({ onOpenImage }, { content: "pic https://cdn.example.com/cat.png", tags: [] })} />,
        );
        const row = container.querySelector(".mn-bubble-row") as HTMLElement;
        const link = screen.getByRole("link", { name: "https://cdn.example.com/cat.png" });
        fireEvent.pointerDown(link, { clientX: 10, clientY: 10, button: 0 });
        fireEvent.pointerMove(window, { clientX: 80, clientY: 90 });
        fireEvent.pointerUp(window);
        expect(row.className).not.toContain("mn-bubble-row-dragging");
        expect(row.style.transform).toBe("");
        fireEvent.click(screen.getByRole("button", { name: "Open image cat.png" }));
        expect(onOpenImage).toHaveBeenCalledWith({ url: "https://cdn.example.com/cat.png", filename: "cat.png" });
    });

    it("shows edited, pinned badge, time title, and pending sync", () => {
        const createdAt = new Date(NOW_MS - 60_000).toISOString();
        const updatedAt = new Date(NOW_MS - 10_000).toISOString();
        const { container } = render(<NoteBubble {...makeProps({}, {
            pinned: true, createdAt, updatedAt, syncState: "pending",
        })} />);
        expect(screen.getByText("edited")).toBeTruthy();
        expect(screen.getByLabelText("Pinned")).toBeTruthy();
        expect(screen.getByText("Saving…")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Unpin note" }).getAttribute("aria-pressed")).toBe("true");
        const time = container.querySelector(".mn-time")!;
        expect(time.textContent).toBe(` — ${formatDiscordTimestamp(createdAt)}`);
        expect(time.getAttribute("title")).toBe(new Date(createdAt).toLocaleString());
    });

    it("does not show edited when timestamps are within tolerance", () => {
        const t = new Date(NOW_MS - 10_000).toISOString();
        render(<NoteBubble {...makeProps({}, { createdAt: t, updatedAt: t })} />);
        expect(screen.queryByText("edited")).toBeNull();
    });

    it("shows sync error with retry", () => {
        const onRetry = vi.fn();
        render(<NoteBubble {...makeProps({ onRetry }, { syncState: "error", error: "Memos rejected the token" })} />);
        expect(screen.getByText("Not saved: Memos rejected the token")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
        expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it("shows generic sync error without a message", () => {
        render(<NoteBubble {...makeProps({}, { syncState: "error" })} />);
        expect(screen.getByText("Not saved")).toBeTruthy();
    });
});

describe("NoteBubble actions", () => {
    it("invokes edit, tag, pin, copy, delete-ask callbacks", () => {
        const props = makeProps();
        const { container } = render(<NoteBubble {...props} />);
        // The tag button sits in the action rail beside Edit.
        const tools = container.querySelector(".mn-bubble-tools")!;
        const labels = [...tools.querySelectorAll("button")].map(b => b.getAttribute("aria-label"));
        expect(labels.indexOf("Tag note")).toBe(labels.indexOf("Edit note") + 1);
        fireEvent.click(screen.getByLabelText("Edit note"));
        expect(props.onEditStart).toHaveBeenCalledWith(props.note);
        fireEvent.click(screen.getByLabelText("Tag note"));
        expect(props.onTagStart).toHaveBeenCalledWith(props.note);
        fireEvent.click(screen.getByLabelText("Pin note"));
        expect(props.onTogglePin).toHaveBeenCalledWith(props.note);
        fireEvent.click(screen.getByLabelText("Copy note text"));
        expect(props.onCopy).toHaveBeenCalledWith(props.note);
        fireEvent.click(screen.getByLabelText("Delete note"));
        expect(props.onDeleteAsk).toHaveBeenCalledWith(props.note);
    });

    it("clicking a tag filters and stops propagation", () => {
        const props = makeProps();
        const parentClick = vi.fn();
        render(<div onClick={parentClick}><NoteBubble {...props} /></div>);
        fireEvent.click(screen.getByTitle("Filter by #greet"));
        expect(props.onTagClick).toHaveBeenCalledWith("greet");
        expect(parentClick).not.toHaveBeenCalled();
    });

    it("makes the whole note rect the drag surface while keeping buttons clickable", () => {
        const props = makeProps();
        const { container } = render(<NoteBubble {...props} />);
        const rowEl = container.querySelector(".mn-bubble-row") as HTMLElement;
        expect(rowEl.hasAttribute("data-no-drag")).toBe(false);
        expect(container.querySelector(".mn-bubble-tools")!.hasAttribute("data-no-drag")).toBe(false);
        expect(screen.getByRole("article", { name: "Note" }).hasAttribute("data-no-drag")).toBe(false);

        for (const target of [screen.getByLabelText("Edit note"), screen.getByTitle("Filter by #greet")]) {
            fireEvent.pointerDown(target, { clientX: 10, clientY: 10, button: 0 });
            fireEvent.pointerMove(window, { clientX: 90, clientY: 90 });
            fireEvent.pointerUp(window);
            expect(rowEl.style.transform).toBe("");
        }
        fireEvent.click(screen.getByTitle("Filter by #greet"));
        expect(props.onTagClick).toHaveBeenCalledWith("greet");
    });

    it("hides tools while editing and shows confirm dialog when asked", () => {
        const props = makeProps({ confirmingDelete: true });
        render(<NoteBubble {...props} />);
        expect(screen.getByRole("alertdialog", { name: "Confirm delete note" })).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Delete" }));
        expect(props.onDeleteConfirm).toHaveBeenCalledWith(props.note);
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(props.onDeleteCancel).toHaveBeenCalled();
    });
});

describe("NoteBubble editing", () => {
    const longText = "line1\nline2\nline3\nline4\nline5\nline6\nline7";

    it("shows edit textarea, save disabled when invalid, and buttons work", () => {
        const props = makeProps({ editing: true, editText: "changed" }, { content: "orig", tags: [] });
        const { rerender } = render(<NoteBubble {...props} />);
        expect(screen.queryByLabelText("Edit note")).toBeNull();
        expect(screen.queryByTitle("Filter by #greet")).toBeNull();
        const ta = screen.getByLabelText("Edit note text") as HTMLTextAreaElement;
        expect(ta.value).toBe("changed");
        fireEvent.change(ta, { target: { value: "new text" } });
        expect(props.onEditChange).toHaveBeenCalledWith("new text");
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        expect(props.onEditSave).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(props.onEditCancel).toHaveBeenCalledTimes(1);

        rerender(<NoteBubble {...props} editText={"   "} />);
        expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);

        rerender(<NoteBubble {...props} editText={"x".repeat(2001)} />);
        expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);

        rerender(<NoteBubble {...props} editError="Could not save" />);
        expect(screen.getByRole("alert").textContent).toBe("Could not save");
    });

    it("Enter saves, Shift+Enter does not, Escape cancels without bubbling", () => {
        const props = makeProps({ editing: true, editText: "changed" });
        const parentKey = vi.fn();
        render(<div onKeyDown={parentKey}><NoteBubble {...props} /></div>);
        const ta = screen.getByLabelText("Edit note text");
        fireEvent.keyDown(ta, { key: "Enter", shiftKey: true });
        expect(props.onEditSave).not.toHaveBeenCalled();
        fireEvent.keyDown(ta, { key: "Enter" });
        expect(props.onEditSave).toHaveBeenCalledTimes(1);
        const bubbled = parentKey.mock.calls.length;
        fireEvent.keyDown(ta, { key: "Escape" });
        expect(props.onEditCancel).toHaveBeenCalledTimes(1);
        expect(parentKey.mock.calls.length).toBe(bubbled);
    });

    it("ignores Enter while an IME composition is active", () => {
        const props = makeProps({ editing: true, editText: "changed" });
        render(<NoteBubble {...props} />);
        const ta = screen.getByLabelText("Edit note text");
        const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
        Object.defineProperty(ev, "isComposing", { value: true });
        act(() => { ta.dispatchEvent(ev); });
        expect(props.onEditSave).not.toHaveBeenCalled();
    });

    it("bounds textarea rows between 2 and 8", () => {
        const { rerender } = render(<NoteBubble {...makeProps({ editing: true, editText: "one" })} />);
        expect(screen.getByLabelText("Edit note text").getAttribute("rows")).toBe("2");
        rerender(<NoteBubble {...makeProps({ editing: true, editText: "a\nb\nc" })} />);
        expect(screen.getByLabelText("Edit note text").getAttribute("rows")).toBe("3");
        rerender(<NoteBubble {...makeProps({ editing: true, editText: Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n") })} />);
        expect(screen.getByLabelText("Edit note text").getAttribute("rows")).toBe("8");
        expect(screen.queryByRole("button", { name: /Show (more|less)/ })).toBeNull();
        void longText;
    });

    it("does not start a drag from the edit textarea", () => {
        const { container } = render(<NoteBubble {...makeProps({ editing: true, editText: "x" })} />);
        const rowEl = container.querySelector(".mn-bubble-row") as HTMLElement;
        fireEvent.pointerDown(screen.getByLabelText("Edit note text"), { clientX: 10, clientY: 10, button: 0 });
        fireEvent.pointerMove(window, { clientX: 200, clientY: 200 });
        fireEvent.pointerUp(window);
        expect(rowEl.style.transform).toBe("");
        expect(container.querySelector(".mn-bubble-dragging")).toBeNull();
    });
});

describe("NoteBubble tagging", () => {
    it("shows the tag input with a live chip preview, save/cancel, and error", () => {
        const props = makeProps({ tagging: true, tagText: "#work #ideas, later" }, { content: "plain note", tags: [] });
        const { container, rerender } = render(<NoteBubble {...props} />);
        expect(screen.queryByLabelText("Tag note")).toBeNull();
        expect(screen.queryByLabelText("Edit note")).toBeNull();
        expect(container.querySelector(".mn-bubble-tools")).toBeNull();
        expect(container.querySelector(".mn-bubble-tagging")).toBeTruthy();
        const input = screen.getByLabelText("Note tags") as HTMLInputElement;
        expect(input.value).toBe("#work #ideas, later");
        expect([...container.querySelectorAll(".mn-tag-edit-preview .mn-tag")].map(n => n.textContent))
            .toEqual(["#work", "#ideas", "#later"]);
        fireEvent.change(input, { target: { value: "#work" } });
        expect(props.onTagChange).toHaveBeenCalledWith("#work");
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        expect(props.onTagSave).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(props.onTagCancel).toHaveBeenCalledTimes(1);

        rerender(<NoteBubble {...props} tagError="Invalid tag" />);
        expect(screen.getByRole("alert").textContent).toBe("Invalid tag");
    });

    it("lists every existing tag as a clickable toggle with selected state", () => {
        const onTagToggle = vi.fn();
        const props = makeProps({
            tagging: true,
            tagText: "#work, fresh",
            existingTags: ["ideas", "work", "zeta"],
            onTagToggle,
        });
        const { container } = render(<NoteBubble {...props} />);
        const group = screen.getByRole("group", { name: "Existing tags" });
        expect(screen.getByText("Existing tags — click to add or remove")).toBeTruthy();
        const buttons = [...group.querySelectorAll("button")];
        expect(buttons.map(b => b.textContent)).toEqual(["#ideas", "#work", "#zeta"]);
        const work = group.querySelector('button[aria-label="Remove tag #work"]') as HTMLButtonElement;
        expect(work.getAttribute("aria-pressed")).toBe("true");
        const ideas = group.querySelector('button[aria-label="Add tag #ideas"]') as HTMLButtonElement;
        expect(ideas.getAttribute("aria-pressed")).toBe("false");
        fireEvent.click(ideas);
        expect(onTagToggle).toHaveBeenCalledWith("ideas");
        fireEvent.click(work);
        expect(onTagToggle).toHaveBeenCalledWith("work");
        // Existing-tag toggles never start a drag.
        fireEvent.pointerDown(ideas, { clientX: 10, clientY: 10, button: 0 });
        fireEvent.pointerMove(window, { clientX: 200, clientY: 200 });
        fireEvent.pointerUp(window);
        expect(container.querySelector(".mn-bubble-dragging")).toBeNull();
    });

    it("omits the existing-tags group when no other tags exist", () => {
        render(<NoteBubble {...makeProps({ tagging: true, tagText: "" })} />);
        expect(screen.queryByRole("group", { name: "Existing tags" })).toBeNull();
    });

    it("Enter saves, Escape cancels without bubbling, and drag never starts", () => {
        const props = makeProps({ tagging: true, tagText: "#work" });
        const parentKey = vi.fn();
        const { container } = render(<div onKeyDown={parentKey}><NoteBubble {...props} /></div>);
        const input = screen.getByLabelText("Note tags");
        fireEvent.keyDown(input, { key: "Enter" });
        expect(props.onTagSave).toHaveBeenCalledTimes(1);
        const bubbled = parentKey.mock.calls.length;
        fireEvent.keyDown(input, { key: "Escape" });
        expect(props.onTagCancel).toHaveBeenCalledTimes(1);
        expect(parentKey.mock.calls.length).toBe(bubbled);

        const rowEl = container.querySelector(".mn-bubble-row") as HTMLElement;
        fireEvent.pointerDown(rowEl, { clientX: 10, clientY: 10, button: 0 });
        fireEvent.pointerMove(window, { clientX: 200, clientY: 200 });
        fireEvent.pointerUp(window);
        expect(rowEl.style.transform).toBe("");
        expect(container.querySelector(".mn-bubble-dragging")).toBeNull();
    });

    it("offers Tag Note in the context menu and suppresses it while tagging", () => {
        resetContextMenuForTests();
        const onTagStart = vi.fn();
        const { container, unmount } = render(<NoteBubble {...makeProps({ onTagStart })} />);
        fireEvent.contextMenu(container.querySelector(".mn-bubble-row")!);
        const menu = getLastContextMenu()!;
        const menuView = render(menu.render);
        fireEvent.click(menuView.getByRole("menuitem", { name: "Tag Note" }));
        expect(onTagStart).toHaveBeenCalledWith(expect.objectContaining({ id: "note-1" }));
        unmount();

        resetContextMenuForTests();
        const tagging = render(<NoteBubble {...makeProps({ tagging: true, tagText: "#work" })} />);
        fireEvent.contextMenu(tagging.container.querySelector(".mn-bubble-row")!);
        expect(getLastContextMenu()).toBeNull();
    });
});

describe("NoteBubble whole-rect dragging", () => {
    const parts: Array<[string, string]> = [
        ["the row surface", ".mn-bubble-row"],
        ["the avatar", ".mn-msg-avatar"],
        ["the author header", ".mn-msg-head"],
        ["the bubble text", ".mn-bubble-text"],
        ["the tag row", ".mn-tags"],
        ["the action rail", ".mn-bubble-tools"],
    ];

    for (const [label, selector] of parts) {
        it(`drags the whole row starting from ${label}`, () => {
            const { container } = render(<NoteBubble {...makeProps()} />);
            const rowEl = container.querySelector(".mn-bubble-row") as HTMLElement;
            const bubbleEl = container.querySelector(".mn-bubble") as HTMLElement;
            const target = container.querySelector(selector) as HTMLElement;
            expect(target).toBeTruthy();
            fireEvent.pointerDown(target, { clientX: 100, clientY: 100, button: 0 });
            expect(rowEl.className).toContain("mn-bubble-row-dragging");
            fireEvent.pointerMove(window, { clientX: 180, clientY: 140 });
            expect(rowEl.style.transform).toMatch(/^translate3d\(80px, 40px, 0(?:px)?\)/);
            // The row is the moving element, not just the bubble text.
            expect(bubbleEl.style.transform).toBe("");
            fireEvent.pointerUp(window);
        });
    }
});

describe("NoteBubble auto-collapse", () => {
    const long = Array.from({ length: 9 }, (_, i) => `line ${i + 1}`).join("\n");

    it("starts expanded for fresh long notes and collapses after the delay", () => {
        const updatedAt = new Date(NOW_MS - 1000).toISOString();
        render(<NoteBubble {...makeProps({}, { content: long, updatedAt, tags: [] })} />);
        expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
        expect(screen.getByRole("button", { name: "Show less" })).toBeTruthy();
        const bubble = screen.getByRole("article", { name: "Note" });
        expect(bubble.className).not.toContain("mn-bubble-clamped");

        act(() => { vi.advanceTimersByTime(120_000); });
        expect(screen.getByRole("button", { name: "Show more" })).toBeTruthy();
        expect(bubble.className).toContain("mn-bubble-clamped");
        expect(bubble.querySelector(".mn-bubble-fade")).toBeTruthy();

        fireEvent.click(screen.getByRole("button", { name: "Show more" }));
        expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
        expect(bubble.className).not.toContain("mn-bubble-clamped");
        fireEvent.click(screen.getByRole("button", { name: "Show less" }));
        expect(bubble.className).toContain("mn-bubble-clamped");
    });

    it("starts collapsed when the note is already older than the collapse delay", () => {
        const updatedAt = new Date(NOW_MS - 600_000).toISOString();
        render(<NoteBubble {...makeProps({ collapseAfterSeconds: 120 }, { content: long, updatedAt, tags: [] })} />);
        expect(screen.getByRole("button", { name: "Show more" })).toBeTruthy();
        expect(screen.getByRole("article", { name: "Note" }).className).toContain("mn-bubble-clamped");
        fireEvent.click(screen.getByRole("button", { name: "Show more" }));
        expect(screen.getByRole("article", { name: "Note" }).className).not.toContain("mn-bubble-clamped");
    });

    it("never collapses short notes and shows no toggle", () => {
        const updatedAt = new Date(NOW_MS - 600_000).toISOString();
        render(<NoteBubble {...makeProps({}, { content: "short", updatedAt, tags: [] })} />);
        expect(screen.queryByRole("button", { name: /Show (more|less)/ })).toBeNull();
        expect(screen.getByRole("article", { name: "Note" }).className).not.toContain("mn-bubble-clamped");
    });

    it("never collapses while editing", () => {
        const updatedAt = new Date(NOW_MS - 600_000).toISOString();
        render(<NoteBubble {...makeProps({ editing: true, editText: long }, { content: long, updatedAt, tags: [] })} />);
        expect(screen.queryByRole("button", { name: /Show (more|less)/ })).toBeNull();
    });

    it("resets the manual toggle when content changes", () => {
        const updatedAt = new Date(NOW_MS - 1000).toISOString();
        const note = makeNote({ content: long, updatedAt, tags: [] });
        const { rerender } = render(<NoteBubble {...makeProps({}, { content: note.content, updatedAt: note.updatedAt, tags: [] })} />);
        fireEvent.click(screen.getByRole("button", { name: "Show less" }));
        expect(screen.getByRole("button", { name: "Show more" })).toBeTruthy();
        const edited = long + "\nline 10";
        rerender(<NoteBubble {...makeProps({}, { content: edited, updatedAt: new Date(NOW_MS).toISOString(), tags: [] })} />);
        expect(screen.getByRole("button", { name: "Show less" })).toBeTruthy();
        expect(screen.getByRole("article", { name: "Note" }).className).not.toContain("mn-bubble-clamped");
    });

    it("respects collapseAfterSeconds of 0 (immediately collapsed)", () => {
        const updatedAt = new Date(NOW_MS).toISOString();
        render(<NoteBubble {...makeProps({ collapseAfterSeconds: 0 }, { content: long, updatedAt, tags: [] })} />);
        expect(screen.getByRole("button", { name: "Show more" })).toBeTruthy();
    });

    it("handles an invalid updatedAt by collapsing", () => {
        render(<NoteBubble {...makeProps({}, { content: long, updatedAt: "garbage", tags: [] })} />);
        expect(screen.getByRole("button", { name: "Show more" })).toBeTruthy();
    });
});

describe("Discord message grouping and native menus", () => {
    it("renders a continuation note as Discord's compact grouped message", () => {
        const createdAt = new Date(NOW_MS - 3000).toISOString();
        const { container } = render(<NoteBubble {...makeProps({ groupStart: false }, { createdAt })} />);
        const row = container.querySelector(".mn-bubble-row")!;
        expect(row.className).toContain("mn-bubble-row-compact");
        expect(row.getAttribute("data-grouped")).toBe("true");
        expect(container.querySelector(".mn-msg-compact-time")!.textContent).toMatch(/^\[\d{2}:\d{2}\]$/);
        // The full header markup stays for accessibility; CSS hides it in compact rows.
        expect(container.querySelector(".mn-msg-head")).toBeTruthy();
    });

    it("keeps a full header for group starts, pinned, edited, pending, and detached notes", () => {
        resetContextMenuForTests();
        const createdAt = new Date(NOW_MS - 3000).toISOString();
        const cases: Array<[Partial<NoteBubbleProps>, Partial<Note>]> = [
            [{ groupStart: true }, { createdAt }],
            [{ groupStart: false }, { createdAt, pinned: true }],
            [{ groupStart: false }, { createdAt, updatedAt: new Date(NOW_MS).toISOString() }],
            [{ groupStart: false }, { createdAt, syncState: "pending" }],
            [{ groupStart: false, floatPos: { x: 10, y: 20 } }, { createdAt }],
        ];
        for (const [props, note] of cases) {
            const { container, unmount } = render(<NoteBubble {...makeProps(props, note)} />);
            const row = container.querySelector(".mn-bubble-row")!;
            expect(row.className).not.toContain("mn-bubble-row-compact");
            expect(row.getAttribute("data-grouped")).toBe("false");
            expect(container.querySelector(".mn-msg-compact-time")).toBeNull();
            unmount();
        }
    });

    it("opens Discord's native context menu on right-click and wires each action", () => {
        resetContextMenuForTests();
        const onEditStart = vi.fn();
        const onTogglePin = vi.fn();
        const onCopy = vi.fn();
        const onDeleteAsk = vi.fn();
        const { container } = render(<NoteBubble {...makeProps({ onEditStart, onTogglePin, onCopy, onDeleteAsk })} />);
        fireEvent.contextMenu(container.querySelector(".mn-bubble-row")!);
        const menu = getLastContextMenu();
        expect(menu).toBeTruthy();
        expect(menu!.closed).toBe(false);
        const menuView = render(menu!.render);
        expect(menuView.getByRole("menu").getAttribute("data-nav-id")).toBe("memos-notes-note-context");
        fireEvent.click(menuView.getByRole("menuitem", { name: "Edit Note" }));
        expect(onEditStart).toHaveBeenCalledTimes(1);
        fireEvent.click(menuView.getByRole("menuitem", { name: "Pin Note" }));
        expect(onTogglePin).toHaveBeenCalledTimes(1);
        fireEvent.click(menuView.getByRole("menuitem", { name: "Copy Note Text" }));
        expect(onCopy).toHaveBeenCalledTimes(1);
        const del = menuView.getByRole("menuitem", { name: "Delete Note" });
        expect(del.getAttribute("data-color")).toBe("danger");
        fireEvent.click(del);
        expect(onDeleteAsk).toHaveBeenCalledTimes(1);
        expect(menuView.queryByRole("menuitem", { name: "Put Back in Conversation" })).toBeNull();
    });

    it("offers Put Back in Conversation for detached notes and ignores right-clicks while editing", () => {
        resetContextMenuForTests();
        const onReleasePosition = vi.fn();
        const { container, unmount } = render(
            <NoteBubble {...makeProps({ floatPos: { x: 5, y: 5 }, onReleasePosition }, { pinned: true })} />,
        );
        fireEvent.contextMenu(container.querySelector(".mn-bubble-row")!);
        const menu = getLastContextMenu()!;
        const menuView = render(menu.render);
        expect(menuView.getByRole("menuitem", { name: "Unpin Note" })).toBeTruthy();
        fireEvent.click(menuView.getByRole("menuitem", { name: "Put Back in Conversation" }));
        expect(onReleasePosition).toHaveBeenCalledTimes(1);
        unmount();

        resetContextMenuForTests();
        const editing = render(<NoteBubble {...makeProps({ editing: true, editText: "hello" })} />);
        fireEvent.contextMenu(editing.container.querySelector(".mn-bubble-row")!);
        expect(getLastContextMenu()).toBeNull();
    });
});
