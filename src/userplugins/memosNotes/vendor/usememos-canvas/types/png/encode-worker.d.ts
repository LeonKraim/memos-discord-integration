import type { Scene } from '../scene/types.js';
/** Native codecs away from the UI thread; missing APIs or restrictive CSP use the caller's fallback. */
export declare function encodeInWorker(canvas: HTMLCanvasElement | OffscreenCanvas, scene: Scene): Promise<{
    blob: Blob;
    compressed: Uint8Array;
} | null>;
