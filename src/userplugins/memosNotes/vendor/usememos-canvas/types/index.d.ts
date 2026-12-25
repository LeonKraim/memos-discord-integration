import { type CanvasOptions, type CanvasTheme, Controller, type ToolSet } from './controller.js';
import type { ExportOptions } from './render/export.js';
import type { SvgOptions } from './render/svg.js';
import type { Viewport } from './render/viewport.js';
import type { Alignment, Distribution, SelectionLayoutState } from './scene/arrange.js';
import { type SelectionStyle } from './scene/selection-style.js';
import type { Scene } from './scene/types.js';
import type { CanvasCheckpoint } from './scene/checkpoint.js';
import type { Style, ToolName } from './tools/types.js';
export type { CanvasError, CanvasOptions, CanvasTheme, ChangeMeta } from './controller.js';
export { ALL_TOOLS, TOOL_SETS } from './controller.js';
export type { ToolSet } from './controller.js';
export type { Viewport } from './render/viewport.js';
export { MAX_ZOOM, MIN_ZOOM } from './render/viewport.js';
export { createScene, normalizeScene } from './scene/scene.js';
export { HISTORY_LIMIT, Store } from './scene/store.js';
export * from './scene/types.js';
export { strokeDiameter, strokeOutline } from './geometry/stroke.js';
export { CHUNK_KEYWORD, exportableScene, insertSceneChunk, parseScene, readSceneChunk, readScenePng, serializeScene, writeScenePng } from './png/index.js';
export type { ParseResult, ReadFailure } from './png/index.js';
export { drawingFileName, exportLayout } from './render/export.js';
export type { ExportLayout, ExportOptions } from './render/export.js';
export { sceneToSvg } from './render/svg.js';
export type { SvgOptions } from './render/svg.js';
export type { Style, ToolName } from './tools/types.js';
export type { SelectionStyle } from './scene/selection-style.js';
export type { CanvasCheckpoint } from './scene/checkpoint.js';
export type { Alignment, Distribution, SelectionLayoutState } from './scene/arrange.js';
export { LINE_HEIGHT, layoutText } from './text/layout.js';
export { normalizeColor } from './color.js';
export { MAX_IMAGE_SIDE } from './images.js';
export type { TextLayout } from './text/layout.js';
/** Diagnostics: recent measurements in ms, as percentiles. */
export interface CanvasStats {
    latencyP95: number;
    latencySamples: number;
    frameIntervalP95: number;
    frameIntervalSamples: number;
    staticDrawP95: number;
    /** Drawing time per frame during a stroke or gesture, p95, in ms. */
    frameWorkP95: number;
}
/** The imperative API of a mounted canvas. The React component's handle is the same object.
 * Editing commands, including defaults and history, are no-ops while read-only.
 * Selection edits, including style defaults, are no-ops if any selected element is locked.
 */
