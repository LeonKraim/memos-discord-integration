import type { Scene } from './types.js';
export declare const HISTORY_LIMIT = 100;
type Listener = (scene: Scene, previous: Scene) => void;
/**
 * Holds the scene and its history. A scene is immutable: every change makes
 * a new scene object that shares unchanged elements with the previous one,
 * so undo keeps whole-scene snapshots cheaply.
 *
 * One gesture is one history entry: `begin()` remembers the scene, any
 * number of `update()` calls change it, and `end()` records one entry if
 * the scene changed. `commit()` is a gesture of one change.
 */
export declare class Store {
    private current;
    private initial;
    private undoStack;
    private redoStack;
    private gestureBase;
    private gestureKind;
    private listeners;
    private checkpointListeners;
    constructor(scene: Scene);
    get scene(): Scene;
    /** The last completed pointer edit, or the current native text edit. */
    get checkpointScene(): Scene;
    /** Content accepted by the host, independent of the current undo history. */
    get savedScene(): Scene;
    /** Observe recoverable content and baseline changes, including gesture completion without a scene update. */
    subscribeCheckpoint(listener: () => void): () => void;
    private notifyCheckpoint;
    subscribe(listener: Listener): () => void;
    /** Starts a gesture. Nested calls join the open gesture. */
    begin(kind?: 'pointer' | 'text'): void;
    /** Changes the scene inside a gesture, or outside history when no gesture is open and `record` is false. */
    update(next: Scene): void;
    /** Ends the gesture and records one history entry if the scene changed. */
    end(): void;
    /** Ends the gesture and puts the scene back as it was when it began. */
    cancel(): void;
    get inGesture(): boolean;
    /** One change as one history entry. */
    commit(next: Scene): void;
    /** Replaces the scene and clears history, as when a drawing is opened. */
    reset(scene: Scene, savedScene?: Scene): void;
    /**
     * Changes the scene without a history entry and without making it dirty,
     * for changes that are not edits (the paper color of a new drawing
     * following the theme).
     */
    replaceQuietly(next: Scene): void;
    /** Refresh derived layout in every snapshot without adding history or changing saved-state identity. */
    reconcile(mapper: (scene: Scene) => Scene): void;
    canUndo(): boolean;
    canRedo(): boolean;
    undo(): boolean;
    redo(): boolean;
    /** True when the scene differs from the one the store was created or last reset with. */
    isDirty(): boolean;
    /** Marks the current scene as the saved one. */
    markSaved(): void;
}
export {};
