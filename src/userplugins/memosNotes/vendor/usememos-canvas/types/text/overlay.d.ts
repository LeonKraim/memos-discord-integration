import type { Store } from '../scene/store.js';
import type { Scene, TextElement } from '../scene/types.js';
import type { Viewport } from '../render/viewport.js';
export interface OverlayHost {
    readonly root: HTMLElement;
    readonly store: Store;
    readonly dir: 'ltr' | 'rtl';
    viewport(): Viewport;
    setHidden(ids: Iterable<string>): void;
    requestRender(all?: boolean): void;
    /** Called after the overlay closed, with the committed element or null when the text was empty. */
    onClose(el: TextElement | null): void;
}
/** The element's size from its text: the widest line for auto width, the stored width otherwise. */
export declare function sizeText(el: TextElement): TextElement;
/**
 * The text editor: a native `<textarea>` laid out in scene pixels, then
 * scaled and rotated into the viewport. Keeping the layout unscaled makes
 * its wrapping match the renderer at every zoom. The renderer hides the
 * element while the overlay is up. Native caret, selection and IME. The
 * whole edit is one history entry.
 */
export declare class TextOverlay {
    private readonly host;
    private readonly isNew;
    readonly textarea: HTMLTextAreaElement;
    private el;
    private before;
    private closed;
    private composing;
    private placed;
    private disposers;
    constructor(host: OverlayHost, el: TextElement, isNew: boolean);
    get elementId(): string;
    /** Read the effective text result without closing native input or its history transaction. */
    checkpointScene(scene: Scene): Scene;
    /** Font availability changes layout, including the edit's starting snapshot, without changing native input. */
    refreshLayout(mapper: (scene: Scene) => Scene): void;
    private keyDown;
    private input;
    /** Applies toolbar style to the text being edited. */
    restyle(style: {
        strokeColor?: string;
        fontSize?: number;
        textAlign?: TextElement['textAlign'];
        opacity?: number;
    }): void;
    /** Places and sizes the textarea over the element at the current viewport. */
    position(): void;
    /** Ends editing: one history entry, or none when nothing changed; empty text removes the element. */
    commit(): void;
}
