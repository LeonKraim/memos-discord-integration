import path from "node:path";
import { defineConfig } from "vitest/config";

const root = import.meta.dirname;

const managedCss = {
    name: "memos-managed-css",
    enforce: "pre" as const,
    resolveId(id: string) {
        if (id.endsWith("?managed")) return `\0memos-managed:${id}`;
        return null;
    },
    load(id: string) {
        if (id.startsWith("\0memos-managed:")) return "export default '';";
        return null;
    },
};

export default defineConfig({
    plugins: [managedCss],
    resolve: {
        alias: {
            "@webpack/common": path.resolve(root, "tests/shims/webpack-common.tsx"),
            "@api/ServerList": path.resolve(root, "tests/shims/ServerList.ts"),
            "@utils/types": path.resolve(root, "tests/shims/utils-types.ts"),
            "electron": path.resolve(root, "tests/shims/electron.ts"),
        },
    },
    esbuild: {
        jsx: "automatic",
    },
    test: {
        environment: "node",
        include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
        testTimeout: 30_000,
        hookTimeout: 90_000,
        reporters: ["default"],
    },
});
