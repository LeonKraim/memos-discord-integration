import { type Scene } from '../scene/types.js';
export interface SvgOptions {
    /** Padding around the content in scene px. Default 24. */
    padding?: number;
}
/**
 * The scene as an SVG document (S6): vector shapes, strokes as filled
 * outlines, text as text, images embedded. Cropped like the PNG export, in
 * scene px, on the paper color.
 */
export declare function sceneToSvg(scene: Scene, opts?: SvgOptions): string;
