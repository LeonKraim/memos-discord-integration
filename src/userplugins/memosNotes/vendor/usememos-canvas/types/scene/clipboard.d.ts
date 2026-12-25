import { type CanvasElement, type FileData, type Scene } from './types.js';
export declare const CLIPBOARD_TYPE = "memos-canvas-clipboard";
export declare const CLIPBOARD_MIME = "application/x-memos-canvas";
export interface ClipboardContent {
    type: typeof CLIPBOARD_TYPE;
    version: 1;
    elements: CanvasElement[];
    files: Record<string, FileData>;
}
/** A selection carries its own image bytes, never the rest of the drawing. */
export declare function selectionContent(scene: Scene, ids: ReadonlySet<string>): ClipboardContent | null;
/** This transfer envelope is separate from the frozen version 1 PNG scene format. */
export declare function readClipboard(text: string): ClipboardContent | null;
/** Fresh ids for all relationships and image files; seeds and unknown metadata keep the drawing's appearance. */
export declare function pasteContent(scene: Scene, content: ClipboardContent, at: [number, number]): {
    scene: Scene;
    ids: string[];
};
