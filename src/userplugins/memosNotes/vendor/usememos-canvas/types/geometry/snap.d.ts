import type { Box } from './vec.js';
import type { CanvasElement } from '../scene/types.js';
/** Elements others snap to: shapes, text and images; not strokes, lines or arrows. */
export declare const isSnapTarget: (el: CanvasElement) => boolean;
/** A guide line drawn while snapping: vertical at `x` from `from` to `to`, or horizontal at `y`. */
export type Guide = {
    axis: 'x';
    at: number;
    from: number;
    to: number;
} | {
    axis: 'y';
    at: number;
    from: number;
    to: number;
};
/**
 * Snaps a moving box to the edges and centers of other boxes: returns the
 * correction to add to the move, per axis, within `threshold` scene px.
 */
export declare function snapBox(moving: Box, others: readonly Box[], threshold: number): {
    dx: number;
    dy: number;
    guides: Guide[];
};
/** Snaps a point (a corner being dragged) to the edges and centers of other boxes. */
export declare function snapPoint(x: number, y: number, others: readonly Box[], threshold: number): {
    x: number;
    y: number;
    guides: Guide[];
};
/** Draws guides on the interactive layer. */
export declare function drawGuides(ctx: CanvasRenderingContext2D, guides: readonly Guide[], color: string, zoom: number): void;
