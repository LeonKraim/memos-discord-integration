import type { Scene } from './types.js';
/** Self-contained recovery content and its accepted baseline, independent of the PNG scene version. */
export interface CanvasCheckpoint {
    type: 'memos-canvas-checkpoint';
    version: 1;
    scene: Scene;
    savedScene: Scene;
}
/** Compare content, including unknown fields, without making navigation an edit. */
export declare function sameCheckpointScene(a: Scene, b: Scene): boolean;
/** Prepare live content without deleted elements or unused image bytes. */
export declare function checkpoint(scene: Scene, savedScene: Scene): CanvasCheckpoint;
/** Validate both scenes before replacing any mounted content. */
export declare function readCheckpoint(value: CanvasCheckpoint): CanvasCheckpoint;
