import type { Editor, Tool, ToolPointer } from './types.js';
/** The pressure samples decide whether pressure is simulated: 0 or constant over the first five means the device reports none. */
export declare function needsSimulatedPressure(pointerType: string, pressures: readonly number[]): boolean | null;
export declare class PenTool implements Tool {
    private readonly editor;
    readonly name: "pen";
    readonly cursor = "crosshair";
    private points;
    private pressures;
    private simulate;
    private decided;
    private origin;
    private pointerType;
    private active;
    constructor(editor: Editor);
    down(p: ToolPointer): void;
    private add;
    move(ps: ToolPointer[]): void;
    up(p: ToolPointer): void;
    cancel(): void;
    draw(ctx: CanvasRenderingContext2D): boolean;
}
