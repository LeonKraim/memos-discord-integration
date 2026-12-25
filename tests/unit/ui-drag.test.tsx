// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBubbleDrag } from "../../src/userplugins/memosNotes/useBubbleDrag.ts";

function Harness() {
    const { ref, dragging, onPointerDown } = useBubbleDrag();
    return (
        <div data-testid="outer">
            <div
                ref={ref}
                data-testid="bubble"
                data-dragging={dragging ? "yes" : "no"}
                onPointerDown={onPointerDown}
                style={{ display: "block" }}
            >
                <span data-testid="handle">drag me</span>
                <span data-testid="nodrag" data-no-drag>no drag</span>
                <button type="button" data-testid="btn">button</button>
                <a href="#x" data-testid="link" onClick={e => e.preventDefault()}>link</a>
                <input data-testid="input" readOnly value="x" />
            </div>
        </div>
    );
}

function setup() {
    const utils = render(<Harness />);
    return { ...utils, bubble: screen.getByTestId("bubble") as HTMLElement };
}

function drag(bubble: HTMLElement, from: [number, number], to: [number, number], ptr: typeof window = window) {
    fireEvent.pointerDown(bubble, { clientX: from[0], clientY: from[1], button: 0 });
    fireEvent.pointerMove(ptr, { clientX: to[0], clientY: to[1] });
    fireEvent.pointerUp(ptr);
}

