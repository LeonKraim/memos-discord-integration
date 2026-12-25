import type { Box } from '../geometry/vec.js';
import type { Scene } from '../scene/types.js';
import { type DrawEnv } from './draw.js';
export interface ExportOptions {
    /** Output pixels per scene px; reduced when a limit applies. Default 2. */
    scale?: number;
    /** Padding around the content in scene px. Default 24. */
    padding?: number;
    /** Longest side in output px. Default 4096. */
    maxSide?: number;
    /** Area in output px. Default 8,000,000, so a large drawing exports in under 2 s on a mid-range phone. */
    maxArea?: number;
}
export interface ExportLayout {
    /** The scene area exported, padding included. */
    box: Box;
    scale: number;
    width: number;
    height: number;
}
export declare function validateExportOptions(opts: ExportOptions): void;
/** Where the export crops and how large it is, from the content bounds. */
export declare function exportLayout(content: Box | null, opts?: ExportOptions): ExportLayout;
/** File name of an exported drawing, from the local time. */
export declare function drawingFileName(date?: Date): string;
/** Renders the scene's content onto a new canvas: opaque, the paper filling the image. */
export declare function renderExport(scene: Scene, env: DrawEnv, opts?: ExportOptions): {
    canvas: HTMLCanvasElement;
    layout: ExportLayout;
};
/** Exports the scene as a PNG with the scene embedded. The export canvas is released afterwards. */
export declare function exportScenePng(scene: Scene, env: DrawEnv, opts?: ExportOptions): Promise<Blob>;
