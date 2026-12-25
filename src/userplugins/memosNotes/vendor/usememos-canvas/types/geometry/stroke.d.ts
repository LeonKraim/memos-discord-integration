import type { StrokePoint } from '../scene/types.js';
/**
 * The outline of a freehand stroke: from pointer samples with pressure to
 * one closed polygon whose width follows pressure (or speed, when pressure
 * is simulated). Written for this package; see docs/architecture.md,
 * "Stroke outline". Deterministic: the same input gives the same polygon.
 */
/** The diameter of a stroke at full pressure, from the element's stroke width (1, 2 or 4). */
export declare const strokeDiameter: (strokeWidth: number) => number;
export interface OutlineOptions {
    /** Diameter at full pressure, in scene px. */
    size: number;
    /** Derive pressure from speed instead of the samples. */
    simulatePressure: boolean;
    /** 0 to 1: how far each point is pulled toward the previous one. */
    streamline?: number;
}
interface Sample {
    x: number;
    y: number;
    p: number;
}
/** Step 1: drop samples closer than 1 px and pull each point toward the previous one. */
export declare function filterSamples(points: readonly StrokePoint[], streamline?: number): Sample[];
/** Step 2: the radius at each sample. */
export declare function sampleRadii(samples: readonly Sample[], opts: OutlineOptions): number[];
/**
 * Steps 3 and 4: the stroke's outline as a flat list of polygon coordinates
 * `[x0, y0, x1, y1, ...]`, rounded to two decimals.
 */
export declare function strokeOutline(points: readonly StrokePoint[], opts: OutlineOptions): number[];
/** Builds a smooth closed path through the polygon with quadratic curves through midpoints. */
export declare function tracePolygon(ctx: {
    moveTo(x: number, y: number): void;
    quadraticCurveTo(cx: number, cy: number, x: number, y: number): void;
    closePath(): void;
}, poly: readonly number[]): void;
export {};
