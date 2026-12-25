import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const TOKEN_RE = /^[a-f0-9]{64}$/;

/** Load the core bearer token, creating a 256-bit random token on first run. */
export function loadOrCreateToken(tokenFile: string): string {
    if (existsSync(tokenFile)) {
        const existing = readFileSync(tokenFile, "utf-8").trim();
        if (TOKEN_RE.test(existing)) return existing;
        // A corrupt/truncated token file is regenerated; the plugin reads the same file.
    }
    const token = randomBytes(32).toString("hex");
    mkdirSync(dirname(tokenFile), { recursive: true });
    writeFileSync(tokenFile, token + "\n", { encoding: "utf-8", mode: 0o600 });
    return token;
}

/** Constant-time comparison (compares SHA-256 digests so lengths match). */
export function tokenEquals(provided: unknown, expected: string): boolean {
    if (typeof provided !== "string" || provided.length === 0) return false;
    const a = createHash("sha256").update(provided, "utf-8").digest();
    const b = createHash("sha256").update(expected, "utf-8").digest();
    return timingSafeEqual(a, b);
}

export function extractBearer(header: string | string[] | undefined): string {
    if (typeof header !== "string") return "";
    const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
    return m ? m[1] : "";
}
