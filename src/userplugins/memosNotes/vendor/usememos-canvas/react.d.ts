import type { ForwardRefExoticComponent, RefAttributes } from "react";
import type { CanvasHandle } from "./index.js";
import type { CanvasProps } from "./types/react/index.js";

export * from "./types/react/index.js";
export * from "./types/index.js";

/**
 * Lazily creates the React wrapper for the Memos canvas and returns it.
 * Call during render (React is resolved lazily from Vencord's common module).
 */
export declare function getCanvas(): ForwardRefExoticComponent<CanvasProps & RefAttributes<CanvasHandle>>;
