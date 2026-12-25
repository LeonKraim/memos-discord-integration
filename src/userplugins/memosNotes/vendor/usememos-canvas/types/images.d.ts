import type { FileData } from './scene/types.js';
/** Longest side of a stored image, in px. */
export declare const MAX_IMAGE_SIDE = 1440;
export declare const JPEG_QUALITY = 0.85;
export interface PreparedImage {
    file: FileData;
    width: number;
    height: number;
    /** The decoded, downscaled image, ready to draw. */
    source: CanvasImageSource;
}
/** Loads an image from a URL (a data URL from the scene, or an object URL). */
export declare function loadImage(src: string): Promise<HTMLImageElement>;
/**
 * Decodes a picture, downscales it to at most 1440 px on the longest side,
 * and encodes it as JPEG at quality 0.85 when it has no transparency, PNG
 * otherwise. Never upscales.
 */
export declare function prepareImage(blob: Blob, now?: number): Promise<PreparedImage>;
