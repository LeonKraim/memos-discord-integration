import { useCallback, useEffect, useRef, useState } from "@webpack/common";
import type { PointerEvent as ReactPointerEvent } from "react";
import { getCanvas } from "../vendor/usememos-canvas/react.js";
import { drawingFileName } from "../vendor/usememos-canvas/index.js";
import type { CanvasError, CanvasHandle, CanvasTheme, ToolName } from "../vendor/usememos-canvas/index.js";
import {
    AlertIcon,
    ArrowIcon,
    BrushIcon,
    CircleIcon,
    CursorIcon,
    EraserIcon,
    FitIcon,
    ImagePlusIcon,
    PencilIcon,
    RedoIcon,
    SearchIcon,
    SquareIcon,
    TextIcon,
    UndoIcon,
    XIcon,
    ZoomInIcon,
    ZoomOutIcon,
} from "../icons";

/** Memos DrawingSheet palette: ink plus its seven drawing hues. */
export const MARKUP_INK = "#1a1a1a";
export const MARKUP_HUES = [
    { key: "gray", label: "Gray", value: "#868e96" },
    { key: "red", label: "Red", value: "#e03131" },
    { key: "orange", label: "Orange", value: "#f08c00" },
    { key: "green", label: "Green", value: "#2f9e44" },
    { key: "teal", label: "Teal", value: "#0c8599" },
    { key: "blue", label: "Blue", value: "#1971c2" },
    { key: "violet", label: "Violet", value: "#7048e8" },
] as const;

export const MARKUP_THEME: CanvasTheme = {
    paper: "#fbfaf7",
    text: MARKUP_INK,
    palette: [MARKUP_INK, ...MARKUP_HUES.map(h => h.value)],
    selection: "#4c6ef5",
    handle: "#4c6ef5",
};

export const MARKUP_TOOLS: Array<{ name: ToolName; label: string; shortcut: string }> = [
    { name: "select", label: "Select", shortcut: "V" },
    { name: "pen", label: "Pen", shortcut: "P" },
    { name: "eraser", label: "Eraser", shortcut: "E" },
    { name: "rectangle", label: "Rectangle", shortcut: "R" },
    { name: "ellipse", label: "Ellipse", shortcut: "O" },
    { name: "arrow", label: "Arrow", shortcut: "A" },
    { name: "text", label: "Text", shortcut: "T" },
];
const MARKUP_TOOL_NAMES: ToolName[] = MARKUP_TOOLS.map(t => t.name);

export const MARKUP_WIDTHS = [
    { value: 1, label: "Thin" },
    { value: 2, label: "Medium" },
    { value: 4, label: "Thick" },
] as const;

function ToolIcon({ name }: { name: ToolName }) {
    switch (name) {
        case "select": return <CursorIcon size={16} />;
        case "pen": return <PencilIcon size={16} />;
        case "eraser": return <EraserIcon size={16} />;
        case "rectangle": return <SquareIcon size={16} />;
        case "ellipse": return <CircleIcon size={16} />;
        case "arrow": return <ArrowIcon size={16} />;
        case "text": return <TextIcon size={16} />;
        default: return <PencilIcon size={16} />;
    }
}

function canvasErrorMessage(error: CanvasError): string {
    switch (error.operation) {
        case "insert-image":
        case "load-image":
            return "That image couldn't be added to the drawing";
        case "export-png":
        case "export-svg":
            return "Couldn't export the drawing";
        default:
            return "";
    }
}

const LOUPE_SIZE = 168;
const LOUPE_ZOOM = 2.5;

function markupFileName(original?: string): string {
    const raw = (original ?? "").replace(/[\\/]/g, "_").trim();
    if (!raw) return drawingFileName();
    return /\.[A-Za-z0-9]{1,8}$/.test(raw) ? raw.replace(/\.[A-Za-z0-9]{1,8}$/, ".png") : `${raw}.png`;
}

export interface MarkupModalProps {
    /**
     * Receives the exported PNG: an existing image's edited PNG (saved in
     * place by the host) or a new Memos-named drawing to attach to a note.
     */
    onAttach: (file: File) => void | Promise<void>;
    onClose: () => void;
    /** Existing image to open as a locked background for markup (picture under the drawing). */
    initialImage?: { blob: Blob; filename?: string } | null;
}

