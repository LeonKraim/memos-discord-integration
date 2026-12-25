import type { Editor, Tool, ToolName, ToolPointer } from './types.js';
/** Screen px a pointer must travel before a drag creates an element; a tap creates nothing. */
export declare const DRAG_THRESHOLD = 4;
type ShapeType = 'rectangle' | 'ellipse' | 'diamond';
type LinearType = 'line' | 'arrow';
/**
 * Creates an element by dragging: rectangle, ellipse and diamond from corner
 * to corner, line and arrow from start to end. Shift keeps a square, a
 * circle, or a line at a multiple of 45°. The tool stays active after
 * each element, so several boxes can be drawn in a row.
 */
export declare class DragCreateTool implements Tool {
    private readonly editor;
    readonly name: ShapeType | LinearType;
    readonly cursor = "crosshair";
    private start;
    private startScreen;
    private id;
    private seed;
    /** Elements the start and the end of a line or arrow bind to (S0). */
    private startTarget;
    private endTarget;
    private others;
    private guides;
    constructor(editor: Editor, name: ShapeType | LinearType);
    private get linear();
    down(p: ToolPointer): void;
    private findEndTarget;
    move(ps: ToolPointer[]): void;
    private build;
    up(p: ToolPointer): void;
    /** Outlines the shapes the line's ends will bind to, and snapping guides. */
    draw(ctx: CanvasRenderingContext2D): boolean;
    cancel(): void;
    deactivate(): void;
}
export declare const isDragCreateTool: (name: ToolName) => name is ShapeType | LinearType;
export {};
