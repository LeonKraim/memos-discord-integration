// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
    dirty: true,
    empty: false,
    undo: false,
    redo: false,
    zoom: 1,
    calls: [] as string[],
    exportPng: async (): Promise<Blob> => new Blob(["png-bytes"], { type: "image/png" }),
    lastProps: null as any,
    inserted: [] as string[],
    insertCalls: [] as Array<{ blob: Blob; opts: { background?: boolean; at?: [number, number] } | undefined }>,
    insertImpl: null as null | ((blob: Blob, opts?: { background?: boolean }) => Promise<unknown>),
}));

vi.mock("../../src/userplugins/memosNotes/vendor/usememos-canvas/react.js", async () => {
    const React = await import("react");
    const Canvas = React.forwardRef((props: any, ref: any) => {
            mock.lastProps = props;
            React.useImperativeHandle(ref, () => ({
                setTool: (t: any) => mock.calls.push(`tool:${t}`),
                setStyle: (s: any) => mock.calls.push(`style:${JSON.stringify(s)}`),
                setHandDrawn: (b: boolean) => mock.calls.push(`hand:${b}`),
                undo: () => mock.calls.push("undo"),
                redo: () => mock.calls.push("redo"),
                canUndo: () => mock.undo,
                canRedo: () => mock.redo,
                getViewport: () => ({ zoom: mock.zoom }),
                zoomTo: (z: number) => { mock.zoom = z; mock.calls.push(`zoom:${z}`); },
                zoomToFit: () => { mock.zoom = 1; mock.calls.push("fit"); },
                isDirty: () => mock.dirty,
                isEmpty: () => mock.empty,
                exportPng: () => mock.exportPng(),
                markSaved: () => mock.calls.push("saved"),
                setReadOnly: (b: boolean) => mock.calls.push(`readonly:${b}`),
                insertImage: (f: File, opts?: { background?: boolean }) => {
                    mock.insertCalls.push({ blob: f, opts });
                    mock.calls.push(`insert:${f.name}`);
                    mock.inserted.push(f.name);
                    return mock.insertImpl ? mock.insertImpl(f, opts) : Promise.resolve();
                },
            }), []);
            return React.createElement("div", {
                className: props.className,
                "data-testid": "mock-canvas",
                "aria-label": props.ariaLabel,
            });
        });
    return { Canvas, getCanvas: () => Canvas };
});

vi.mock("../../src/userplugins/memosNotes/vendor/usememos-canvas/index.js", () => ({
    drawingFileName: () => "drawing-20261225-120000.canvas.png",
}));

import MarkupModal, { MARKUP_HUES, MARKUP_INK, MARKUP_TOOLS, MARKUP_WIDTHS } from "../../src/userplugins/memosNotes/ui/MarkupModal";

beforeEach(() => {
    mock.dirty = true;
    mock.empty = false;
    mock.undo = false;
    mock.redo = false;
    mock.zoom = 1;
    mock.calls = [];
    mock.lastProps = null;
    mock.inserted = [];
    mock.insertCalls = [];
    mock.insertImpl = null;
    mock.exportPng = async () => new Blob(["png-bytes"], { type: "image/png" });
});

afterEach(() => {
    cleanup();
});

