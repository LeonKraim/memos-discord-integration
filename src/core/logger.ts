import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { dirname } from "node:path";

const MAX_LOG_BYTES = 1024 * 1024; // rotate at 1 MiB
const RING_SIZE = 500;

const ring: string[] = [];
let logFile: string | null = null;
let echoToConsole = false;

export function initLogger(file: string, opts: { echo?: boolean } = {}): void {
    logFile = file;
    echoToConsole = opts.echo ?? false;
    try { mkdirSync(dirname(file), { recursive: true }); } catch { /* ignore */ }
}

export function redact(text: string): string {
    return text
        .replace(/memos_pat_[A-Za-z0-9_-]+/g, "memos_pat_[redacted]")
        .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]")
        .replace(/"pat"\s*:\s*"[^"]*"/g, '"pat":"[redacted]"');
}

export type LogLevel = "debug" | "info" | "warn" | "error";

export function log(level: LogLevel, message: string, extra?: Record<string, unknown>): void {
    const safeMsg = redact(message);
    const extraStr = extra ? " " + redact(JSON.stringify(extra)) : "";
    const line = `${new Date().toISOString()} ${level.toUpperCase()} ${safeMsg}${extraStr}`;
    ring.push(line);
    if (ring.length > RING_SIZE) ring.shift();
    if (echoToConsole) {
        const out = level === "error" || level === "warn" ? console.error : console.log;
        out(line);
    }
    if (logFile) {
        try {
            if (existsSync(logFile) && statSync(logFile).size > MAX_LOG_BYTES) {
                renameSync(logFile, `${logFile}.1`);
            }
            appendFileSync(logFile, line + "\n", "utf-8");
        } catch { /* logging must never crash the app */ }
    }
}

export function tailLogs(lines = 100): string[] {
    const requested = typeof lines === "number" && Number.isFinite(lines) ? Math.floor(lines) : 100;
    const n = Math.max(1, Math.min(RING_SIZE, requested));
    return ring.slice(-n);
}

export function resetLoggerForTests(): void {
    ring.length = 0;
    logFile = null;
    echoToConsole = false;
}
