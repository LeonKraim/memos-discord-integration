import { type Binding, type CanvasElement, type LinearElement } from '../scene/types.js';
/** Distance in scene px between a bound end and the element's edge. */
export declare const BINDING_GAP = 4;
/** Element types an arrow or line end can bind to. */
export declare const isBindable: (el: CanvasElement) => boolean;
/** The point on the element's outline nearest to (px, py), both in the element's unrotated frame. */
export declare function nearestOnOutline(el: CanvasElement, px: number, py: number): [number, number];
/**
 * The binding for an end at scene point (px, py) on `target`, as a fixed
 * point in its unit box. An end released near the edge binds to the
 * nearest edge point. An end released inside the shape binds where the
 * line from its other end (`from`) enters the shape, so the arrow points
 * at the shape instead of at its nearest side.
 */
export declare function bindingFor(target: CanvasElement, px: number, py: number, gap?: number, from?: [number, number]): Binding;
/** Where a bound end sits: the fixed point on the element, moved `gap` outward along the outline's normal. */
export declare function boundPoint(target: CanvasElement, binding: Binding): [number, number];
/** The element an end at (px, py) binds to: the topmost bindable element under it, within `tolerance`. */
export declare function bindTarget(elements: readonly CanvasElement[], px: number, py: number, tolerance: number, exclude: ReadonlySet<string>): CanvasElement | null;
/** Moves a linear element's bound ends to where their bindings say. Returns the same element when nothing moves. */
export declare function placeBoundEnds(el: LinearElement, byId: ReadonlyMap<string, CanvasElement>): LinearElement;
/** True when an element's position, size, rotation or points differ between two versions. */
export declare const geometryChanged: (a: CanvasElement, b: CanvasElement) => boolean;
/**
 * After elements changed, moves the bound ends of every arrow and line
 * attached to an element whose geometry changed. An arrow that was itself
 * moved while its target was not loses that binding instead (the user
 * pulled it away), unless the binding was set in the same change.
 */
export declare function followBindings(elements: CanvasElement[], previous: ReadonlyMap<string, CanvasElement>): CanvasElement[];
