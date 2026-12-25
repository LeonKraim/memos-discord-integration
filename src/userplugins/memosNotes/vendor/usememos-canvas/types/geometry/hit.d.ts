import { type CanvasElement } from '../scene/types.js';
/**
 * The point on the ellipse x²/a² + y²/b² = 1 nearest to (px, py), by
 * iterating on the evolute of the ellipse. Three iterations are accurate to
 * well under a pixel for any ellipse the canvas draws.
 */
export declare function nearestOnEllipse(px: number, py: number, a: number, b: number): [number, number];
/** Distance from a point to an ellipse's outline; negative inside. */
export declare function ellipseDistance(px: number, py: number, cx: number, cy: number, a: number, b: number): number;
/** Distance from a point to a polygon's outline; negative inside. */
export declare function polygonDistance(px: number, py: number, pts: readonly [number, number][]): number;
/** The corners of a diamond in its own box. */
export declare const diamondPoints: (x: number, y: number, w: number, h: number) => [number, number][];
/** Distance from a point to a rounded rectangle's outline; negative inside. */
export declare function rectDistance(px: number, py: number, x: number, y: number, w: number, h: number, radius?: number): number;
/**
 * Distance from a scene point to the element's ink: 0 or negative means the
 * point is on it. Rotation is honored.
 */
export declare function distanceToElement(el: CanvasElement, sx: number, sy: number): number;
/** True when the scene point is within `tolerance` scene px of the element's ink. */
export declare const hitElement: (el: CanvasElement, x: number, y: number, tolerance: number) => boolean;
/** The topmost live, unlocked element within `tolerance` of the point, or null. */
export declare function topmostAt(elements: readonly CanvasElement[], x: number, y: number, tolerance: number): CanvasElement | null;
