import { type Box } from '../geometry/vec.js';
import { type CanvasElement, type FreedrawElement, type LinearElement, type Scene, type ShapeElement } from '../scene/types.js';
export type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export interface DrawEnv {
    /** Decoded images by file id; a missing or null entry draws a placeholder. */
    images: ReadonlyMap<string, CanvasImageSource | null>;
    handDrawn: boolean;
    /** Elements not to draw, such as the text being edited. */
    hidden?: ReadonlySet<string>;
}
/**
 * The filled outline of a freehand stroke, in the element's own coordinates.
 * Cached per points array, so moving a stroke (a new element object sharing
 * its points) does not recompute the outline.
 */
export declare function freedrawPath(el: FreedrawElement): Path2D;
/** The hand-drawn outline of a shape, line or arrow body, in the element's own coordinates. Cached per element object. */
export declare function sketchPath(el: ShapeElement | LinearElement): Path2D;
/** The two short strokes of an arrowhead at (x, y), pointing along (dx, dy). */
export declare function arrowheadPoints(x: number, y: number, dx: number, dy: number, strokeWidth: number): [[number, number], [number, number]];
/** Font ascent and descent, for placing each line's baseline as CSS does (half-leading). */
export declare function fontMetrics(ctx: Ctx, font: string, fontSize: number): {
    ascent: number;
    descent: number;
};
/** Forgets cached font metrics, after fonts finish loading. */
export declare const clearFontMetrics: () => void;
/** Draws one element. The context's transform maps scene coordinates. */
export declare function drawElement(ctx: Ctx, el: CanvasElement, env: DrawEnv): void;
/** Draws every visible element of the scene that intersects `visible` (scene coordinates). */
export declare function drawElements(ctx: Ctx, scene: Scene, env: DrawEnv, visible: Box | null): number;