beforeEach(() => {
    vi.useFakeTimers();
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("useBubbleDrag", () => {
    it("starts with no transform and not dragging", () => {
        const { bubble } = setup();
        expect(bubble.style.transform).toBe("");
        expect(bubble.getAttribute("data-dragging")).toBe("no");
    });

    it("moves the bubble with the pointer and tilts slightly", () => {
        const { bubble } = setup();
        fireEvent.pointerDown(bubble, { clientX: 100, clientY: 100, button: 0 });
        expect(bubble.getAttribute("data-dragging")).toBe("yes");
        fireEvent.pointerMove(window, { clientX: 160, clientY: 120 });
        const tr = (bubble.style.transform.match(/-?[\d.]+(?=px|deg|,|\))/g) ?? []).map(Number);
        expect(tr).toEqual([60, 20, 0, 1.2]);
        expect(bubble.style.transform).toMatch(/^translate3d\(.*\) rotate\(.*deg\)$/);
        expect(bubble.style.getPropertyValue("--mn-tilt").trim()).toBe("1.20deg");
        fireEvent.pointerMove(window, { clientX: 40, clientY: 90 });
        const tr2 = (bubble.style.transform.match(/-?[\d.]+(?=px|deg|,|\))/g) ?? []).map(Number);
        expect(tr2).toEqual([-60, -10, 0, -1.2]);
        expect(bubble.style.getPropertyValue("--mn-tilt").trim()).toBe("-1.20deg");
    });

    it("rubber-bands far drags and keeps tilt clamped within ±4deg", () => {
        const { bubble } = setup();
        fireEvent.pointerDown(bubble, { clientX: 500, clientY: 500, button: 0 });
        fireEvent.pointerMove(window, { clientX: 5000, clientY: 5000 });
        const m = /translate3d\((-?[\d.]+)px, (-?[\d.]+)px, 0(?:px)?\) rotate\((-?[\d.]+)deg\)/.exec(bubble.style.transform);
        expect(m).toBeTruthy();
        const x = Number(m![1]);
        const y = Number(m![2]);
        const rot = Number(m![3]);
        expect(x).toBeGreaterThan(0);
        expect(x).toBeLessThanOrEqual(176.01);
        expect(y).toBeCloseTo(x, 1);
        expect(Math.abs(rot)).toBeLessThanOrEqual(4);
        expect(Math.abs(rot)).toBeGreaterThan(0);
    });

    it("returns to rest and clears the transform after release", () => {
        const { bubble } = setup();
        fireEvent.pointerDown(bubble, { clientX: 100, clientY: 100, button: 0 });
        fireEvent.pointerMove(window, { clientX: 160, clientY: 130 });
        fireEvent.pointerMove(window, { clientX: 200, clientY: 160 }); // gives release momentum
        fireEvent.pointerUp(window);
        expect(bubble.getAttribute("data-dragging")).toBe("no");
        // Not reset instantly: momentum carries it, then the spring pulls it home.
        expect(bubble.style.transform).not.toBe("");
        act(() => { vi.advanceTimersByTime(6000); });
        expect(bubble.style.transform).toBe("");
        expect(bubble.style.getPropertyValue("--mn-tilt")).toBe("");
    });

    it("keeps the bubble still while dragging even if time passes", () => {
        const { bubble } = setup();
        fireEvent.pointerDown(bubble, { clientX: 0, clientY: 0, button: 0 });
        fireEvent.pointerMove(window, { clientX: 50, clientY: 30 });
        const t = bubble.style.transform;
        act(() => { vi.advanceTimersByTime(1000); });
        expect(bubble.style.transform).toBe(t);
        fireEvent.pointerUp(window);
        act(() => { vi.advanceTimersByTime(6000); });
        expect(bubble.style.transform).toBe("");
    });

    it("ignores non-left buttons", () => {
        const { bubble } = setup();
        fireEvent.pointerDown(bubble, { clientX: 100, clientY: 100, button: 2 });
        expect(bubble.getAttribute("data-dragging")).toBe("no");
        fireEvent.pointerMove(window, { clientX: 200, clientY: 200 });
        expect(bubble.style.transform).toBe("");
    });

    it("ignores drags starting on interactive or data-no-drag elements", () => {
        const { bubble } = setup();
        for (const id of ["btn", "link", "input", "nodrag"]) {
            fireEvent.pointerDown(screen.getByTestId(id), { clientX: 100, clientY: 100, button: 0 });
            expect(bubble.getAttribute("data-dragging"), id).toBe("no");
            fireEvent.pointerMove(window, { clientX: 200, clientY: 200 });
            expect(bubble.style.transform, id).toBe("");
            fireEvent.pointerUp(window);
        }
        // ...but the plain handle inside the bubble drags fine
        fireEvent.pointerDown(screen.getByTestId("handle"), { clientX: 100, clientY: 100, button: 0 });
        expect(bubble.getAttribute("data-dragging")).toBe("yes");
        fireEvent.pointerUp(window);
        act(() => { vi.advanceTimersByTime(6000); });
    });

    it("cancels cleanly on pointercancel and blur without jumping", () => {
        for (const cancelEvent of ["pointercancel", "blur"] as const) {
            const { bubble, unmount } = setup();
            fireEvent.pointerDown(bubble, { clientX: 100, clientY: 100, button: 0 });
            fireEvent.pointerMove(window, { clientX: 180, clientY: 100 });
            fireEvent(window, new Event(cancelEvent));
            expect(bubble.getAttribute("data-dragging"), cancelEvent).toBe("no");
            fireEvent.pointerMove(window, { clientX: 300, clientY: 300 });
            act(() => { vi.advanceTimersByTime(6000); });
            expect(bubble.style.transform, cancelEvent).toBe("");
            unmount();
        }
    });

    it("restarts cleanly when a second drag begins mid-flight", () => {
        const { bubble } = setup();
        drag(bubble, [100, 100], [160, 120]);
        act(() => { vi.advanceTimersByTime(100); });
        // grab again while springing home
        fireEvent.pointerDown(bubble, { clientX: 0, clientY: 0, button: 0 });
        expect(bubble.getAttribute("data-dragging")).toBe("yes");
        fireEvent.pointerMove(window, { clientX: 20, clientY: 10 });
        const m = /translate3d\((-?[\d.]+)px, (-?[\d.]+)px/.exec(bubble.style.transform);
        expect(m).toBeTruthy();
        // position is relative to the spring-offset base, so it does not snap to zero
        expect(Number(m![1])).toBeGreaterThan(20);
        fireEvent.pointerUp(window);
        act(() => { vi.advanceTimersByTime(6000); });
        expect(bubble.style.transform).toBe("");
    });

    it("resets to empty transform when dragged exactly back to the origin", () => {
        const { bubble } = setup();
        fireEvent.pointerDown(bubble, { clientX: 50, clientY: 50, button: 0 });
        fireEvent.pointerMove(window, { clientX: 80, clientY: 80 });
        expect(bubble.style.transform).not.toBe("");
        fireEvent.pointerMove(window, { clientX: 50, clientY: 50 });
        expect(bubble.style.transform).toBe("");
        fireEvent.pointerUp(window);
    });

    it("cleans up listeners and animation frames on unmount", () => {
        const { bubble, unmount } = setup();
        fireEvent.pointerDown(bubble, { clientX: 0, clientY: 0, button: 0 });
        fireEvent.pointerMove(window, { clientX: 40, clientY: 20 });
        unmount();
        // moving after unmount must not throw (listeners detached)
        expect(() => fireEvent.pointerMove(window, { clientX: 100, clientY: 100 })).not.toThrow();
        expect(() => vi.advanceTimersByTime(6000)).not.toThrow();
    });

    it("ignores pointer moves before any pointer down", () => {
        const { bubble } = setup();
        fireEvent.pointerMove(window, { clientX: 100, clientY: 100 });
        expect(bubble.style.transform).toBe("");
    });

    it("pointerup without an active drag is a no-op", () => {
        const { bubble } = setup();
        fireEvent.pointerUp(window);
        act(() => { vi.advanceTimersByTime(1000); });
        expect(bubble.style.transform).toBe("");
    });
});

describe("useBubbleDrag callbacks (drag-to-rearrange)", () => {
    function OptionHarness({ calls, reorder }: { calls: string[]; reorder: boolean }) {
        const { ref, dragging, onPointerDown } = useBubbleDrag(undefined, {
            onDragStart: () => calls.push("start"),
            onDragMove: (x, y) => calls.push(`move:${x},${y}`),
            onDrop: (x, y) => {
                calls.push(`drop:${x},${y}`);
                return reorder;
            },
            onDragEnd: () => calls.push("end"),
        });
        return (
            <div
                ref={ref}
                data-testid="opt-bubble"
                data-dragging={dragging ? "yes" : "no"}
                onPointerDown={onPointerDown}
                style={{ display: "block" }}
            >
                drag me
            </div>
        );
    }

    it("reports start, moves, drop coordinates and end in order", () => {
        const calls: string[] = [];
        render(<OptionHarness calls={calls} reorder={false} />);
        const bubble = screen.getByTestId("opt-bubble") as HTMLElement;
        fireEvent.pointerDown(bubble, { clientX: 10, clientY: 20, button: 0 });
        fireEvent.pointerMove(window, { clientX: 60, clientY: 80 });
        fireEvent.pointerMove(window, { clientX: 90, clientY: 120 });
        fireEvent.pointerUp(window);
        expect(calls).toEqual(["start", "move:60,80", "move:90,120", "drop:90,120", "end"]);
        act(() => { vi.advanceTimersByTime(6000); });
        expect(bubble.style.transform).toBe("");
    });

    it("uses the last pointer position even if release reports different coordinates", () => {
        const calls: string[] = [];
        render(<OptionHarness calls={calls} reorder={false} />);
        const bubble = screen.getByTestId("opt-bubble") as HTMLElement;
        fireEvent.pointerDown(bubble, { clientX: 10, clientY: 20, button: 0 });
        fireEvent.pointerUp(window, { clientX: 999, clientY: 999 });
        expect(calls).toEqual(["start", "drop:10,20", "end"]);
    });

    it("glides into a new slot instead of snapping when onDrop reports a reorder", () => {
        const calls: string[] = [];
        render(<OptionHarness calls={calls} reorder={true} />);
        const bubble = screen.getByTestId("opt-bubble") as HTMLElement;
        fireEvent.pointerDown(bubble, { clientX: 100, clientY: 100, button: 0 });
        fireEvent.pointerMove(window, { clientX: 180, clientY: 100 });
        const dragged = bubble.style.transform;
        expect(dragged).not.toBe("");
        fireEvent.pointerUp(window);
        expect(calls[calls.length - 1]).toBe("end");
        // Still at the release position until the next frame resolves the new layout.
        expect(bubble.style.transform).toBe(dragged);
        act(() => { vi.advanceTimersByTime(6000); });
        expect(bubble.style.transform).toBe("");
    });

    it("calls onDragEnd but not onDrop when cancelled", () => {
        const calls: string[] = [];
        render(<OptionHarness calls={calls} reorder={true} />);
        const bubble = screen.getByTestId("opt-bubble") as HTMLElement;
        fireEvent.pointerDown(bubble, { clientX: 10, clientY: 20, button: 0 });
        fireEvent.pointerMove(window, { clientX: 40, clientY: 50 });
        fireEvent(window, new Event("blur"));
        expect(calls).toEqual(["start", "move:40,50", "end"]);
        act(() => { vi.advanceTimersByTime(6000); });
        expect(bubble.style.transform).toBe("");
    });

    it("does not call callbacks when the pointer down is not a drag", () => {
        const calls: string[] = [];
        render(<OptionHarness calls={calls} reorder={true} />);
        const bubble = screen.getByTestId("opt-bubble") as HTMLElement;
        fireEvent.pointerDown(bubble, { clientX: 10, clientY: 20, button: 2 });
        expect(calls).toEqual([]);
    });
});
