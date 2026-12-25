/**
 * The hand-drawn style (S2): wobbled outlines from a per-element seed,
 * solid fills, no hachure. Each edge is drawn twice with slightly different
 * offsets. Deterministic: the same seed draws the same lines. The functions
 * write into any path sink (a `Path2D`, a canvas context, or the SVG path
 * builder), so the canvas and SVG export draw the same wobble.
 */
export interface PathSink {
    moveTo(x: number, y: number): void;
    lineTo(x: number, y: number): void;
    quadraticCurveTo(cx: number, cy: number, x: number, y: number): void;
}
/** A 32-bit xorshift generator returning numbers in [0, 1). */
export declare function random(seed: number): () => number;
/** A straight line drawn twice with a wobble. */
export declare function sketchLine(sink: PathSink, x1: number, y1: number, x2: number, y2: number, seed: number): void;
/** A closed polygon's outline, each edge drawn twice with a wobble. */
export declare function sketchPolygon(sink: PathSink, pts: readonly [number, number][], seed: number): void;
/** An ellipse's outline as two overlapping wobbled polylines of 64 points. */
export declare function sketchEllipse(sink: PathSink, cx: number, cy: number, rx: number, ry: number, seed: number): void;
/** Builds an SVG path `d` string; numbers rounded to two decimals. */
export declare class SvgPath implements PathSink {
    private parts;
    private static n;
    moveTo(x: number, y: number): void;
    lineTo(x: number, y: number): void;
    quadraticCurveTo(cx: number, cy: number, x: number, y: number): void;
    closePath(): void;
    toString(): string;
}
