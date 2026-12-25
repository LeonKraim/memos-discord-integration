import type { Box } from '../geometry/vec.js';
/** Screen = (scene + scroll) × zoom. */
export interface Viewport {
    scrollX: number;
    scrollY: number;
    zoom: number;
}
export declare const MIN_ZOOM = 0.25;
export declare const MAX_ZOOM = 4;
export declare const clampZoom: (z: number) => number;
export declare const sceneToScreen: (v: Viewport, x: number, y: number) => [number, number];
export declare const screenToScene: (v: Viewport, sx: number, sy: number) => [number, number];
/** Zooms to `zoom` keeping the scene point under the screen point (sx, sy) in place. */
export declare function zoomAt(v: Viewport, zoom: number, sx: number, sy: number): Viewport;
/** The viewport that shows `box` centered in a screen of the given size, with padding in screen px. */
export declare function fitBox(box: Box | null, width: number, height: number, opts?: {
    padding?: number;
    maxZoom?: number;
}): Viewport;
/** The scene area visible in a screen of the given size. */
export declare const visibleBox: (v: Viewport, width: number, height: number) => Box;
