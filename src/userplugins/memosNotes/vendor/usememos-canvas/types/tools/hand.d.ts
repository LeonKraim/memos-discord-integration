import type { Tool } from './types.js';
/** Pans with any pointer; the pointer dispatcher does the panning while this tool is active. */
export declare class HandTool implements Tool {
    readonly name: "hand";
    readonly cursor = "grab";
    down(): void;
    move(): void;
    up(): void;
    cancel(): void;
}
