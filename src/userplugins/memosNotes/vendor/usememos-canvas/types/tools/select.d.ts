import { type CanvasElement } from '../scene/types.js';
import type { Editor, Tool, ToolPointer } from './types.js';
/**
 * Tap selects the topmost element (Shift adds or removes), a drag on empty
 * paper draws a marquee, a drag on a selected element moves the selection,
 * corner handles resize it, and the round handle rotates it. A single connector
 * has diamond endpoint handles to reshape or reattach it. Each edit is one
 * history entry.
 */
export declare class SelectTool implements Tool {
    private readonly editor;
    readonly name: "select";
    readonly cursor = "default";
    private mode;
    private lastTap;
    private guides;
    constructor(editor: Editor);
    /** The selected live elements, in drawing order. */
    selected(): CanvasElement[];
    private endpointElement;
    private endpointAt;
    /** A single element keeps its own axes; multiple selections use a shared frame. */
    private frame;
    private paddedBox;
    private handleAt;
    /** Empty space inside a visible selection box is also a move target. */
    private insideSelection;
    private rotationHandle;
    private rotationAt;
    down(p: ToolPointer): void;
    move(ps: ToolPointer[]): void;
    up(p: ToolPointer): void;
    cancel(): void;
    deactivate(): void;
    hover(p: ToolPointer): void;
    draw(ctx: CanvasRenderingContext2D): boolean;
}
