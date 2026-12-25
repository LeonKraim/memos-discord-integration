import { type Scene } from './types.js';
export type Alignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';
export type Distribution = 'horizontal' | 'vertical';
export interface SelectionLayoutState {
    /** Each outermost group counts as one item. Connectors attached to selected targets follow them instead of counting separately. */
    itemCount: number;
    canAlign: boolean;
    canDistributeHorizontally: boolean;
    canDistributeVertically: boolean;
}
export declare function selectionLayoutState(scene: Scene, ids: ReadonlySet<string>): SelectionLayoutState;
/** Align groups as rigid items against the combined, rotation-aware bounds. */
export declare function alignElements(scene: Scene, ids: ReadonlySet<string>, alignment: Alignment): Scene;
/** Equal nonnegative gaps; the first and last items stay fixed. */
export declare function distributeElements(scene: Scene, ids: ReadonlySet<string>, direction: Distribution): Scene;
