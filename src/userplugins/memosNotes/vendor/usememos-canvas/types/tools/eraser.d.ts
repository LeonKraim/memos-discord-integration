import type { Editor, Tool, ToolPointer } from './types.js';
/**
 * Removes whole elements whose ink passes under the pointer. One gesture is
 * one history entry. The path between samples is checked in steps of half
 * the tolerance, so a fast stroke does not skip an element.
 */
export declare class EraserTool implements Tool {
    private readonly editor;
    readonly name: "eraser";
    readonly cursor = "cell";
    private last;
    private trail;
    private active;
    constructor(editor: Editor);
    down(p: ToolPointer): void;
    move(ps: ToolPointer[]): void;
    private eraseAt;
    up(p: ToolPointer): void;
    cancel(): void;
    deactivate(): void;
    draw(ctx: CanvasRenderingContext2D): boolean;
}