/** Drawing editor using the same @usememos/canvas engine as the Memos web UI. */
export default function MarkupModal({ onAttach, onClose, initialImage }: MarkupModalProps) {
    const canvasRef = useRef<CanvasHandle | null>(null);
    const wrapRef = useRef<HTMLDivElement | null>(null);
    const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const aliveRef = useRef(true);
    const initialImageRef = useRef<Blob | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const [tool, setTool] = useState<ToolName>("pen");
    const [color, setColor] = useState<string | null>(null);
    const [width, setWidth] = useState<number>(2);
    const [handDrawn, setHandDrawn] = useState(false);
    const [history, setHistory] = useState({ undo: false, redo: false });
    const [zoom, setZoom] = useState(1);
    const [error, setError] = useState("");
    const [exporting, setExporting] = useState(false);
    const [loadingImage, setLoadingImage] = useState(!!initialImage);
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    const [magnifierOn, setMagnifierOn] = useState(false);
    const [loupe, setLoupe] = useState<{ x: number; y: number; left: number; top: number } | null>(null);
    const busyRef = useRef(false);
    const Canvas = getCanvas();

    useEffect(() => {
        aliveRef.current = true;
        return () => {
            aliveRef.current = false;
        };
    }, []);

    const syncHistory = useCallback(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        try {
            setHistory({ undo: !!canvas.canUndo(), redo: !!canvas.canRedo() });
            const vp = canvas.getViewport();
            if (vp && typeof vp.zoom === "number" && Number.isFinite(vp.zoom)) setZoom(vp.zoom);
        } catch { /* canvas may be tearing down */ }
    }, []);

    const syncZoom = useCallback(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;
        try {
            const vp = canvas.getViewport();
            if (vp && typeof vp.zoom === "number" && Number.isFinite(vp.zoom)) setZoom(vp.zoom);
        } catch { /* ignore */ }
    }, []);

    const currentColor = color ?? MARKUP_INK;

    useEffect(() => {
        if (!initialImage || initialImageRef.current === initialImage.blob) return;
        const canvas = canvasRef.current;
        if (!canvas) {
            setLoadingImage(false);
            setError("The drawing editor isn't ready yet");
            return;
        }
        initialImageRef.current = initialImage.blob;
        let cancelled = false;
        setLoadingImage(true);
        setError("");
        Promise.resolve(canvas.insertImage(initialImage.blob, { background: true }))
            .then(imageId => {
                if (cancelled) return;
                // Image elements default to strokeWidth 2. Export bounds add
                // strokeWidth/2 on every side, which paints a 1 px paper border
                // around an edited image even with padding: 0.
                if (typeof imageId === "string") {
                    try {
                        const scene = canvas.getScene();
                        const image = scene.elements.find(el => el.id === imageId);
                        if (image && image.strokeWidth !== 0) {
                            canvas.setScene({
                                ...scene,
                                elements: scene.elements.map(el =>
                                    el.id === imageId ? { ...el, strokeWidth: 0 } : el),
                            });
                        }
                    } catch { /* export still works with the border */ }
                }
                syncHistory();
                try {
                    const vp = canvas.getViewport();
                    if (vp && typeof vp.zoom === "number" && Number.isFinite(vp.zoom)) setZoom(vp.zoom);
                } catch { /* ignore */ }
            })
            .catch(() => {
                if (cancelled) return;
                setError("That image couldn't be added to the drawing");
            })
            .finally(() => {
                if (!cancelled) setLoadingImage(false);
            });
        return () => {
            cancelled = true;
        };
    }, [initialImage, syncHistory]);

    function chooseTool(next: ToolName) {
        if (busyRef.current) return;
        setTool(next);
        canvasRef.current?.setTool(next);
    }

    function chooseColor(value: string) {
        if (busyRef.current) return;
        setColor(value === MARKUP_INK ? null : value);
        canvasRef.current?.setStyle({ strokeColor: value });
    }

    function chooseWidth(value: number) {
        if (busyRef.current) return;
        setWidth(value);
        canvasRef.current?.setStyle({ strokeWidth: value });
    }

    function toggleHandDrawn() {
        if (busyRef.current) return;
        const next = !handDrawn;
        setHandDrawn(next);
        canvasRef.current?.setHandDrawn(next);
    }

    function undo() {
        canvasRef.current?.undo();
        syncHistory();
    }

    function redo() {
        canvasRef.current?.redo();
        syncHistory();
    }

    function zoomBy(factor: number) {
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.zoomTo(canvas.getViewport().zoom * factor);
        syncZoom();
    }

    function zoomToFit() {
        canvasRef.current?.zoomToFit();
        syncZoom();
    }

    function handleCanvasError(err: CanvasError) {
        const msg = canvasErrorMessage(err);
        if (msg) setError(msg);
    }

    function toggleMagnifier() {
        if (busyRef.current) return;
        setMagnifierOn(on => !on);
    }

    function paintLoupe(x: number, y: number) {
        const loupeCanvas = loupeCanvasRef.current;
        const wrap = wrapRef.current;
        if (!loupeCanvas || !wrap) return;
        let ctx: CanvasRenderingContext2D | null = null;
        try {
            ctx = loupeCanvas.getContext("2d");
        } catch {
            return;
        }
        if (!ctx) return;
        try {
            const dpr = Math.min(3, Math.max(1, typeof window !== "undefined" && window.devicePixelRatio ? window.devicePixelRatio : 1));
            const size = Math.max(1, Math.round(LOUPE_SIZE * dpr));
            if (loupeCanvas.width !== size) loupeCanvas.width = size;
            if (loupeCanvas.height !== size) loupeCanvas.height = size;
            const wrapRect = wrap.getBoundingClientRect();
            const clientX = wrapRect.left + x;
            const clientY = wrapRect.top + y;
            ctx.save();
            ctx.beginPath();
            ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
            ctx.clip();
            ctx.fillStyle = MARKUP_THEME.paper ?? "#fbfaf7";
            ctx.fillRect(0, 0, size, size);
            const sources = wrap.querySelectorAll<HTMLCanvasElement>("canvas");
            for (const source of Array.from(sources)) {
                if (source === loupeCanvas) continue;
                if (source.width <= 0 || source.height <= 0) continue;
                const rect = source.getBoundingClientRect();
                if (rect.width <= 0 || rect.height <= 0) continue;
                const scaleX = source.width / rect.width;
                const scaleY = source.height / rect.height;
                const cssSpan = LOUPE_SIZE / LOUPE_ZOOM;
                const sw = cssSpan * scaleX;
                const sh = cssSpan * scaleY;
                const sx = (clientX - rect.left) * scaleX - sw / 2;
                const sy = (clientY - rect.top) * scaleY - sh / 2;
                ctx.drawImage(source, sx, sy, sw, sh, 0, 0, size, size);
            }
            ctx.restore();
        } catch { /* ignore canvas readback errors */ }
    }

    function handleCanvasPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
        if (!magnifierOn || exporting || loadingImage) return;
        if (e.pointerType === "touch") {
            setLoupe(null);
            return;
        }
        const wrap = wrapRef.current;
        if (!wrap) return;
        const rect = wrap.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const maxLeft = Math.max(4, rect.width - LOUPE_SIZE - 4);
        const maxTop = Math.max(4, rect.height - LOUPE_SIZE - 4);
        const left = Math.min(Math.max(4, x + 18), maxLeft);
        const top = Math.min(Math.max(4, y + 18), maxTop);
        setLoupe({ x, y, left, top });
    }

    function handleCanvasPointerLeave() {
        setLoupe(null);
    }

    useEffect(() => {
        if (!magnifierOn || exporting || loadingImage) setLoupe(null);
    }, [magnifierOn, exporting, loadingImage]);

    useEffect(() => {
        if (!magnifierOn || exporting || loadingImage || !loupe) return;
        paintLoupe(loupe.x, loupe.y);
    }, [magnifierOn, exporting, loadingImage, loupe]);

    function requestClose() {
        if (busyRef.current) return;
        const canvas = canvasRef.current;
        let dirty = false;
        try {
            dirty = !!canvas && canvas.isDirty() && !canvas.isEmpty();
        } catch {
            dirty = false;
        }
        if (dirty) {
            setConfirmDiscard(true);
            return;
        }
        onClose();
    }

    async function handleSave() {
        const canvas = canvasRef.current;
        if (!canvas || busyRef.current) {
            if (!canvas) setError("The drawing editor isn't ready yet");
            return;
        }
        busyRef.current = true;
        setExporting(true);
        setError("");
        try {
            canvas.setReadOnly(true);
        } catch { /* ignore */ }
        try {
            let blob: Blob;
            try {
                // Editing an existing image exports the image itself: no paper
                // padding and no retina upscale (which would add a border).
                blob = await canvas.exportPng(initialImage ? { padding: 0, scale: 1 } : undefined);
            } catch {
                if (aliveRef.current) setError("Couldn't export the drawing");
                return;
            }
            try {
                const file = new File([blob], markupFileName(initialImage?.filename), { type: "image/png" });
                await onAttach(file);
            } catch (e) {
                if (aliveRef.current) {
                    setError(e instanceof Error && e.message.trim() ? e.message : "Couldn't save the drawing");
                }
                return;
            }
            if (!aliveRef.current) return;
            try {
                canvas.markSaved();
            } catch { /* ignore */ }
            onClose();
        } finally {
            busyRef.current = false;
            if (aliveRef.current) {
                setExporting(false);
                try {
                    canvas.setReadOnly(false);
                } catch { /* ignore */ }
            }
        }
    }

    function insertImageFile(file: File | undefined | null) {
        if (!file || busyRef.current || loadingImage) return;
        setError("");
        const canvas = canvasRef.current;
        if (!canvas) return;
        Promise.resolve(canvas.insertImage(file)).catch(() => {
            if (aliveRef.current) setError("That image couldn't be added to the drawing");
        });
    }

    return (
        <div
            className="mn-markup-overlay"
            role="dialog"
            aria-modal="true"
            aria-label="Drawing editor"
            onMouseDown={e => {
                if (e.target === e.currentTarget) requestClose();
            }}
            onKeyDown={e => {
                if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (confirmDiscard) setConfirmDiscard(false);
                    else requestClose();
                }
            }}
        >
            <div className="mn-markup-sheet">
                <div className="mn-markup-top">
                    <div className="mn-markup-tools" role="group" aria-label="Drawing tools">
                        {MARKUP_TOOLS.map(t => (
                            <button
                                key={t.name}
                                type="button"
                                className={`mn-markup-btn${tool === t.name ? " mn-markup-btn-active" : ""}`}
                                aria-label={t.label}
                                aria-pressed={tool === t.name}
                                title={`${t.label} (${t.shortcut})`}
                                disabled={exporting}
                                onClick={() => chooseTool(t.name)}
                            >
                                <ToolIcon name={t.name} />
                            </button>
                        ))}
                    </div>
                    <div className="mn-markup-divider" aria-hidden="true" />
                    <div className="mn-markup-colors" role="group" aria-label="Drawing color">
                        {[{ key: "ink", label: "Ink", value: MARKUP_INK }, ...MARKUP_HUES].map(swatch => {
                            const active = currentColor.toLowerCase() === swatch.value.toLowerCase();
                            return (
                                <button
                                    key={swatch.key}
                                    type="button"
                                    className={`mn-markup-swatch${active ? " mn-markup-swatch-active" : ""}`}
                                    aria-label={`Color ${swatch.label}`}
                                    aria-pressed={active}
                                    title={swatch.label}
                                    style={{ backgroundColor: swatch.value }}
                                    disabled={exporting}
                                    onClick={() => chooseColor(swatch.value)}
                                />
                            );
                        })}
                    </div>
                    <div className="mn-markup-divider" aria-hidden="true" />
                    <div className="mn-markup-widths" role="group" aria-label="Stroke width">
                        {MARKUP_WIDTHS.map(w => (
                            <button
                                key={w.value}
                                type="button"
                                className={`mn-markup-btn mn-markup-width${width === w.value ? " mn-markup-btn-active" : ""}`}
                                aria-label={`${w.label} stroke`}
                                aria-pressed={width === w.value}
                                title={w.label}
                                disabled={exporting}
                                onClick={() => chooseWidth(w.value)}
                            >
                                <span className="mn-markup-width-dot" style={{ width: 4 + w.value * 3, height: 4 + w.value * 3 }} />
                            </button>
                        ))}
                    </div>
                    <div className="mn-markup-divider" aria-hidden="true" />
                    <div className="mn-markup-history" role="group" aria-label="History">
                        <button
                            type="button"
                            className="mn-markup-btn"
                            aria-label="Undo"
                            title="Undo"
                            disabled={!history.undo || exporting}
                            onClick={undo}
                        >
                            <UndoIcon size={16} />
                        </button>
                        <button
                            type="button"
                            className="mn-markup-btn"
                            aria-label="Redo"
                            title="Redo"
                            disabled={!history.redo || exporting}
                            onClick={redo}
                        >
                            <RedoIcon size={16} />
                        </button>
                        <button
                            type="button"
                            className={`mn-markup-btn${handDrawn ? " mn-markup-btn-active" : ""}`}
                            aria-label="Hand-drawn style"
                            aria-pressed={handDrawn}
                            title="Hand-drawn style"
                            disabled={exporting}
                            onClick={toggleHandDrawn}
                        >
                            <BrushIcon size={16} />
                        </button>
                        <button
                            type="button"
                            className="mn-markup-btn"
                            aria-label="Insert image"
                            title="Insert image"
                            disabled={exporting}
                            onClick={() => fileInputRef.current?.click()}
                        >
                            <ImagePlusIcon size={16} />
                        </button>
                    </div>
                    <div className="mn-markup-spacer" />
                    <div className="mn-markup-zoom" role="group" aria-label="Zoom">
                        <button type="button" className="mn-markup-btn" aria-label="Zoom out" title="Zoom out" disabled={exporting} onClick={() => zoomBy(1 / 1.2)}>
                            <ZoomOutIcon size={16} />
                        </button>
                        <span className="mn-markup-zoom-label" aria-live="polite">{Math.round(zoom * 100)}%</span>
                        <button type="button" className="mn-markup-btn" aria-label="Zoom in" title="Zoom in" disabled={exporting} onClick={() => zoomBy(1.2)}>
                            <ZoomInIcon size={16} />
                        </button>
                        <button type="button" className="mn-markup-btn" aria-label="Zoom to fit" title="Zoom to fit" disabled={exporting} onClick={zoomToFit}>
                            <FitIcon size={16} />
                        </button>
                    </div>
                    <div className="mn-markup-magnifier">
                        <button
                            type="button"
                            className={`mn-markup-btn${magnifierOn ? " mn-markup-btn-active" : ""}`}
                            aria-label="Magnifier"
                            aria-pressed={magnifierOn}
                            title="Magnifier: hover over the image to zoom in"
                            disabled={exporting || loadingImage}
                            onClick={toggleMagnifier}
                        >
                            <SearchIcon size={16} />
                        </button>
                    </div>
                    <div className="mn-markup-actions">
                        <button type="button" className="mn-markup-btn" aria-label="Close drawing editor" title="Close" disabled={exporting} onClick={requestClose}>
                            <XIcon size={18} />
                        </button>
                        <button
                            type="button"
                            className="mn-btn mn-btn-primary mn-markup-save"
                            disabled={exporting || loadingImage}
                            onClick={() => void handleSave()}
                        >
                            {exporting ? "Saving…" : loadingImage ? "Loading image…" : "Save drawing"}
                        </button>
                    </div>
                </div>
                {error && (
                    <div className="mn-markup-error" role="alert">
                        <AlertIcon size={14} />
                        <span>{error}</span>
                        <button type="button" className="mn-markup-error-x" aria-label="Dismiss drawing error" onClick={() => setError("")}>
                            <XIcon size={12} />
                        </button>
                    </div>
                )}
                <div
                    className="mn-markup-canvas-wrap"
                    ref={wrapRef}
                    onPointerMove={handleCanvasPointerMove}
                    onPointerLeave={handleCanvasPointerLeave}
                >
                    <Canvas
                        ref={canvasRef}
                        className="mn-markup-canvas"
                        theme={MARKUP_THEME}
                        tools={MARKUP_TOOL_NAMES}
                        readOnly={exporting}
                        autoFocus
                        ariaLabel="Drawing canvas"
                        onChange={syncHistory}
                        onToolChange={next => setTool(next)}
                        onSelectionChange={syncHistory}
                        onError={handleCanvasError}
                    />
                    {magnifierOn && loupe && !exporting && !loadingImage && (
                        <canvas
                            ref={loupeCanvasRef}
                            className="mn-markup-loupe"
                            aria-hidden="true"
                            style={{
                                left: `${loupe.left}px`,
                                top: `${loupe.top}px`,
                                width: LOUPE_SIZE,
                                height: LOUPE_SIZE,
                            }}
                        />
                    )}
                </div>
                <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    className="mn-hidden-input"
                    aria-label="Insert image into drawing"
                    onChange={e => {
                        const file = e.target.files && e.target.files[0];
                        insertImageFile(file);
                        e.target.value = "";
                    }}
                />
            </div>
            {confirmDiscard && (
                <div className="mn-confirm-dialog" role="alertdialog" aria-label="Discard drawing" aria-modal="true">
                    <div className="mn-confirm-dialog-title">Discard this drawing?</div>
                    <div className="mn-confirm-dialog-text">Your changes to this drawing haven't been saved.</div>
                    <div className="mn-confirm-dialog-actions">
                        <button
                            type="button"
                            className="mn-btn mn-btn-ghost"
                            autoFocus
                            onClick={() => setConfirmDiscard(false)}
                        >
                            Keep drawing
                        </button>
                        <button type="button" className="mn-btn mn-btn-danger" onClick={() => onClose()}>
                            Discard
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
