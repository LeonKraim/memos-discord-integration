// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MemosChatView, {
    clampNotePosition,
    DRAG_DETACH_THRESHOLD,
    resetViewDraftForTests,
} from "../../src/userplugins/memosNotes/ui/MemosChatView.tsx";
import type { Note } from "../../src/userplugins/memosNotes/types.ts";
import { NOTE_GAP, rectsOverlap } from "../../src/userplugins/memosNotes/layout.ts";
import { makeFakeCore, type FakeCoreOptions } from "../helpers/fake-client.ts";

async function loaded(opts: FakeCoreOptions = {}) {
    const core = makeFakeCore(opts);
    const onClose = vi.fn();
    const utils = render(<MemosChatView client={core.client} onClose={onClose} pollMs={0} />);
    const { container } = utils;
    await screen.findByLabelText("New note");
    // Wait until the initial fetch has rendered every note and its layout
    // effects have settled, so tests can install synthetic layout numbers
    // without racing the load effect (which would re-clamp floating notes).
    const expected = opts.notes?.length ?? 0;
    await waitFor(() => {
        expect(container.querySelectorAll(".mn-bubble-row")).toHaveLength(expected);
    });
    await act(async () => {});
    return { core, onClose, ...utils };
}

function rowIds(container: HTMLElement): Array<string | null> {
    return [...container.querySelectorAll(".mn-bubble-row")].map(r => r.getAttribute("data-note-id"));
}

function row(container: HTMLElement, id: string): HTMLElement {
    return container.querySelector(`.mn-bubble-row[data-note-id="${id}"]`) as HTMLElement;
}

function bubble(container: HTMLElement, id: string): HTMLElement {
    return row(container, id).querySelector(".mn-bubble") as HTMLElement;
}

function threeNotes(): FakeCoreOptions {
    return {
        notes: [
            { id: "a", content: "first", createdAt: "2026-12-24T10:00:00.000Z" },
            { id: "b", content: "second", createdAt: "2026-12-24T10:01:00.000Z" },
            { id: "c", content: "third", createdAt: "2026-12-24T10:02:00.000Z" },
        ] as Array<Partial<Note> & { content: string; id: string }>,
    };
}

/** Give a row and the scroll content deterministic layout numbers (jsdom has no layout). */
function mockLayout(container: HTMLElement, id: string, box: { left: number; top: number; w: number; h: number }, inner?: { w: number; scrollH: number; clientH: number }) {
    const el = row(container, id);
    Object.defineProperty(el, "offsetLeft", { configurable: true, value: box.left });
    Object.defineProperty(el, "offsetTop", { configurable: true, value: box.top });
    Object.defineProperty(el, "offsetWidth", { configurable: true, value: box.w });
    Object.defineProperty(el, "offsetHeight", { configurable: true, value: box.h });
    if (inner) {
        const innerEl = container.querySelector(".mn-scroll-inner") as HTMLElement;
        Object.defineProperty(innerEl, "clientWidth", { configurable: true, value: inner.w });
        Object.defineProperty(innerEl, "scrollHeight", { configurable: true, value: inner.scrollH });
        const scroller = container.querySelector(".mn-scroll") as HTMLElement;
        Object.defineProperty(scroller, "clientHeight", { configurable: true, value: inner.clientH });
    }
}

async function drag(container: HTMLElement, id: string, from: { x: number; y: number }, by: { x: number; y: number }) {
    fireEvent.pointerDown(bubble(container, id), { clientX: from.x, clientY: from.y, button: 0 });
    fireEvent.pointerMove(window, { clientX: from.x + by.x, clientY: from.y + by.y });
    await act(async () => {
        fireEvent.pointerUp(window);
    });
}

beforeEach(() => {
    resetViewDraftForTests();
});

afterEach(() => {
    cleanup();
});

