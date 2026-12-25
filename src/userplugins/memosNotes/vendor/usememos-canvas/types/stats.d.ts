/** A fixed-size buffer of recent measurements, for `getStats()`, the test page's measurement panel and the perf tests. */
export declare class Samples {
    private readonly limit;
    private values;
    constructor(limit?: number);
    push(v: number): void;
    clear(): void;
    get count(): number;
    /** The value below which `p` (0 to 1) of the samples fall. */
    percentile(p: number): number;
    all(): number[];
}
export interface Stats {
    /** Pointer event to the end of the animation frame that drew it, in ms. */
    latency: Samples;
    /** Time between animation frames while a gesture or stroke is in progress, in ms. */
    frameInterval: Samples;
    /** Time to redraw the static layer, in ms. */
    staticDraw: Samples;
    /** Time spent drawing in each animation frame while a stroke or gesture is in progress, in ms. */
    frameWork: Samples;
}
export declare const createStats: () => Stats;
