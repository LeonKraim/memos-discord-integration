import type { Scene } from '../scene/types.js';
import type { ParseResult } from './serialize.js';
export type { ParseResult, ReadFailure } from './serialize.js';
export { exportableScene, parseScene, serializeScene } from './serialize.js';
export { CHUNK_KEYWORD, insertSceneChunk, readSceneChunk, textChunk, withSceneChunk } from './chunks.js';
/** Reads the scene embedded in a PNG. Resolves to `{ scene: null, reason }` for any file without a valid scene; never rejects. */
export declare function readScenePng(blob: Blob): Promise<ParseResult>;
/** Encodes a canvas as PNG and embeds the scene in it. */
export declare function writeScenePng(canvas: HTMLCanvasElement | OffscreenCanvas, scene: Scene): Promise<Blob>;
