import { type CanvasElement, type Scene } from './types.js';
/** Rotate the complete selection as one rigid arrangement; never partially rotate locked/unknown selections. */
export declare function rotateElements(scene: Scene, ids: ReadonlySet<string>, radians: number, pivot?: [number, number]): Scene;
/** Pure edits on a scene. Each returns a new scene that shares unchanged elements. */
export declare function addElements(scene: Scene, elements: CanvasElement[], at?: 'top' | 'bottom'): Scene;
/** Replaces elements by id. */
export declare function replaceElements(scene: Scene, replacements: ReadonlyMap<string, CanvasElement>): Scene;
export declare function removeElements(scene: Scene, ids: ReadonlySet<string>): Scene;
export declare const findElement: (scene: Scene, id: string) => CanvasElement | undefined;
export type Reorder = 'forward' | 'backward' | 'front' | 'back';
/**
 * Moves elements in the drawing order. Forward and backward step each
 * selected run past the next unselected element that is not deleted; front
 * and back move the selection to the end or the start, keeping its order.
 */
export declare function reorderElements(scene: Scene, ids: ReadonlySet<string>, how: Reorder): Scene;
