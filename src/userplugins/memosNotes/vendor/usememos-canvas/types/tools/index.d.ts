import type { Editor, Tool, ToolName } from './types.js';
export declare function createTools(editor: Editor): Partial<Record<ToolName, Tool>>;
