import type { CanvasElement, LinearElement } from '../scene/types.js';
export type LinearEndpoint = 'start' | 'end';
/** Absolute points, including the connector's rotation. */
export declare function linearWorldPoints(el: LinearElement): [number, number][];
/** Reshape one end in world space, preserving all other points and the other binding. */
export declare function moveLinearEndpoint(el: LinearElement, endpoint: LinearEndpoint, at: [number, number], target?: CanvasElement | null): LinearElement;
