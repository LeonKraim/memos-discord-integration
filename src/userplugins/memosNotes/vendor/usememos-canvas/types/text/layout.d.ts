import type { TextElement } from '../scene/types.js';
/** Line height as a multiple of the font size, the same in the renderer and the text overlay. */
export declare const LINE_HEIGHT = 1.25;
export declare const fontString: (fontSize: number, fontFamily: string) => string;
/** Splits one paragraph (no newlines) into lines no wider than `width`. */
export type LineBreaker = (paragraph: string, font: string, width: number) => string[];
export type Measure = (text: string, font: string) => number;
/**
 * Splits a paragraph into the pieces a line may break between: runs ending
 * in spaces, and single CJK characters. Used by the fallback line breaker.
 */
export declare function breakOpportunities(paragraph: string): string[];
/**
 * A greedy line breaker on a measuring function, with the textarea's rules
 * for `white-space: pre-wrap; overflow-wrap: break-word`: break after spaces
 * and around CJK characters, trailing spaces hang, a piece wider than the
 * line breaks between characters. The browser uses its own layout instead
 * (see `domLineBreaker`); this one serves environments without a DOM.
 */
export declare function greedyLineBreaker(measure: Measure): LineBreaker;
/** Measures with a canvas context; 0.6 em per character where no canvas exists. */
export declare const canvasMeasure: Measure;
/** Replaces the line breaker and measure, as the browser setup does with DOM layout. */
export declare function setTextEngine(next: {
    breaker?: LineBreaker;
    measure?: Measure;
}): void;
export interface TextLayout {
    lines: string[];
    /** Width of the widest line, trailing spaces excluded. */
    width: number;
    height: number;
}
/** Lays out text: lines from newlines, and from wrapping at `width` when given. */
export declare function layoutText(text: string, fontSize: number, fontFamily: string, width: number | null): TextLayout;
export declare const layoutElement: (el: TextElement) => TextLayout;