export interface CanvasHandle {
    /** The current scene, with the viewport in `appState`. */
    getScene(): Scene;
    /** Recoverable content and its accepted baseline; does not commit input or include cancelable pointer previews. */
    getCheckpoint(): CanvasCheckpoint;
    /** Validate and restore a checkpoint with fresh history and its dirty/clean baseline. */
    restoreCheckpoint(checkpoint: CanvasCheckpoint): void;
    /** Opens a scene: clears history, fits the content in view. */
    setScene(scene: Scene): void;
    /** Exports an opaque PNG of the content at 2x with the scene embedded. Name it with `drawingFileName()`. */
    exportPng(options?: ExportOptions): Promise<Blob>;
    /** The drawing as an SVG document: vector shapes, text as text, images embedded. */
    exportSvg(options?: SvgOptions): string;
    /** Turns the hand-drawn style on or off for this drawing; stored in the scene, one undo step. */
    setHandDrawn(on: boolean): void;
    undo(): void;
    redo(): void;
    /** History availability in the current mode; false while read-only, without clearing history. */
    canUndo(): boolean;
    canRedo(): boolean;
    setTool(tool: ToolName): void;
    getTool(): ToolName;
    /** Style for new elements and selection, one undo step; unchanged while read-only or a selected element is locked. */
    setStyle(style: Partial<Style>): void;
    getStyle(): Style;
    /** Shared visual styles of selected elements: null for mixed, omitted when not applicable. Defaults stay in getStyle(). */
    getSelectionStyle(): SelectionStyle;
    /**
     * Inserts a picture, downscaled to at most 1440 px (JPEG at 0.85, or PNG
     * when it has transparency), and selects it. With `background: true` it
     * goes below everything at its stored size. Resolves to the element id.
     */
    insertImage(blob: Blob, options?: {
        at?: [number, number];
        background?: boolean;
    }): Promise<string | null>;
    /** Closes the text editor if it is open, keeping the text. Call before `exportPng` or `getScene` from a toolbar button. */
    commitText(): void;
    /** Ids of the selected elements. */
    getSelection(): string[];
    /** Selects elements by id (switches to the select tool when nonempty and editing is enabled). */
    setSelection(ids: string[]): void;
    deleteSelection(): void;
    /** Groups the selection (Ctrl or Cmd+G); ungroup with Ctrl or Cmd+Shift+G. */
    groupSelection(): void;
    ungroupSelection(): void;
    /** Changes the drawing order of the selection (Ctrl or Cmd with [ and ], Shift for back and front). */
    reorderSelection(how: 'forward' | 'backward' | 'front' | 'back'): void;
    /** Locks or unlocks elements; null means every element. Finishes text and cancels unfinished input before a separate undo step. Returns how many changed. */
    setLocked(ids: string[] | null, locked: boolean): number;
    /** Copies the selection 10 px down and right and selects the copies. */
    duplicateSelection(): void;
    /** Write selected elements and their images to the system clipboard. Returns false when unavailable or empty. */
    copySelection(): Promise<boolean>;
    /** Copy, then remove as one undo step. No removal if writing fails, content changes, or selection contains locked elements. */
    cutSelection(): Promise<boolean>;
    /** Paste this engine's copied elements at the view center; repeat pastes offset by 20 screen px. Returns the new selection, or [] on failure. */
    pasteSelection(): Promise<string[]>;
    /** Rotate by clockwise radians around the selection center, one undo step. Locked/unknown selections and read-only canvases are unchanged. */
    rotateSelection(radians: number): void;
    /** Count groups as single items and report which arrangement actions are available. */
    getSelectionLayoutState(): SelectionLayoutState;
    /** Align at least two editable items against their combined bounds; groups move together, one undo step. */
    alignSelection(alignment: Alignment): void;
    /** Equal horizontal or vertical gaps for at least three editable items, keeping the first and last fixed. No-op without enough room. */
    distributeSelection(direction: Distribution): void;
    zoomToFit(): void;
    /** Zooms around the center of the view; 1 is 100%. */
    zoomTo(zoom: number): void;
    getViewport(): Viewport;
    /** True when the scene has no elements. */
    isEmpty(): boolean;
    /** True when the scene changed since it was opened or last marked saved. */
    isDirty(): boolean;
    markSaved(): void;
    setTheme(theme: CanvasTheme | undefined): void;
    /** Finish active text, cancel unfinished input and suspend editing while preserving history. */
    setReadOnly(readOnly: boolean): void;
    /** The tools users may switch to: a list, or the `simple` or `full` set. */
    setTools(tools: readonly ToolName[] | ToolSet | undefined): void;
    focus(): void;
    getStats(): CanvasStats;
    resetStats(): void;
    destroy(): void;
}
export declare function buildHandle(c: Controller): CanvasHandle;
/** Mounts a drawing surface into `element` and returns its handle. */
export declare function createCanvas(element: HTMLElement, options?: CanvasOptions): CanvasHandle;
