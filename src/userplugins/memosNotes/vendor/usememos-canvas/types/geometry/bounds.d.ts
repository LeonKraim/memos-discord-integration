import { type CanvasElement } from '../scene/types.js';
import { type Box } from './vec.js';
/** Arrowhead length in scene px for a stroke width. */
export declare const arrowheadLength: (strokeWidth: number) => number;
/** How far an element's ink reaches outside its box. */
export declare function inkMargin(el: CanvasElement): number;
/** The element's box, rotated by its angle, as an axis-aligned box. */
export declare function elementBox(el: CanvasElement): Box;
/** The box the element's ink covers, including stroke width and arrowheads. */
export declare function inkBox(el: CanvasElement): Box;
export declare const elementsBox: (elements: readonly CanvasElement[]) => Box | null;
export declare const elementsInkBox: (elements: readonly CanvasElement[]) => Box | null;
