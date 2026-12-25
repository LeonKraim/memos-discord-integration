import { type LineBreaker } from './layout.js';
/**
 * CSS for text laid out exactly like the text overlay: the same wrapping
 * rules, no padding or border. Both the overlay and the mirror use it, so
 * the browser breaks lines in the same places in both. Both lay out in
 * scene pixels; the overlay's viewport scale applies after layout.
 */
export declare const TEXT_CSS = "white-space:pre-wrap;overflow-wrap:break-word;word-break:normal;letter-spacing:normal;word-spacing:normal;text-transform:none;text-indent:0;tab-size:4;padding:0;border:0;margin:0;box-sizing:content-box";
/**
 * A line breaker that asks the browser: the paragraph is laid out in a
 * hidden element with the overlay's CSS at the given width, and each
 * character's line is read from its box. The textarea and the renderer then
 * break lines in the same places by construction, in every browser and for
 * every script the browser supports. Returns null where layout is not
 * available (no DOM, or a DOM without layout such as in unit tests).
 */
export declare function domLineBreaker(doc: Document, dir?: 'ltr' | 'rtl'): LineBreaker | null;
/**
 * Makes sure a font is loaded before text is measured with it. Calls
 * `onLoaded` asynchronously once readiness is known, including an already
 * loaded font, so newly opened scenes can reconcile stored fallback bounds.
 * Never fetches anything itself: the font must already be declared by the page.
 */
export declare function ensureFont(doc: Document | undefined, font: string, onLoaded: () => void, onFailed?: (cause: unknown) => void, text?: string): Promise<void>;
