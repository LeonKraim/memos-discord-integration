import { type AppState, type CanvasElement, type ElementBase, type FreedrawElement, type LinearElement, type Scene } from './types.js';
/** Rounds to two decimals, the precision coordinates are stored with. */
export declare const round2: (n: number) => number;
/** A short random id, unique within a scene for all practical purposes. */
export declare function randomId(length?: number): string;
/** A random 31-bit integer seed. */
export declare function randomSeed(): number;
export declare function defaultAppState(paper?: string): AppState;
export declare function createScene(paper?: string): Scene;
/** The common fields of a new element. */
export declare function baseElement(type: string, x: number, y: number, style?: Partial<ElementBase>): ElementBase;
/**
 * Moves the origin of a point list to the top left of the points' bounds,
 * so that `x`, `y`, `width` and `height` describe the box the points occupy.
 */
export declare function normalizeFreedraw(el: FreedrawElement): FreedrawElement;
/** Like `normalizeFreedraw`, for lines and arrows. */
export declare function normalizeLinear(el: LinearElement): LinearElement;
/**
 * Rebuilds every element's `boundElements` from the arrows' and lines'
 * bindings, and drops bindings to elements that do not exist. The bindings
 * on the arrows are the truth (docs/format.md, rule 5). Returns the same
 * array when nothing changes.
 */
export declare function rebuildBoundElements(elements: CanvasElement[]): CanvasElement[];
/** Fills the fields version 1 requires on every element when a reader finds them missing. */
export declare function fillElementDefaults(el: CanvasElement): CanvasElement;
/** Normalizes a scene the way readers and writers both do: defaults filled, the bound index rebuilt. */
export declare function normalizeScene(scene: Scene): Scene;
/** The elements that are drawn: not deleted. */
export declare const liveElements: (scene: Scene) => CanvasElement[];
