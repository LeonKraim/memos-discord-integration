/**
 * Turns pointer events into tool strokes and pan or pinch gestures.
 *
 * - One finger, the mouse's main button, or a pen uses the active tool.
 * - A pen always draws. While a pen is down, touch input is ignored (palm
 *   rejection), and a pen landing cancels a touch stroke younger than
 *   300 ms (the palm landed first).
 * - A second finger within 150 ms of the first cancels the stroke and the
 *   two fingers pan and pinch; a second finger later ends the stroke first.
 * - The middle mouse button, or any pointer while the caller's pan mode is
 *   on (space held, hand tool), pans.
 */
export interface PointerSample {
    /** Screen position relative to the drawing surface, in CSS px. */
    sx: number;
    sy: number;
    pressure: number;
    pointerType: string;
    timeStamp: number;
    shiftKey: boolean;
    altKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
}
export interface GestureUpdate {
    /** Centroid of the gesture's pointers at its start and now, in screen px. */
    startX: number;
    startY: number;
    x: number;
    y: number;
    /** Distance between two pointers now divided by at the start; 1 for one pointer. */
    scale: number;
}
export interface PointerCallbacks {
    toolDown(s: PointerSample): void;
    toolMove(samples: PointerSample[]): void;
    toolUp(s: PointerSample): void;
    toolCancel(): void;
    gestureStart(): void;
    gestureMove(g: GestureUpdate): void;
    gestureEnd(): void;
    hover(s: PointerSample): void;
    /** True while pointers should pan instead of using the tool. */
    panMode(): boolean;
    /** Called on every pointer down, before anything else. */
    activity?(): void;
}
export declare const SECOND_FINGER_MS = 150;
export declare const PALM_FIRST_MS = 300;
export declare class PointerDispatcher {
    private readonly target;
    private readonly cb;
    private pointers;
    private pens;
    private mode;
    private toolPointer;
    private toolType;
    private toolStart;
    private lastToolSample;
    private gesturePointers;
    private gestureStartCentroid;
    private gestureStartDistance;
    private disposers;
    constructor(target: HTMLElement, cb: PointerCallbacks);
    dispose(): void;
    /** Cancels tool work (or ends a pan), clears captures and returns whether an action was active. */
    reset(): boolean;
    private sample;
    private local;
    private down;
    /** A sample at the tracked position of a pointer, for ending a stroke from another pointer's event. */
    private lastSampleFor;
    private startGesture;
    private centroid;
    private spread;
    private rebaseline;
    private move;
    /** Remove tracking before callbacks or capture release can re-enter the dispatcher. */
    private finishTool;
    private up;
}
