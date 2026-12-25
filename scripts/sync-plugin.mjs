#!/usr/bin/env node
/**
 * Copies the Memos Notes userplugin into a Vencord checkout
 * (`<vencord>/src/userplugins/memosNotes`). The Vencord build then bundles it
 * into `dist/renderer.js` and its native module into the native host.
 *
 * Usage: node scripts/sync-plugin.mjs [vencordDir]
 *   vencordDir defaults to VENCORD_DIR or .gauntlet/scratch/vencord
 */
import { cp, mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const srcDir = path.join(root, "src", "userplugins", "memosNotes");
const vencordDir = path.resolve(
    process.argv[2] || process.env.VENCORD_DIR || path.join(root, ".gauntlet", "scratch", "vencord"),
);
const destDir = path.join(vencordDir, "src", "userplugins", "memosNotes");

const REQUIRED = ["index.tsx", "native.ts", "portal.tsx", "styles.css", "types.ts", "util.ts"];

async function main() {
    try {
        const st = await stat(vencordDir);
        if (!st.isDirectory()) throw new Error("not a directory");
    } catch {
        console.error(`Vencord checkout not found at ${vencordDir}`);
        process.exit(1);
    }
    for (const f of REQUIRED) {
        try {
            await stat(path.join(srcDir, f));
        } catch {
            console.error(`Missing plugin file: ${path.join(srcDir, f)}`);
            process.exit(1);
        }
    }
    await rm(destDir, { recursive: true, force: true });
    await mkdir(destDir, { recursive: true });
    await cp(srcDir, destDir, { recursive: true });
    console.log(`Synced ${srcDir} -> ${destDir}`);
}

await main();
