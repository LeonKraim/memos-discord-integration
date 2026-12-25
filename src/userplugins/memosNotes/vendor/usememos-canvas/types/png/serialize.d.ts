import { type Scene } from '../scene/types.js';
/**
 * The scene as stored: JSON in which every character above U+007E is a
 * `\uXXXX` escape, so the text is plain ASCII and survives a Latin-1
 * `tEXt` chunk. Numbers that are not integers are written with at most two
 * decimals for scene coordinates and sizes. Angles and normalized binding
 * fractions retain their precision so reopening preserves geometry and attachments.
 */
export declare function serializeScene(scene: Scene): string;
export type ReadFailure = 'not-png' | 'no-chunk' | 'bad-crc' | 'truncated' | 'bad-compression' | 'not-json' | 'wrong-type' | 'version-too-high' | 'invalid-scene';
export type ParseResult = {
    scene: Scene;
    reason: null;
} | {
    scene: null;
    reason: ReadFailure;
};
/** Parses and checks the stored text; migrates older versions in memory (there are none yet). */
export declare function parseScene(text: string): ParseResult;
/**
 * The scene as it is written: normalized, without deleted elements, and
 * without files no image element references (docs/format.md, rule 3).
 */
export declare function exportableScene(scene: Scene): Scene;
