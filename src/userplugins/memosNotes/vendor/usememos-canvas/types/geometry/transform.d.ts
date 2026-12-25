import { type CanvasElement } from '../scene/types.js';
import { type Box } from './vec.js';
/** Canonical clockwise radians in [0, 2π); whole turns are exact no-ops. */
export declare function normalizeAngle(angle: number): number;
/** Rotate around a scene-space pivot while preserving local geometry and unknown fields. */
export declare function rotateElement<T extends CanvasElement>(el: T, cx: number, cy: number, radians: number): T;
/** Moves an element by (dx, dy). Points are relative, so only the origin changes. */
export declare function translateElement<T extends CanvasElement>(el: T, dx: number, dy: number): T;
/**
 * Scales an element about the anchor (ax, ay) by (sx, sy). Negative factors
 * mirror. Shapes, text and images keep a positive box; strokes, lines and
 * arrows scale their points. The angle is kept, and the box center moves
 * with the scale.
 */
export declare function scaleElement<T extends CanvasElement>(el: T, ax: number, ay: number, sx: number, sy: number): T;
/** True when the segment from a to b crosses or lies inside the box. */
export declare function segmentIntersectsBox(ax: number, ay: number, bx: number, by: number, box: Box): boolean;
/** The outline of an element as absolute points, rotation applied; null for types drawn as a box. */
export declare function elementOutline(el: CanvasElement): {
    points: [number, number][];
    closed: boolean;
} | null;
/**
 * True when a marquee box selects the element: the element lies entirely
 * inside it, or its ink crosses it (a filled shape also when the box is
 * inside the fill).
 */
export declare function elementIntersectsBox(el: CanvasElement, box: Box): boolean;
/** The box around several elements, rotation included. */
export declare function selectionBox(elements: readonly CanvasElement[]): Box | null;
