import type { Style } from '../tools/types.js';
import { type CanvasElement } from './types.js';
/** Shared values for applicable selected elements. null means mixed; omitted means not applicable. */
export type SelectionStyle = {
    [K in keyof Style]?: Style[K] | null;
};
/** Read visual styles without substituting defaults or changing the scene. */
export declare function selectionStyle(elements: readonly CanvasElement[]): SelectionStyle;
