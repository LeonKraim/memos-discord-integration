/**
 * Shim for Vencord's `@utils/types` (definePlugin + PluginNative typing).
 */
import type { ReactNode } from "react";
import type { IpcMainInvokeEvent } from "./electron";

export type PluginNative<PluginExports extends Record<string, (event: IpcMainInvokeEvent, ...args: any[]) => any>> = {
    [key in keyof PluginExports]: PluginExports[key] extends (event: IpcMainInvokeEvent, ...args: infer Args) => infer Return
        ? (...args: Args) => Return extends Promise<any> ? Return : Promise<Return>
        : never;
};

export interface PluginAuthor {
    name: string;
    id: bigint;
}

export interface PluginDef {
    name: string;
    description?: string;
    authors?: PluginAuthor[];
    dependencies?: string[];
    managedStyle?: string;
    toolboxActions?: Record<string, () => void> | (() => ReactNode);
    flux?: Partial<Record<string, (event: any) => void | Promise<void>>>;
    start?: () => void;
    stop?: () => void;
}

export default function definePlugin<T extends PluginDef>(plugin: T): T {
    return plugin;
}
