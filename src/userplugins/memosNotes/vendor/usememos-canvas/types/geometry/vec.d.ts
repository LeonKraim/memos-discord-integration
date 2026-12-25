export interface Point {
    x: number;
    y: number;
}
export interface Box {
    x: number;
    y: number;
    width: number;
    height: number;
}
export declare const dist: (ax: number, ay: number, bx: number, by: number) => number;
/** Distance from point p to the segment a-b. */
export declare function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number;
/** Rotates p around c by `angle` radians. */
export declare function rotate(px: number, py: number, cx: number, cy: number, angle: number): [number, number];
export declare function boxFromPoints(x1: number, y1: number, x2: number, y2: number): Box;
export declare function unionBoxes(boxes: Box[]): Box | null;
export declare const boxesIntersect: (a: Box, b: Box) => boolean;
export declare const boxContains: (outer: Box, inner: Box) => boolean;
export declare const expandBox: (b: Box, by: number) => Box;
