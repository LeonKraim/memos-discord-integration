/** Ambient declarations matching Vencord's build environment. */

declare module "*.css?managed" {
    const name: string;
    export default name;
}

declare module "*.css";

declare const VencordNative: {
    pluginHelpers: Record<string, Record<string, (...args: any[]) => any>>;
};
