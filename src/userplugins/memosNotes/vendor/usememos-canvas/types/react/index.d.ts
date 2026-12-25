import { type CanvasHandle, type CanvasOptions } from '../index.js';
import { type CSSProperties } from 'react';
export type { Alignment, CanvasError, CanvasHandle, CanvasOptions, CanvasTheme, ChangeMeta, Distribution, Scene, SelectionLayoutState, SelectionStyle, Style, ToolName, ToolSet } from '../index.js';
export type { CanvasCheckpoint } from '../index.js';
export interface CanvasProps extends CanvasOptions {
    className?: string;
    style?: CSSProperties;
}
/**
 * The drawing surface as a React component. It fills its parent; give the
 * parent a size. `initialScene` and `autoFocus` are read on mount; `theme`,
 * `readOnly`, `tools` and the callbacks follow prop changes. The ref is the
 * same handle `createCanvas` returns, stable for the component's lifetime.
 */
export declare const Canvas: import("react").ForwardRefExoticComponent<CanvasProps & import("react").RefAttributes<CanvasHandle>>;
