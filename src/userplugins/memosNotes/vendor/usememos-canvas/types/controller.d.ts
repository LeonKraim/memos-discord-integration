import { type DrawEnv } from './render/draw.js';
import { type ExportOptions } from './render/export.js';
import { type SvgOptions } from './render/svg.js';
import { type Viewport } from './render/viewport.js';
import { type Alignment, type Distribution, type SelectionLayoutState } from './scene/arrange.js';
import { type Reorder } from './scene/ops.js';
import { Store } from './scene/store.js';
import { type CanvasCheckpoint } from './scene/checkpoint.js';
import { type CanvasElement, type Scene } from './scene/types.js';
import { type Stats } from './stats.js';
import type { Editor, Style, Tool, ToolName } from './tools/types.js';
export interface CanvasTheme {
    /** Paper color of new drawings. */
    paper?: string;
    /** Default color for strokes and text of new elements. */
    text?: string;
    /** Up to eight colors offered by the caller's palette; informative for the package. */
    palette?: string[];
    /** Selection outline color. */
    selection?: string;
    /** Resize handle color. */
    handle?: string;
}
export interface ChangeMeta {
    elementCount: number;
    /** Size of the serialized scene in bytes. */
    size: number;
}
/** A recoverable operation failure; the host owns its user-facing message. */
export interface CanvasError {
    operation: 'insert-image' | 'load-image' | 'load-font' | 'export-png' | 'export-svg';
    cause: unknown;
    fileId?: string;
    font?: string;
}
export interface CanvasOptions {
    /** The scene to open. Without one, a new drawing starts with the theme's paper. */
    initialScene?: Scene | null;
    theme?: CanvasTheme;
    /** Tools the user may switch to. All tools when omitted. */
    tools?: readonly ToolName[] | ToolSet;
    /** CSS font family for text. */
    fontFamily?: string;
    /** Called at most every 250 ms after the scene changes. */
    onChange?: (scene: Scene, meta: ChangeMeta) => void;
    /** Recoverable content/baseline changes, coalesced at most every 250 ms; excludes unfinished pointer edits. */
    onCheckpoint?: (checkpoint: CanvasCheckpoint) => void;
    onToolChange?: (tool: ToolName) => void;
    onSelectionChange?: (ids: string[]) => void;
    /** Reports failures, including native drop/paste. Direct API calls still reject or throw. */
    onError?: (error: CanvasError) => void;
    /** Focus the surface on mount, and give focus back on destroy. */
    autoFocus?: boolean;
    /** Viewing mode: editing commands are unavailable; pan, zoom, copy and export remain available. */
    readOnly?: boolean;
    /** Text direction for text elements; the package has no strings. */
    dir?: 'ltr' | 'rtl';
    /** Accessible name of the drawing surface. */
    ariaLabel?: string;
    /** Snap moved elements to other elements' edges and centers. Default true. */
    snapping?: boolean;
}
export declare const ALL_TOOLS: readonly ToolName[];
/** Named tool sets (S7): `simple` for quick notes by hand, `full` for everything. */
export type ToolSet = 'simple' | 'full';
export declare const TOOL_SETS: Record<ToolSet, readonly ToolName[]>;
interface ResolvedTheme {
    paper: string;
    text: string;
    selection: string;
    handle: string;
    palette: string[];
}
/**
 * The drawing surface: owns the DOM, the store, the viewport, the tools and
 * the render loop. `createCanvas` wraps it in the public handle.
 */