describe("MarkupModal", () => {
    it("renders the Memos drawing tools, palette, widths, history, zoom and save controls", () => {
        render(<MarkupModal onAttach={vi.fn()} onClose={vi.fn()} />);
        const dialog = screen.getByRole("dialog", { name: "Drawing editor" });
        expect(dialog.getAttribute("aria-modal")).toBe("true");
        expect(screen.getByTestId("mock-canvas").getAttribute("aria-label")).toBe("Drawing canvas");
        expect(mock.lastProps.theme.paper).toBe("#fbfaf7");
        expect(mock.lastProps.theme.palette[0]).toBe(MARKUP_INK);
        expect(mock.lastProps.theme.palette).toHaveLength(1 + MARKUP_HUES.length);
        expect(mock.lastProps.tools).toEqual(MARKUP_TOOLS.map(t => t.name));

        const tools = screen.getByRole("group", { name: "Drawing tools" });
        expect(within(tools).getAllByRole("button")).toHaveLength(MARKUP_TOOLS.length);
        expect(within(tools).getByRole("button", { name: "Pen" }).getAttribute("aria-pressed")).toBe("true");
        for (const swatch of [{ label: "Ink", value: MARKUP_INK }, ...MARKUP_HUES]) {
            const btn = screen.getByRole("button", { name: `Color ${swatch.label}` });
            expect(btn.getAttribute("aria-pressed")).toBe(swatch.label === "Ink" ? "true" : "false");
        }
        const widths = screen.getByRole("group", { name: "Stroke width" });
        expect(within(widths).getAllByRole("button")).toHaveLength(MARKUP_WIDTHS.length);
        expect(within(widths).getByRole("button", { name: "Medium stroke" }).getAttribute("aria-pressed")).toBe("true");
        expect(screen.getByRole("button", { name: "Undo" })).toHaveProperty("disabled", true);
        expect(screen.getByRole("button", { name: "Redo" })).toHaveProperty("disabled", true);
        expect(screen.getByText("100%")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Save drawing" })).toBeTruthy();
    });

    it("drives the canvas handle for tools, colors, widths, hand-drawn style, history and zoom", () => {
        render(<MarkupModal onAttach={vi.fn()} onClose={vi.fn()} />);
        fireEvent.click(screen.getByRole("button", { name: "Rectangle" }));
        expect(mock.calls).toContain("tool:rectangle");
        expect(screen.getByRole("button", { name: "Rectangle" }).getAttribute("aria-pressed")).toBe("true");

        fireEvent.click(screen.getByRole("button", { name: "Color Red" }));
        expect(mock.calls).toContain(`style:${JSON.stringify({ strokeColor: "#e03131" })}`);
        expect(screen.getByRole("button", { name: "Color Red" }).getAttribute("aria-pressed")).toBe("true");
        expect(screen.getByRole("button", { name: "Color Ink" }).getAttribute("aria-pressed")).toBe("false");

        fireEvent.click(screen.getByRole("button", { name: "Thick stroke" }));
        expect(mock.calls).toContain(`style:${JSON.stringify({ strokeWidth: 4 })}`);

        fireEvent.click(screen.getByRole("button", { name: "Hand-drawn style" }));
        expect(mock.calls).toContain("hand:true");
        expect(screen.getByRole("button", { name: "Hand-drawn style" }).getAttribute("aria-pressed")).toBe("true");

        // Canvas notifies that history is available; Undo/Redo enable and invoke the handle.
        mock.undo = true;
        mock.redo = true;
        act(() => mock.lastProps.onChange());
        fireEvent.click(screen.getByRole("button", { name: "Undo" }));
        fireEvent.click(screen.getByRole("button", { name: "Redo" }));
        expect(mock.calls).toContain("undo");
        expect(mock.calls).toContain("redo");

        fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
        expect(screen.getByText("120%")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
        expect(screen.getByText("100%")).toBeTruthy();
        mock.zoom = 2.5;
        fireEvent.click(screen.getByRole("button", { name: "Zoom to fit" }));
        expect(screen.getByText("100%")).toBeTruthy();
        expect(mock.calls).toContain("fit");
    });

    it("saves the drawing as a Memos-named PNG attachment and marks it saved", async () => {
        const onAttach = vi.fn((_file: File) => { mock.calls.push(`attach-readonly:${mock.calls.includes("readonly:true")}`); });
        const onClose = vi.fn();
        render(<MarkupModal onAttach={onAttach} onClose={onClose} />);
        fireEvent.click(screen.getByRole("button", { name: "Save drawing" }));
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(onAttach).toHaveBeenCalledTimes(1);
        const file = onAttach.mock.calls[0][0] as File;
        expect(file).toBeInstanceOf(File);
        expect(file.name).toBe("drawing-20261225-120000.canvas.png");
        expect(file.type).toBe("image/png");
        expect(file.size).toBeGreaterThan(0);
        expect(mock.calls).toContain("readonly:true");
        expect(mock.calls).toContain("saved");
        expect(mock.calls).toContain("attach-readonly:true");
        expect(mock.calls).toContain("readonly:false");
    });

    it("shows a saving state while onAttach runs and recovers on failure", async () => {
        let rejectAttach: (e: Error) => void = () => {};
        const onAttach = vi.fn(() => new Promise<void>((_, reject) => { rejectAttach = reject; }));
        const onClose = vi.fn();
        render(<MarkupModal onAttach={onAttach} onClose={onClose} />);
        fireEvent.click(screen.getByRole("button", { name: "Save drawing" }));
        expect(await screen.findByRole("button", { name: "Saving…" })).toHaveProperty("disabled", true);
        expect(screen.getByRole("button", { name: "Pen" })).toHaveProperty("disabled", true);
        await act(async () => {
            rejectAttach(new Error("disk full"));
        });
        expect(await screen.findByRole("alert")).toBeTruthy();
        expect(screen.getByRole("alert").textContent).toContain("Couldn't export the drawing");
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByRole("button", { name: "Save drawing" })).toHaveProperty("disabled", false);
    });

    it("shows an error when the PNG export fails and lets the user dismiss it", async () => {
        mock.exportPng = async () => { throw new Error("canvas gone"); };
        const onAttach = vi.fn();
        render(<MarkupModal onAttach={onAttach} onClose={vi.fn()} />);
        fireEvent.click(screen.getByRole("button", { name: "Save drawing" }));
        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toContain("Couldn't export the drawing");
        expect(onAttach).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Dismiss drawing error" }));
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("maps canvas errors for insert-image and export to friendly messages", async () => {
        render(<MarkupModal onAttach={vi.fn()} onClose={vi.fn()} />);
        act(() => mock.lastProps.onError({ operation: "insert-image", cause: new Error("bad") }));
        expect(screen.getByRole("alert").textContent).toContain("That image couldn't be added to the drawing");
        fireEvent.click(screen.getByRole("button", { name: "Dismiss drawing error" }));
        act(() => mock.lastProps.onError({ operation: "export-png", cause: new Error("bad") }));
        expect(screen.getByRole("alert").textContent).toContain("Couldn't export the drawing");
        fireEvent.click(screen.getByRole("button", { name: "Dismiss drawing error" }));
        // Unknown operations are ignored.
        act(() => mock.lastProps.onError({ operation: "load-font", cause: new Error("font") }));
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("inserts images chosen from the hidden image input", async () => {
        render(<MarkupModal onAttach={vi.fn()} onClose={vi.fn()} />);
        const input = screen.getByLabelText("Insert image into drawing") as HTMLInputElement;
        expect(input.type).toBe("file");
        expect(input.accept).toBe("image/*");
        const file = new File(["img"], "diagram.png", { type: "image/png" });
        await act(async () => {
            fireEvent.change(input, { target: { files: [file] } });
        });
        expect(mock.inserted).toEqual(["diagram.png"]);
    });

    it("opens an existing image as a locked background for markup", async () => {
        let finishInsert: (value: unknown) => void = () => {};
        mock.insertImpl = () => new Promise(resolve => { finishInsert = resolve; });
        const blob = new Blob(["image-bytes"], { type: "image/png" });
        render(<MarkupModal onAttach={vi.fn()} onClose={vi.fn()} initialImage={{ blob, filename: "photo.png" }} />);

        expect(mock.insertCalls).toHaveLength(1);
        expect(mock.insertCalls[0].blob).toBe(blob);
        expect(mock.insertCalls[0].opts).toEqual({ background: true });
        expect(screen.getByRole("button", { name: "Loading image…" })).toHaveProperty("disabled", true);

        await act(async () => {
            finishInsert("image-1");
            await Promise.resolve();
        });
        expect(await screen.findByRole("button", { name: "Save drawing" })).toHaveProperty("disabled", false);
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("shows an error when the background image cannot be loaded", async () => {
        mock.insertImpl = () => Promise.reject(new Error("bad image"));
        render(<MarkupModal onAttach={vi.fn()} onClose={vi.fn()} initialImage={{ blob: new Blob(["x"]), filename: "bad.png" }} />);
        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toContain("That image couldn't be added to the drawing");
        expect(screen.getByRole("button", { name: "Save drawing" })).toHaveProperty("disabled", false);
    });

    it("asks before discarding a dirty drawing and closes immediately when clean", () => {
        const onClose = vi.fn();
        render(<MarkupModal onAttach={vi.fn()} onClose={onClose} />);
        fireEvent.click(screen.getByRole("button", { name: "Close drawing editor" }));
        const confirm = screen.getByRole("alertdialog", { name: "Discard drawing" });
        expect(confirm.textContent).toContain("Discard this drawing?");
        expect(onClose).not.toHaveBeenCalled();
        fireEvent.click(within(confirm).getByRole("button", { name: "Keep drawing" }));
        expect(screen.queryByRole("alertdialog")).toBeNull();
        expect(onClose).not.toHaveBeenCalled();

        // Escape inside the confirm dialog cancels the confirm, not the editor.
        fireEvent.click(screen.getByRole("button", { name: "Close drawing editor" }));
        fireEvent.keyDown(screen.getByRole("dialog", { name: "Drawing editor" }), { key: "Escape" });
        expect(screen.queryByRole("alertdialog")).toBeNull();
        expect(onClose).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole("button", { name: "Close drawing editor" }));
        fireEvent.click(screen.getByRole("button", { name: "Discard" }));
        expect(onClose).toHaveBeenCalledTimes(1);

        // Not dirty and not empty: closes right away.
        mock.empty = true;
        fireEvent.click(screen.getByRole("button", { name: "Close drawing editor" }));
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    it("closes without confirming when the drawing is empty or untouched", () => {
        const onClose = vi.fn();
        render(<MarkupModal onAttach={vi.fn()} onClose={onClose} />);
        mock.dirty = false;
        fireEvent.click(screen.getByRole("button", { name: "Close drawing editor" }));
        expect(screen.queryByRole("alertdialog")).toBeNull();
        expect(onClose).toHaveBeenCalledTimes(1);

        mock.dirty = true;
        mock.empty = true;
        fireEvent.keyDown(screen.getByRole("dialog", { name: "Drawing editor" }), { key: "Escape" });
        expect(screen.queryByRole("alertdialog")).toBeNull();
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    it("treats a backdrop mousedown as close and barriers Escape propagation to the app", () => {
        const onClose = vi.fn();
        render(<MarkupModal onAttach={vi.fn()} onClose={onClose} />);
        const dialog = screen.getByRole("dialog", { name: "Drawing editor" });
        fireEvent.mouseDown(dialog);
        expect(screen.getByRole("alertdialog", { name: "Discard drawing" })).toBeTruthy();
        // Escape dismisses the confirm (keeping the editor open); the next Escape asks again.
        fireEvent.keyDown(dialog, { key: "Escape" });
        expect(screen.queryByRole("alertdialog")).toBeNull();
        mock.dirty = false;
        fireEvent.mouseDown(dialog);
        expect(onClose).toHaveBeenCalledTimes(1);
        fireEvent.keyDown(dialog, { key: "Escape" });
        expect(onClose).toHaveBeenCalledTimes(2);
    });
});