describe("free positioning of notes", () => {
    it("detaches a note from the flow and pins it where it was dropped", async () => {
        const { container, core } = await loaded(threeNotes());
        expect(rowIds(container)).toEqual(["a", "b", "c"]);
        mockLayout(container, "c", { left: 16, top: 220, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });

        // Move +320 right and -200 up from its natural place.
        await drag(container, "c", { x: 100, y: 500 }, { x: 320, y: -200 });

        const c = row(container, "c");
        expect(c.className).toContain("mn-bubble-row-floating");
        expect(c.getAttribute("data-floating")).toBe("true");
        expect(c.style.left).toBe("336px");
        expect(c.style.top).toBe("20px");
        expect(c.closest(".mn-float-notes")).not.toBeNull();
        // The remaining flow rows stay in the timeline.
        expect(rowIds(container)).toEqual(["a", "b", "c"]);
        expect(row(container, "a").closest(".mn-float-notes")).toBeNull();
        expect(row(container, "b").closest(".mn-float-notes")).toBeNull();
        // Persisted through the core, not browser storage.
        expect(core.callsOf("saveNotePositions")).toEqual([{ positions: { c: { x: 336, y: 20 } } }]);
        expect(core.positions).toEqual({ c: { x: 336, y: 20 } });
        expect(core.callsOf("updateNote")).toEqual([]);
    });

    it("clamps drops to the visible conversation area in both axes", async () => {
        const { container, core } = await loaded(threeNotes());
        mockLayout(container, "b", { left: 16, top: 70, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });

        await drag(container, "b", { x: 100, y: 200 }, { x: 5000, y: 5000 });
        expect(row(container, "b").style.left).toBe("492px"); // 800 - 300 - 8
        expect(row(container, "b").style.top).toBe("532px"); // visible 600 - 60 - 8

        await drag(container, "b", { x: 400, y: 400 }, { x: -9000, y: -9000 });
        expect(row(container, "b").style.left).toBe("8px");
        expect(row(container, "b").style.top).toBe("8px");
        expect(core.positions.b).toEqual({ x: 8, y: 8 });
    });

    it("clamps drops to the visible viewport when the conversation is scrolled", async () => {
        const { container, core } = await loaded(threeNotes());
        mockLayout(container, "b", { left: 16, top: 70, w: 300, h: 60 }, { w: 800, scrollH: 1400, clientH: 600 });
        // Flush the initial-effects pass (note-arrival auto-scroll can touch
        // scrollTop while jsdom reports scrollHeight 0) before setting it.
        await act(async () => {});
        const scroller = container.querySelector(".mn-scroll") as HTMLElement;
        scroller.scrollTop = 300;

        // Too far up lands below the scrolled-off area + padding.
        await drag(container, "b", { x: 100, y: 200 }, { x: 0, y: -5000 });
        expect(row(container, "b").style.top).toBe("308px"); // 300 + 8
        expect(core.positions.b).toEqual({ x: 16, y: 308 });

        // The row is re-mounted in the floating layer; give it layout numbers again.
        mockLayout(container, "b", { left: 0, top: 0, w: 300, h: 60 });
        // Too far down lands above the visible bottom edge - padding.
        await drag(container, "b", { x: 100, y: 200 }, { x: 0, y: 5000 });
        expect(row(container, "b").style.top).toBe("832px"); // 900 - 60 - 8
        expect(core.positions.b).toEqual({ x: 16, y: 832 });
    });

    it("keeps the dragged bubble inside the visible area while the pointer moves", async () => {
        const { container, core } = await loaded(threeNotes());
        mockLayout(container, "a", { left: 16, top: 20, w: 300, h: 60 }, { w: 800, scrollH: 1400, clientH: 600 });

        fireEvent.pointerDown(bubble(container, "a"), { clientX: 100, clientY: 100, button: 0 });
        fireEvent.pointerMove(window, { clientX: 5000, clientY: 5000 });
        // Base (16,20) clamped to x 492, y 532 => offset (476, 512).
        const transform = row(container, "a").style.transform;
        expect(transform).toContain("translate3d(476px, 512px, 0px)");

        fireEvent.pointerMove(window, { clientX: -5000, clientY: -5000 });
        const back = row(container, "a").style.transform;
        expect(back).toContain("translate3d(-8px, -12px, 0px)");

        await act(async () => {
            fireEvent.pointerUp(window);
        });
        // Dropped at the far top-left: clamped to the 8px padding corner.
        expect(core.positions.a).toEqual({ x: 8, y: 8 });
        expect(row(container, "a").style.left).toBe("8px");
        expect(row(container, "a").style.top).toBe("8px");
    });

    it("leaves floating notes stationary when the window resizes", async () => {
        const { container, core } = await loaded({
            ...threeNotes(),
            positions: { b: { x: 700, y: 900 } },
        });
        // Window is small: inner 800x1200, visible height 400.
        mockLayout(container, "b", { left: 0, top: 0, w: 300, h: 60 }, { w: 800, scrollH: 1200, clientH: 400 });
        await act(async () => {
            window.dispatchEvent(new Event("resize"));
            await Promise.resolve();
        });
        // Saved placement is in content coordinates and is not rewritten by
        // screen size or aspect ratio changes.
        expect(core.positions.b).toEqual({ x: 700, y: 900 });
        expect(core.callsOf("saveNotePositions")).toEqual([]);
        expect(row(container, "b").style.left).toBe("700px");
        expect(row(container, "b").style.top).toBe("900px");
    });

    it("leaves floating notes stationary when the member list toggles", async () => {
        const { container, core } = await loaded({
            ...threeNotes(),
            positions: { b: { x: 600, y: 20 } },
        });
        // Sidebar open: narrower conversation, note starts partially off-screen.
        mockLayout(container, "b", { left: 0, top: 0, w: 300, h: 60 }, { w: 600, scrollH: 600, clientH: 600 });
        const toggle = container.querySelector('button[aria-label="Hide Member List"]') as HTMLElement;
        await act(async () => {
            fireEvent.click(toggle);
        });
        expect(core.positions.b).toEqual({ x: 600, y: 20 });
        expect(row(container, "b").style.left).toBe("600px");
    });

    it("does not rearrange other bubbles when a bubble is moved after a resize", async () => {
        const { container, core } = await loaded({
            notes: [
                { id: "a", content: "first", createdAt: "2026-12-24T10:00:00.000Z" },
                { id: "b", content: "second", createdAt: "2026-12-24T10:01:00.000Z" },
                { id: "c", content: "third", createdAt: "2026-12-24T10:02:00.000Z" },
            ] as Array<Partial<Note> & { content: string; id: string }>,
            positions: {
                b: { x: 520, y: 80 },
                c: { x: 520, y: 260 },
            },
        });
        // Resize to a much smaller window; stored placements stay untouched.
        mockLayout(container, "a", { left: 16, top: 20, w: 300, h: 60 }, { w: 700, scrollH: 900, clientH: 420 });
        mockLayout(container, "b", { left: 0, top: 0, w: 300, h: 60 });
        mockLayout(container, "c", { left: 0, top: 0, w: 300, h: 60 });
        await act(async () => {
            window.dispatchEvent(new Event("resize"));
            await Promise.resolve();
        });
        expect(core.positions).toEqual({ b: { x: 520, y: 80 }, c: { x: 520, y: 260 } });
        expect(core.callsOf("saveNotePositions")).toEqual([]);

        // Now move the timeline note somewhere clear of both floating notes.
        await drag(container, "a", { x: 100, y: 100 }, { x: 80, y: 120 });
        expect(core.positions).toEqual({
            a: { x: 96, y: 140 },
            b: { x: 520, y: 80 },
            c: { x: 520, y: 260 },
        });
        expect(row(container, "b").style.left).toBe("520px");
        expect(row(container, "b").style.top).toBe("80px");
        expect(row(container, "c").style.left).toBe("520px");
        expect(row(container, "c").style.top).toBe("260px");
    });

    it("moves an already floating note relative to its saved position", async () => {
        const { container, core } = await loaded({ ...threeNotes(), positions: { b: { x: 200, y: 40 } } });
        mockLayout(container, "b", { left: 0, top: 0, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });

        await drag(container, "b", { x: 250, y: 100 }, { x: -120, y: 130 });
        expect(core.positions.b).toEqual({ x: 80, y: 170 });
        expect(row(container, "b").style.left).toBe("80px");
        expect(row(container, "b").style.top).toBe("170px");
        // Still exactly one save per drop; never re-added to the flow.
        expect(core.callsOf("saveNotePositions")).toHaveLength(1);
        expect(row(container, "b").closest(".mn-float-notes")).not.toBeNull();
    });

    it("restores saved positions when the view is reopened", async () => {
        const first = await loaded(threeNotes());
        mockLayout(first.container, "a", { left: 16, top: 20, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });
        await drag(first.container, "a", { x: 100, y: 100 }, { x: 300, y: 150 });
        expect(first.core.positions).toEqual({ a: { x: 316, y: 170 } });
        first.unmount();

        // A fresh view over the same core state loads the saved spot.
        const second = render(<MemosChatView client={first.core.client} onClose={vi.fn()} pollMs={0} />);
        await screen.findByLabelText("New note");
        const a = second.container.querySelector('.mn-bubble-row[data-note-id="a"]') as HTMLElement;
        expect(a.className).toContain("mn-bubble-row-floating");
        expect(a.style.left).toBe("316px");
        expect(a.style.top).toBe("170px");
        expect(second.container.querySelectorAll(".mn-float-notes .mn-bubble-row")).toHaveLength(1);
        // Loading itself does not write.
        expect(first.core.callsOf("saveNotePositions")).toHaveLength(1);
    });

    it("treats tiny pointer jitter as a click and leaves the note in the flow", async () => {
        const { container, core } = await loaded(threeNotes());
        mockLayout(container, "b", { left: 16, top: 70, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });
        const tiny = DRAG_DETACH_THRESHOLD - 1;
        await drag(container, "b", { x: 100, y: 100 }, { x: tiny, y: 0 });
        expect(row(container, "b").className).not.toContain("mn-bubble-row-floating");
        expect(row(container, "b").style.left).toBe("");
        expect(core.callsOf("saveNotePositions")).toEqual([]);
        expect(core.callsOf("getNotePositions")).toHaveLength(1);
        expect(rowIds(container)).toEqual(["a", "b", "c"]);
    });

    it("puts a floating note back into the conversation", async () => {
        const { container, core } = await loaded({ ...threeNotes(), positions: { b: { x: 200, y: 40 } } });
        const b = row(container, "b");
        expect(b.className).toContain("mn-bubble-row-floating");
        const release = b.querySelector('button[aria-label="Put back in conversation"]') as HTMLElement;
        expect(release).toBeTruthy();

        await act(async () => {
            fireEvent.click(release);
        });
        expect(row(container, "b").className).not.toContain("mn-bubble-row-floating");
        expect(row(container, "b").style.left).toBe("");
        expect(row(container, "b").closest(".mn-float-notes")).toBeNull();
        expect(core.positions).toEqual({});
        expect(core.callsOf("saveNotePositions")).toEqual([{ positions: {} }]);
        const sectionIds = [...container.querySelectorAll(".mn-section .mn-bubble-row")].map(r => r.getAttribute("data-note-id"));
        expect(sectionIds).toEqual(["a", "b", "c"]);
        expect(container.querySelector(".mn-float-notes")).toBeNull();
    });

    it("keeps pin state unchanged when a pinned note is detached", async () => {
        const { container, core } = await loaded({
            notes: [
                { id: "p1", content: "pinned one", pinned: true, createdAt: "2026-12-24T10:00:00.000Z" },
                { id: "c1", content: "plain one", createdAt: "2026-12-24T10:01:00.000Z" },
            ] as Array<Partial<Note> & { content: string; id: string }>,
        });
        mockLayout(container, "p1", { left: 16, top: 40, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });
        await drag(container, "p1", { x: 100, y: 80 }, { x: 250, y: 260 });
        expect(row(container, "p1").getAttribute("data-pinned")).toBe("true");
        expect(row(container, "p1").getAttribute("data-floating")).toBe("true");
        expect(core.callsOf("updateNote")).toEqual([]);
        expect(core.positions.p1).toEqual({ x: 266, y: 300 });
    });

    it("reports a failed position save without losing the local placement", async () => {
        const { container, core } = await loaded(threeNotes());
        core.failNext("saveNotePositions", { code: "internal", message: "disk full" });
        mockLayout(container, "c", { left: 16, top: 220, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });
        await drag(container, "c", { x: 100, y: 500 }, { x: 100, y: -100 });
        await act(async () => {
            await Promise.resolve();
        });
        expect(row(container, "c").style.left).toBe("116px");
        expect(screen.getByText(/Couldn't save note layout: disk full/)).toBeTruthy();
    });
});

describe("clampNotePosition", () => {
    it("rounds and clamps when content size is known", () => {
        expect(clampNotePosition({ x: 10.6, y: 20.4 }, { rowW: 100, rowH: 50, contentW: 400, contentH: 300 }))
            .toEqual({ x: 11, y: 20 });
        expect(clampNotePosition({ x: -50, y: 999 }, { rowW: 100, rowH: 50, contentW: 400, contentH: 300 }))
            .toEqual({ x: 8, y: 242 });
    });

    it("leaves coordinates unclamped when layout size is zero", () => {
        expect(clampNotePosition({ x: 123.4, y: -56.7 }, { rowW: 0, rowH: 0, contentW: 0, contentH: 0 }))
            .toEqual({ x: 123, y: -57 });
    });
});

describe("notes never overlap", () => {
    it("pushes a floating note away when another note is dropped on top of it", async () => {
        const { container, core } = await loaded({
            notes: [
                { id: "a", content: "first", createdAt: "2026-12-24T10:00:00.000Z" },
                { id: "b", content: "second", createdAt: "2026-12-24T10:01:00.000Z" },
            ] as Array<Partial<Note> & { content: string; id: string }>,
            positions: { b: { x: 200, y: 100 } },
        });
        // b floats at 200,100 (300x60); a sits in the flow at 16,20 (300x60).
        mockLayout(container, "a", { left: 16, top: 20, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });
        mockLayout(container, "b", { left: 0, top: 0, w: 300, h: 60 });

        // Drag a by exactly (+184, +80) so its rect lands on b's rect.
        await drag(container, "a", { x: 100, y: 100 }, { x: 184, y: 80 });

        expect(core.positions.a).toEqual({ x: 200, y: 100 });
        // b was pushed straight down, clear of a's padded push zone (20px).
        expect(core.positions.b).toEqual({ x: 200, y: 180 });
        expect(row(container, "b").style.top).toBe("180px");
        // One save for the whole drop, containing both moved notes.
        expect(core.callsOf("saveNotePositions")).toEqual([
            { positions: { a: { x: 200, y: 100 }, b: { x: 200, y: 180 } } },
        ]);
    });

    it("does not push or preview an unrelated stack of overlapping notes", async () => {
        const { container, core } = await loaded({
            notes: [
                { id: "a", content: "first", createdAt: "2026-12-24T10:00:00.000Z" },
                { id: "b", content: "second", createdAt: "2026-12-24T10:01:00.000Z" },
                { id: "c", content: "third", createdAt: "2026-12-24T10:02:00.000Z" },
                { id: "d", content: "fourth", createdAt: "2026-12-24T10:03:00.000Z" },
            ] as Array<Partial<Note> & { content: string; id: string }>,
            positions: {
                b: { x: 200, y: 100 },
                c: { x: 500, y: 400 },
                d: { x: 500, y: 400 },
            },
        });
        mockLayout(container, "a", { left: 16, top: 20, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });
        for (const id of ["b", "c", "d"]) {
            mockLayout(container, id, { left: 0, top: 0, w: 300, h: 60 });
        }

        fireEvent.pointerDown(bubble(container, "a"), { clientX: 100, clientY: 100, button: 0 });
        fireEvent.pointerMove(window, { clientX: 284, clientY: 180 });
        expect(row(container, "b").getAttribute("data-preview-pushed")).toBe("true");
        expect(row(container, "c").getAttribute("data-preview-pushed")).toBe("false");
        expect(row(container, "d").getAttribute("data-preview-pushed")).toBe("false");
        expect(row(container, "c").style.transform).toBe("");
        expect(row(container, "d").style.transform).toBe("");

        await act(async () => {
            fireEvent.pointerUp(window);
        });
        expect(core.positions.b).toEqual({ x: 200, y: 180 });
        expect(core.positions.c).toEqual({ x: 500, y: 400 });
        expect(core.positions.d).toEqual({ x: 500, y: 400 });
    });

    it("only fake-moves notes during the drag and commits them when the note is placed down", async () => {
        const { container, core } = await loaded({
            notes: [
                { id: "a", content: "first", createdAt: "2026-12-24T10:00:00.000Z" },
                { id: "b", content: "second", createdAt: "2026-12-24T10:01:00.000Z" },
            ] as Array<Partial<Note> & { content: string; id: string }>,
            positions: { b: { x: 200, y: 100 } },
        });
        mockLayout(container, "a", { left: 16, top: 20, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });
        mockLayout(container, "b", { left: 0, top: 0, w: 300, h: 60 });

        fireEvent.pointerDown(bubble(container, "a"), { clientX: 100, clientY: 100, button: 0 });
        fireEvent.pointerMove(window, { clientX: 284, clientY: 180 });
        // Still dragging: b only previews the push. It has not actually moved.
        expect(row(container, "b").getAttribute("data-preview-pushed")).toBe("true");
        expect(row(container, "b").style.transform).toBe("translate3d(0px, 80px, 0px)");
        expect(row(container, "b").style.top).toBe("100px");
        expect(core.positions.b).toEqual({ x: 200, y: 100 });
        expect(core.callsOf("saveNotePositions")).toHaveLength(0);

        await act(async () => {
            fireEvent.pointerUp(window);
        });
        // Placing the note down commits the push.
        expect(core.positions.a).toEqual({ x: 200, y: 100 });
        expect(core.positions.b).toEqual({ x: 200, y: 180 });
        expect(row(container, "b").style.top).toBe("180px");
        expect(row(container, "b").style.transform).toBe("");
        expect(row(container, "b").getAttribute("data-preview-pushed")).toBe("false");
        expect(core.callsOf("saveNotePositions")).toHaveLength(1);
    });

    it("drops the fake move and leaves every note in place when a drag is cancelled", async () => {
        const { container, core } = await loaded({
            notes: [
                { id: "a", content: "first", createdAt: "2026-12-24T10:00:00.000Z" },
                { id: "b", content: "second", createdAt: "2026-12-24T10:01:00.000Z" },
            ] as Array<Partial<Note> & { content: string; id: string }>,
            positions: { b: { x: 200, y: 100 } },
        });
        mockLayout(container, "a", { left: 16, top: 20, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });
        mockLayout(container, "b", { left: 0, top: 0, w: 300, h: 60 });

        fireEvent.pointerDown(bubble(container, "a"), { clientX: 100, clientY: 100, button: 0 });
        fireEvent.pointerMove(window, { clientX: 284, clientY: 180 });
        expect(row(container, "b").getAttribute("data-preview-pushed")).toBe("true");
        await act(async () => {
            fireEvent.pointerCancel(window);
        });
        expect(row(container, "b").getAttribute("data-preview-pushed")).toBe("false");
        expect(row(container, "b").style.transform).toBe("");
        expect(row(container, "b").style.top).toBe("100px");
        expect(core.positions).toEqual({ b: { x: 200, y: 100 } });
        expect(core.callsOf("saveNotePositions")).toHaveLength(0);
    });

    it("uses the whole note rect plus 20px padding as the push zone", async () => {
        const { container, core } = await loaded({
            notes: [
                { id: "a", content: "first", createdAt: "2026-12-24T10:00:00.000Z" },
                { id: "b", content: "second", createdAt: "2026-12-24T10:01:00.000Z" },
            ] as Array<Partial<Note> & { content: string; id: string }>,
            positions: { b: { x: 320, y: 100 } },
        });
        // a's rect ends at x=316; b starts at 320: only 4px away, inside the
        // 20px padded zone, so b gets pushed right even though the rects do
        // not overlap.
        mockLayout(container, "a", { left: 16, top: 100, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });
        mockLayout(container, "b", { left: 0, top: 0, w: 300, h: 60 });
        fireEvent.pointerDown(bubble(container, "a"), { clientX: 100, clientY: 100, button: 0 });
        fireEvent.pointerMove(window, { clientX: 150, clientY: 100 });
        expect(row(container, "b").getAttribute("data-preview-pushed")).toBe("true");
        expect(row(container, "b").style.transform).toBe("translate3d(66px, 0px, 0px)");
        await act(async () => {
            fireEvent.pointerUp(window);
        });
        // a lands at 16+50=66; b must clear 66+300+20=386.
        expect(core.positions.a).toEqual({ x: 66, y: 100 });
        expect(core.positions.b).toEqual({ x: 386, y: 100 });
    });

    it("keeps a floating note exactly where it was placed when the layout changes or notes arrive", async () => {
        const { container, core } = await loaded({
            notes: [
                { id: "a", content: "first", createdAt: "2026-12-24T10:00:00.000Z" },
                { id: "b", content: "second", createdAt: "2026-12-24T10:01:00.000Z" },
            ] as Array<Partial<Note> & { content: string; id: string }>,
            positions: { b: { x: 16, y: 20 } },
        });
        mockLayout(container, "a", { left: 16, top: 20, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });
        mockLayout(container, "b", { left: 0, top: 0, w: 300, h: 60 });
        // A resize/reflow pass must not move detached notes.
        await act(async () => {
            window.dispatchEvent(new Event("resize"));
            await Promise.resolve();
        });
        await act(async () => {
            await new Promise(resolve => setTimeout(resolve, 30));
        });
        expect(core.positions.b).toEqual({ x: 16, y: 20 });
        expect(core.callsOf("saveNotePositions")).toEqual([]);
        expect(row(container, "b").style.left).toBe("16px");
        expect(row(container, "b").style.top).toBe("20px");
    });

    it("spawns a new note floating below the lowest rendered note instead of overlapping", async () => {
        const { container, core } = await loaded(threeNotes());
        mockLayout(container, "a", { left: 16, top: 20, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });
        mockLayout(container, "b", { left: 16, top: 90, w: 300, h: 60 });
        mockLayout(container, "c", { left: 16, top: 220, w: 300, h: 60 });
        await drag(container, "c", { x: 100, y: 500 }, { x: 320, y: -200 });
        expect(row(container, "c").getAttribute("data-floating")).toBe("true");
        expect(row(container, "c").style.left).toBe("336px");
        expect(row(container, "c").style.top).toBe("20px");

        fireEvent.change(screen.getByLabelText("New note"), { target: { value: "fourth note" } });
        await act(async () => {
            fireEvent.keyDown(screen.getByLabelText("New note"), { key: "Enter" });
        });

        await waitFor(() => expect(container.textContent).toContain("fourth note"));
        const newRow = [...container.querySelectorAll(".mn-float-notes .mn-bubble-row")].find(r => r.textContent?.includes("fourth note")) as HTMLElement;
        expect(newRow).toBeTruthy();
        expect(newRow.getAttribute("data-floating")).toBe("true");
        expect(newRow.closest(".mn-float-notes")).not.toBeNull();
        expect(newRow.closest(".mn-section")).toBeNull();
        // Lowest rendered note is b (bottom 150): the new note starts just below it.
        expect(newRow.style.left).toBe("16px");
        expect(newRow.style.top).toBe("160px");
        const newId = newRow.getAttribute("data-note-id")!;
        expect(newId).toBeTruthy();

        const rendered = [
            { x: 16, y: 20, w: 300, h: 60 },
            { x: 16, y: 90, w: 300, h: 60 },
            { x: 336, y: 20, w: 300, h: 60 },
        ];
        const spawned = { x: 16, y: 160, w: 300, h: 60 };
        for (const existing of rendered) {
            expect(rectsOverlap(spawned, existing, NOTE_GAP)).toBe(false);
        }
        expect(spawned.y).toBe(Math.max(...rendered.map(r => r.y + r.h)) + NOTE_GAP);

        // Timeline keeps its flow; only c and the new note float.
        const sectionIds = [...container.querySelectorAll(".mn-section .mn-bubble-row")].map(r => r.getAttribute("data-note-id"));
        expect(sectionIds).toEqual(["a", "b"]);
        const floats = [...container.querySelectorAll(".mn-float-notes .mn-bubble-row")].map(r => r.getAttribute("data-note-id"));
        expect(floats).toEqual(["c", newId]);
        await waitFor(() => expect(core.positions).toEqual({
            c: { x: 336, y: 20 },
            [newId]: { x: 16, y: 160 },
        }));
        expect(core.callsOf("saveNotePositions").at(-1)).toEqual({
            positions: { c: { x: 336, y: 20 }, [newId]: { x: 16, y: 160 } },
        });
        expect(core.callsOf("createNote")).toHaveLength(1);
        expect(core.callsOf("updateNote")).toEqual([]);
    });

    it("spawns below the lowest floating note when it extends past the timeline", async () => {
        const { container, core } = await loaded({
            notes: threeNotes().notes,
            positions: { b: { x: 336, y: 320 } },
        });
        mockLayout(container, "a", { left: 16, top: 20, w: 300, h: 60 }, { w: 800, scrollH: 1400, clientH: 600 });
        mockLayout(container, "c", { left: 16, top: 90, w: 300, h: 60 });
        mockLayout(container, "b", { left: 0, top: 0, w: 300, h: 80 });

        fireEvent.change(screen.getByLabelText("New note"), { target: { value: "after floating" } });
        await act(async () => {
            fireEvent.keyDown(screen.getByLabelText("New note"), { key: "Enter" });
        });
        await waitFor(() => expect(container.textContent).toContain("after floating"));
        const newRow = [...container.querySelectorAll(".mn-float-notes .mn-bubble-row")].find(r => r.textContent?.includes("after floating")) as HTMLElement;
        expect(newRow).toBeTruthy();
        // b floats at y 320 with height 80 -> bottom 400 -> new note at 410.
        expect(newRow.style.left).toBe("16px");
        expect(newRow.style.top).toBe("410px");
        const newId = newRow.getAttribute("data-note-id")!;
        await waitFor(() => expect(core.positions).toEqual({
            b: { x: 336, y: 320 },
            [newId]: { x: 16, y: 410 },
        }));
        const sectionIds = [...container.querySelectorAll(".mn-section .mn-bubble-row")].map(r => r.getAttribute("data-note-id"));
        expect(sectionIds).toEqual(["a", "c"]);
    });

    it("keeps appending new notes to the vertical flow when nothing is floating", async () => {
        const { container, core } = await loaded(threeNotes());
        mockLayout(container, "a", { left: 16, top: 20, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });
        mockLayout(container, "b", { left: 16, top: 90, w: 300, h: 60 });
        mockLayout(container, "c", { left: 16, top: 160, w: 300, h: 60 });

        fireEvent.change(screen.getByLabelText("New note"), { target: { value: "fourth note" } });
        await act(async () => {
            fireEvent.keyDown(screen.getByLabelText("New note"), { key: "Enter" });
        });
        await waitFor(() => expect(container.textContent).toContain("fourth note"));
        const newRow = [...container.querySelectorAll(".mn-section .mn-bubble-row")].find(r => r.textContent?.includes("fourth note")) as HTMLElement;
        expect(newRow).toBeTruthy();
        expect(newRow.getAttribute("data-floating")).toBe("false");
        expect(newRow.style.left).toBe("");
        expect(newRow.style.top).toBe("");
        const sectionIds = [...container.querySelectorAll(".mn-section .mn-bubble-row")].map(r => r.getAttribute("data-note-id"));
        expect(sectionIds.slice(0, 3)).toEqual(["a", "b", "c"]);
        expect(sectionIds).toHaveLength(4);
        expect(container.querySelector(".mn-float-notes")).toBeNull();
        expect(core.positions).toEqual({});
        expect(core.callsOf("saveNotePositions")).toEqual([]);
    });

    it("rolls back the spawn position when creating the note fails and retries cleanly", async () => {
        const { container, core } = await loaded(threeNotes());
        core.failNext("createNote", { code: "offline", message: "Not saved" });
        mockLayout(container, "a", { left: 16, top: 20, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });
        mockLayout(container, "b", { left: 16, top: 90, w: 300, h: 60 });
        mockLayout(container, "c", { left: 16, top: 220, w: 300, h: 60 });
        await drag(container, "c", { x: 100, y: 500 }, { x: 320, y: -200 });
        expect(core.positions).toEqual({ c: { x: 336, y: 20 } });
        const savesAfterDrag = core.callsOf("saveNotePositions").length;

        fireEvent.change(screen.getByLabelText("New note"), { target: { value: "fifth note" } });
        await act(async () => {
            fireEvent.keyDown(screen.getByLabelText("New note"), { key: "Enter" });
        });
        await waitFor(() => expect(container.querySelector(".mn-composer-error")?.textContent).toContain("Not saved"));
        // Nothing persisted or left floating from the failed optimistic note.
        expect([...container.querySelectorAll(".mn-bubble-row")].some(r => r.textContent?.includes("fifth note"))).toBe(false);
        expect((screen.getByLabelText("New note") as HTMLTextAreaElement).value).toBe("fifth note");
        const floats = [...container.querySelectorAll(".mn-float-notes .mn-bubble-row")].map(r => r.getAttribute("data-note-id"));
        expect(floats).toEqual(["c"]);
        expect(core.positions).toEqual({ c: { x: 336, y: 20 } });
        expect(core.callsOf("saveNotePositions")).toHaveLength(savesAfterDrag);
        expect(core.callsOf("createNote")).toHaveLength(1);
        expect([...core.notes.keys()]).toEqual(["a", "b", "c"]);

        // Retrying spawns again below b and saves the new position.
        await act(async () => {
            fireEvent.keyDown(screen.getByLabelText("New note"), { key: "Enter" });
        });
        await waitFor(() => expect(core.callsOf("createNote")).toHaveLength(2));
        const newRow = [...container.querySelectorAll(".mn-float-notes .mn-bubble-row")].find(r => r.textContent?.includes("fifth note")) as HTMLElement;
        await waitFor(() => expect(newRow).toBeTruthy());
        expect(newRow.style.left).toBe("16px");
        expect(newRow.style.top).toBe("160px");
        const newId = newRow.getAttribute("data-note-id")!;
        await waitFor(() => expect(core.positions).toEqual({
            c: { x: 336, y: 20 },
            [newId]: { x: 16, y: 160 },
        }));
        expect(core.callsOf("saveNotePositions").at(-1)).toEqual({
            positions: { c: { x: 336, y: 20 }, [newId]: { x: 16, y: 160 } },
        });
    });
});
