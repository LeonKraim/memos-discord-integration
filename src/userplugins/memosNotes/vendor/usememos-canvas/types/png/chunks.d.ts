import { type Scene } from '../scene/types.js';
import { type ParseResult } from './serialize.js';
/** The `tEXt` keyword the scene is stored under. */
export declare const CHUNK_KEYWORD = "memos-canvas";
export declare const hasPngSignature: (b: Uint8Array) => boolean;
/** Upper bound on the decompressed scene text, so a crafted file cannot exhaust memory. */
export declare const MAX_SCENE_TEXT = 64000000;
/** zlib (RFC 1950), the compression `zTXt` uses, through the platform's CompressionStream. */
export declare const deflate: (data: Uint8Array) => Promise<Uint8Array>;
export declare const inflate: (data: Uint8Array, limit?: number) => Promise<Uint8Array>;
/** Builds one `tEXt` chunk. The text must be Latin-1; the scene text is ASCII. */
export declare function textChunk(keyword: string, text: string): Uint8Array;
/** Builds one `zTXt` chunk: keyword, a zero byte, compression method 0, zlib data. */
export declare function compressedTextChunk(keyword: string, text: string): Promise<Uint8Array>;
/** Wraps already-compressed Latin-1 text in a zTXt chunk. */
export declare function compressedChunk(keyword: string, z: Uint8Array): Uint8Array;
/** Puts `chunk` right after `IHDR` and drops any scene chunk already there. Pixels are not touched. */
export declare function withSceneChunk(png: Uint8Array, chunk: Uint8Array): Uint8Array;
/** Inserts the scene into PNG bytes as one compressed `zTXt` chunk right after `IHDR`, replacing an existing scene chunk. */
export declare function insertSceneChunk(png: Uint8Array, scene: Scene): Promise<Uint8Array>;
/** The scene's `zTXt` chunk, ready to insert into any PNG. */
export declare function sceneChunk(scene: Scene): Promise<Uint8Array>;
/** Reads the scene from PNG bytes, from a `zTXt` or a `tEXt` chunk. Never rejects. */
export declare function readSceneChunk(png: Uint8Array): Promise<ParseResult>;