export declare class Controller implements Editor {
    private readonly host;
    private options;
    readonly root: HTMLDivElement;
    readonly store: Store;
    readonly stats: Stats;
    style: Style;
    fontFamily: string;
    theme: ResolvedTheme;
    snapping: boolean;
    readonly images: Map<string, CanvasImageSource | null>;
    private readonly staticCanvas;
    private readonly interactiveCanvas;
    private readonly dispatcher;
    private readonly tools;
    private enabledTools;
    private toolName;
    private view;
    private width;
    private height;
    private dpr;
    private selection;
    private hidden;
    private frame;
    private renderAll;
    private renderInteractive;
    private interactiveVisible;
    private lastFrameTime;
    private pendingLatency;
    private busy;
    private gestureView;
    private previewBase;
    private wheelTimer;
    private changeTimer;
    private checkpointTimer;
    private lastCheckpoint;
    private spaceDown;
    private readOnly;
    /** Invalidates pending edits when viewing mode or the open drawing changes. */
    private editEpoch;
    private isNew;
    private previousFocus;
    private disposers;
    private destroyed;
    private overlay;
    private lastPaste;
    /** True from a pointer down that only closed the text overlay until that pointer is up. */
    private swallow;
    readonly dir: 'ltr' | 'rtl';
    constructor(host: HTMLElement, options: CanvasOptions);
    viewport(): Viewport;
    getSelection(): ReadonlySet<string>;
    /** Ids of the live elements in the same outermost group as `id`, itself included. */
    groupMembers(id: string): string[];
    /** Selects elements; an element in a group brings its whole outermost group. */
    setSelection(ids: Iterable<string>): void;
    setHidden(ids: Iterable<string>): void;
    editText(el: CanvasElement, isNew: boolean): void;
    /** Closes the text overlay, keeping what was typed. */
    commitText(): void;
    /** Closing text can invoke host focus callbacks that suspend editing or open another scene. */
    private finishTextForEdit;
    isEditingText(): boolean;
    setCursor(cursor: string | null): void;
    tolerance(pointerType: string): number;
    get tool(): Tool;
    getTool(): ToolName;
    setTool(name: ToolName): void;
    setTools(tools: readonly ToolName[] | ToolSet | undefined): void;
    isToolEnabled(name: ToolName): boolean;
    setReadOnly(readOnly: boolean): void;
    isReadOnly(): boolean;
    setOptions(options: Partial<CanvasOptions>): void;
    requestRender(all?: boolean): void;
    private scheduleFrame;
    drawEnv(): DrawEnv;
    private renderFrame;
    private context;
    /** Draws every element on the static layer at the current viewport. */
    drawStatic(): void;
    private imageSources;
    private reportError;
    /** Decodes current scene images, replacing cached sources when their bytes change. */
    loadImages(): void;
    /**
     * Inserts a picture: downscaled to at most 1440 px, stored in `files`,
     * placed at `at` (scene px) or in the middle of the view, at most 80% of
     * the view, and selected. With `background`, it goes below everything at
     * its stored size, as the picture of a drawing made on top of it.
     * Resolves to the new element's id.
     */
    insertImage(blob: Blob, opts?: {
        at?: [number, number];
        background?: boolean;
    }): Promise<string | null>;
    private imageFiles;
    private drop;
    private paste;
    private clipboardSelection;
    /** Native shortcuts use ClipboardEvent, so they do not require async clipboard permissions. */
    private copy;
    private cutContent;
    private writeSelection;
    copySelection(): Promise<boolean>;
    cutSelection(): Promise<boolean>;
    pasteSelection(): Promise<string[]>;
    private pasteText;
    private fontsSeen;
    private failedFonts;
    private settledFontFamilies;
    private reflowText;
    private refreshTextMetrics;
    /** Asks the browser for each font the drawing uses; lays out and draws again when one arrives. */
    private loadFonts;
    private drawInteractive;
    /** While panning or zooming, moves the static layer with a CSS transform instead of redrawing it. */
    private previewViewport;
    /** Apply the latest input once per frame, alongside the selection/text overlay. */
    private applyPreview;
    private endPreview;
    private resize;
    get size(): {
        width: number;
        height: number;
    };
    private applyPaper;
    private toToolPointer;
    private toolDown;
    private toolMove;
    private toolUp;
    private toolCancel;
    private gestureStart;
    private gestureMove;
    private gestureEnd;
    private wheel;
    private isTyping;
    private keyDown;
    /** Delete, duplicate, select all and nudge. Returns true when the key was used. */
    private selectionKey;
    /** The selected live elements in drawing order. */
    selectedElements(): CanvasElement[];
    /** A locked member protects the complete selection, including groups expanded by setSelection. */
    hasLockedSelection(): boolean;
    deleteSelection(): void;
    /** Puts the selected elements in a new outermost group (S4). */
    groupSelection(): void;
    /** Removes the selection's outermost group. */
    ungroupSelection(): void;
    reorderSelection(how: Reorder): void;
    /** Changes locks as a separate edit after finishing text and cancelling unfinished input. With no ids, all elements. */
    setLocked(ids: readonly string[] | null, locked: boolean): number;
    /** Copies the selection 10 px down and right, above everything, and selects the copies. */
    duplicateSelection(): void;
    moveSelection(dx: number, dy: number): void;
    getSelectionLayoutState(): SelectionLayoutState;
    alignSelection(alignment: Alignment): void;
    distributeSelection(direction: Distribution): void;
    /** Clockwise radians around the selection center, one undo step. */
    rotateSelection(radians: number): void;
    /** Applies style fields to the selected elements as one history entry. */
    applyStyle(style: Partial<Style>): void;
    /** Extra key handling installed by tools and handle methods (selection commands). */
    handleKey: ((e: KeyboardEvent) => boolean) | null;
    private keyUp;
    private releasePan;
    private focusSurface;
    undo(): void;
    redo(): void;
    private pruneSelection;
    /** The scene with the current viewport in `appState`. */
    getScene(): Scene;
    /** Passive recovery read: completed pointer content, live native text, and the accepted baseline. */
    getCheckpoint(): CanvasCheckpoint;
    /** Restore validated recovery content and its baseline with fresh history and no active text field. */
    restoreCheckpoint(value: CanvasCheckpoint): void;
    setScene(scene: Scene): void;
    isNewDrawing(): boolean;
    setTheme(theme: CanvasTheme | undefined): void;
    zoomToFit(): void;
    zoomTo(zoom: number): void;
    setViewport(v: Viewport): void;
    private scheduleChange;
    private resetCheckpointNotification;
    private scheduleCheckpoint;
    /** Size in bytes of the scene as it is stored in the PNG. */
    serializedSize(scene: Scene): number;
    readonly imageLoads: Map<string, Promise<CanvasImageSource | null>>;
    /** The drawing as SVG (S6), with text as text. */
    exportSvg(options?: SvgOptions): string;
    /** Turns the hand-drawn style on or off for this drawing (S2); one undo step. */
    setHandDrawn(on: boolean): void;
    exportPng(options?: ExportOptions): Promise<Blob>;
    private listen;
    addDisposer(fn: () => void): void;
    destroy(): void;
}
export {};
