import type { Editor, Tool, ToolPointer } from './types.js';
/**
 * Tap to place text, or drag to set the width it wraps at. A tap on an
 * existing text element edits it.
 */
export declare class TextTool implements Tool {
    private readonly editor;
    readonly name: "text";
    readonly cursor = "text";
    private start;
    private end;
    private dragging;
    constructor(editor: Editor);
    down(p: ToolPointer): void;
    move(ps: ToolPointer[]): void;
    up(p: ToolPointer): void;
    cancel(): void;
    draw(ctx: CanvasRenderingContext2D): boolean;
}
