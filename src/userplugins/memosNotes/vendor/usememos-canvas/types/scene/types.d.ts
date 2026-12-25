/**
 * The scene format, version 1. `docs/format.md` is the normative description;
 * these types follow it. Every object may carry fields this version does not
 * know: they are kept and written back unchanged.
 */
export declare const SCENE_TYPE = "memos-canvas";
export declare const SCENE_VERSION = 1;
export type ElementType = 'freedraw' | 'rectangle' | 'ellipse' | 'diamond' | 'line' | 'arrow' | 'text' | 'image';
export interface BoundElementRef {
    id: string;
    type: string;
}
export interface ElementBase {
    id: string;
    type: string;
    x: number;
    y: number;
    width: number;
    height: number;
    /** Clockwise rotation in radians around the box center. */
    angle: number;
    /** `#rrggbb`. */
    strokeColor: string;
    /** `#rrggbb` or `transparent`. */
    backgroundColor: string;
    strokeWidth: number;
    /** 0 to 100. */
    opacity: number;
    isDeleted: boolean;
    /** Group ids from innermost to outermost. */
    groupIds: string[];
    /** Derived index of arrows and lines bound to this element; rebuilt on load. */
    boundElements: BoundElementRef[];
    /** 32-bit seed for the hand-drawn style, so rendering is deterministic. */
    seed: number;
    /** Prevents direct edits; a group containing a locked member is also protected. */
    locked: boolean;
    [key: string]: unknown;
}
/** A point of a stroke: offset from the element's x and y, and pressure from 0 to 1. */
export type StrokePoint = [dx: number, dy: number, pressure: number];
export type LinePoint = [dx: number, dy: number];
export interface FreedrawElement extends ElementBase {
    type: 'freedraw';
    points: StrokePoint[];
    simulatePressure: boolean;
}
export interface ShapeElement extends ElementBase {
    type: 'rectangle' | 'ellipse' | 'diamond';
    /** Corner radius in scene px; 0 for sharp corners. */
    roundness: number;
}
export interface Binding {
    elementId: string;
    /** A point in the bound element's unit box, 0 to 1 on each axis. */
    fixedPoint: [number, number];
    /** Distance in scene px from the bound element's edge. */
    gap: number;
}
export interface LinearElement extends ElementBase {
    type: 'line' | 'arrow';
    points: LinePoint[];
    startBinding: Binding | null;
    endBinding: Binding | null;
    endArrowhead: 'arrow' | null;
}
export type TextAlign = 'left' | 'center' | 'right';
export interface TextElement extends ElementBase {
    type: 'text';
    text: string;
    fontSize: number;
    fontFamily: string;
    textAlign: TextAlign;
    /** True when lines come from Enter only; false when the text wraps at `width`. */
    autoWidth: boolean;
    containerId: string | null;
}
export interface ImageElement extends ElementBase {
    type: 'image';
    fileId: string;
    scale: [number, number];
}
export type KnownElement = FreedrawElement | ShapeElement | LinearElement | TextElement | ImageElement;
/** Any element, including types this version does not know. */
export type CanvasElement = KnownElement | ElementBase;
export interface FileData {
    mimeType: string;
    dataURL: string;
    created: number;
    [key: string]: unknown;
}
export interface AppState {
    /** The paper color, `#rrggbb`. */
    viewBackgroundColor: string;
    zoom: number;
    scrollX: number;
    scrollY: number;
    /** Hand-drawn rendering style for this drawing. */
    handDrawn: boolean;
    [key: string]: unknown;
}
export interface Scene {
    type: typeof SCENE_TYPE;
    version: number;
    elements: CanvasElement[];
    files: Record<string, FileData>;
    appState: AppState;
    [key: string]: unknown;
}
export declare const isFreedraw: (el: CanvasElement) => el is FreedrawElement;
export declare const isShape: (el: CanvasElement) => el is ShapeElement;
export declare const isLinear: (el: CanvasElement) => el is LinearElement;
export declare const isText: (el: CanvasElement) => el is TextElement;
export declare const isImage: (el: CanvasElement) => el is ImageElement;
export declare const isKnown: (el: CanvasElement) => el is KnownElement;
