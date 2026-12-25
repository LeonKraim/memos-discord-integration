#!/usr/bin/env node
/**
 * Downloads, verifies and extracts the pinned Memos binary used by the local core.
 *
 *   node scripts/fetch-memos.mjs [--force] [--version 26.11.3] [--platform windows_amd64]
 *
 * Output: .cache/memos/<version>/memos.exe (Windows) or .cache/memos/<version>/memos
 * The archive checksum is verified against the release's checksums.txt before
 * extraction. Existing verified archives are reused without re-downloading.
 */
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const cacheDir = path.join(root, ".cache", "memos");
const DEFAULT_VERSION = "26.11.3";

function parseArgs(argv) {
    const out = { force: false, version: DEFAULT_VERSION, platform: "" };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "--force" || a === "-f") out.force = true;
        else if (a === "--help" || a === "-h") out.help = true;
        else if (a === "--version" || a === "--platform") {
            const v = argv[++i];
            if (!v) throw new Error(`${a} requires a value`);
            if (a === "--version") out.version = v;
            else out.platform = v;
        } else throw new Error(`Unknown argument: ${a}`);
    }
    return out;
}

function defaultPlatform() {
    const os = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "darwin" : "linux";
    const arch = process.arch === "x64" ? "amd64" : process.arch === "arm64" ? "arm64" : process.arch === "ia32" ? "386" : process.arch;
    return `${os}_${arch}`;
}

function archiveExt(platform) {
    return platform.startsWith("windows") ? ".zip" : ".tar.gz";
}

function binaryName(platform) {
    return platform.startsWith("windows") ? "memos.exe" : "memos";
}

async function download(url, dest) {
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(180_000) });
    if (!res.ok || !res.body) throw new Error(`GET ${url} failed: HTTP ${res.status}`);
    const chunks = [];
    for await (const chunk of res.body) chunks.push(Buffer.from(chunk));
    const buf = Buffer.concat(chunks);
    mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.download-${process.pid}`;
    writeFileSync(tmp, buf);
    rmSync(dest, { force: true });
    copyFileSync(tmp, dest);
    rmSync(tmp, { force: true });
    return buf.length;
}

function sha256File(file) {
    return createHash("sha256").update(readFileSync(file)).digest("hex");
}

async function checksumFor(version, asset) {
    const cached = path.join(cacheDir, "checksums.txt");
    const parse = text => {
        for (const line of text.split(/\r?\n/)) {
            const m = /^([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/.exec(line.trim());
            if (m && m[2] === asset) return m[1].toLowerCase();
        }
        return null;
    };
    if (existsSync(cached)) {
        const hit = parse(readFileSync(cached, "utf-8"));
        if (hit) return hit;
    }
    const url = `https://github.com/usememos/memos/releases/download/${version}/checksums.txt`;
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`GET ${url} failed: HTTP ${res.status}`);
    const text = await res.text();
    const hit = parse(text);
    if (!hit) throw new Error(`checksums.txt for ${version} has no entry for ${asset}`);
    writeFileSync(cached, text);
    return hit;
}

function extract(archive, platform, outDir) {
    rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });
    if (platform.startsWith("windows")) {
        const r = spawnSync("powershell", [
            "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command",
            `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${outDir.replace(/'/g, "''")}' -Force`,
        ], { encoding: "utf-8" });
        if (r.status !== 0) throw new Error(`Could not extract ${archive}: ${(r.stderr || r.stdout || "").trim()}`);
    } else {
        const r = spawnSync("tar", ["-xzf", archive, "-C", outDir], { encoding: "utf-8" });
        if (r.status !== 0) throw new Error(`Could not extract ${archive}: ${(r.stderr || r.stdout || "").trim()}`);
    }
}

function findBinary(dir, name) {
    const direct = path.join(dir, name);
    if (existsSync(direct)) return direct;
    for (const sub of ["bin", "memos", "."]) {
        const p = path.join(dir, sub, name);
        if (existsSync(p)) return p;
    }
    // Release archives are flat; fall back to a shallow search.
    const r = spawnSync(process.platform === "win32" ? "where" : "find", [name], { cwd: dir, encoding: "utf-8" });
    if (r.status === 0 && r.stdout.trim()) {
        const first = r.stdout.split(/\r?\n/).map(s => s.trim()).find(Boolean);
        if (first) return path.isAbsolute(first) ? first : path.join(dir, first);
    }
    return null;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        console.log("Usage: node scripts/fetch-memos.mjs [--force] [--version 26.11.3] [--platform windows_amd64]");
        console.log("Downloads and verifies the pinned Memos binary into .cache/memos/<version>/.");
        return;
    }
    const version = args.version;
    const platform = args.platform || defaultPlatform();
    const asset = `memos_${version}_${platform}${archiveExt(platform)}`;
    const binName = binaryName(platform);
    const archivePath = path.join(cacheDir, asset);
    const extractDir = path.join(cacheDir, `${version}-extract-${process.pid}`);
    const outDir = path.join(cacheDir, version);
    const outBin = path.join(outDir, binName);

    mkdirSync(cacheDir, { recursive: true });
    const expected = await checksumFor(version, asset);

    if (existsSync(archivePath)) {
        const actual = sha256File(archivePath);
        if (actual !== expected) {
            console.warn(`Cached archive checksum mismatch (${actual.slice(0, 12)}… != ${expected.slice(0, 12)}…); re-downloading.`);
            rmSync(archivePath, { force: true });
        }
    }
    if (!existsSync(archivePath)) {
        const url = `https://github.com/usememos/memos/releases/download/${version}/${asset}`;
        console.log(`Downloading ${asset} …`);
        const bytes = await download(url, archivePath);
        const actual = sha256File(archivePath);
        if (actual !== expected) {
            rmSync(archivePath, { force: true });
            throw new Error(`Checksum mismatch for ${asset}: got ${actual}, expected ${expected}`);
        }
        console.log(`Verified ${asset} (${bytes} bytes, sha256 ${actual}).`);
    } else {
        console.log(`Using cached ${asset} (checksum verified).`);
    }

    if (existsSync(outBin) && !args.force) {
        console.log(`Memos ${version} already extracted: ${path.relative(root, outBin)}`);
        return;
    }
    console.log(`Extracting ${asset} …`);
    extract(archivePath, platform, extractDir);
    const found = findBinary(extractDir, binName);
    if (!found) throw new Error(`${binName} not found inside ${asset}`);
    mkdirSync(outDir, { recursive: true });
    rmSync(outBin, { force: true });
    copyFileSync(found, outBin);
    if (!platform.startsWith("windows")) {
        try { chmodSync(outBin, 0o755); } catch { /* ignore */ }
    }
    rmSync(extractDir, { recursive: true, force: true });
    console.log(`Installed Memos ${version}: ${path.relative(root, outBin)} (${statSync(outBin).size} bytes)`);
}

main().catch(e => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
});
