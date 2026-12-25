import type { PointerSample } from '../input/pointer.js';
import type { Viewport } from '../render/viewport.js';
import type { Store } from '../scene/store.js';
import type { CanvasElement, TextAlign } from '../scene/types.js';
export type ToolName = 'select' | 'pen' | 'eraser' | 'rectangle' | 'ellipse' | 'diamond' | 'line' | 'arrow' | 'text' | 'hand';
/** The style new elements get, and that the caller's toolbar can apply to the selection. */
export interface Style {
    strokeColor: string;
    backgroundColor: string;
    /** 1, 2 or 4. */
    strokeWidth: number;
    /** 16, 20 or 28. */
    fontSize: number;
    textAlign: TextAlign;
    /** Corner radius for new rectangles; 0 for sharp corners. */
    roundness: number;
    opacity: number;
}
/** A pointer sample with its scene position. */
export interface ToolPointer extends PointerSample {
    x: number;
    y: number;
}
/** What a tool can reach of the editor. */
export interface Editor {
    readonly store: Store;
    readonly style: Readonly<Style>;
    readonly fontFamily: string;
    readonly theme: {
        selection: string;
        handle: string;
        text: string;
        paper: string;
    };
    readonly snapping: boolean;
    viewport(): Viewport;
    readonly size: {
        width: number;
        height: number;
    };
    getSelection(): ReadonlySet<string>;
    setSelection(ids: Iterable<string>): void;
    /** Redraws the interactive layer, and the static layer too when `all` is true. */
    requestRender(all?: boolean): void;
    setTool(name: ToolName): void;
    /** Ids of the elements in the same outermost group as `id`, itself included. */
    groupMembers(id: string): string[];
    /** Hides elements from the static layer while a tool shows them on the interactive layer. */
    setHidden(ids: Iterable<string>): void;
    /** Opens the text overlay for a text element (new or existing). */
    editText(el: CanvasElement, isNew: boolean): void;
    /** Sets the surface's cursor; null restores the tool's own. */
    setCursor(cursor: string | null): void;
    /** Touch tolerance in scene px at the current zoom. */
    tolerance(pointerType: string): number;
}
export interface Tool {
    readonly name: ToolName;
    readonly cursor: string;
    down(p: ToolPointer): void;
    move(ps: ToolPointer[]): void;
    up(p: ToolPointer): void;
    cancel(): void;
    /** Draws transient state in scene coordinates; returns whether the layer contains visible ink. */
    draw?(ctx: CanvasRenderingContext2D): boolean;
    hover?(p: ToolPointer): void;
    /** Called when another tool becomes active. */
    deactivate?(): void;
}
