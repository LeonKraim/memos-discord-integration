/**
 * Supervises the bundled local Memos binary (memos.exe).
 *
 * - Uses the Memos instance named by config.memosUrl when memosManage is false.
 * - When memosManage is true and the URL is loopback, spawns the pinned binary
 *   with an explicit --port/--data/--addr and waits until it answers.
 * - An already-running Memos on the same URL (e.g. orphaned after a hard kill
 *   or started by the user) is adopted instead of spawning a second one.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { log } from "./logger.ts";
import type { MemosProfile } from "./memos-client.ts";

export interface SupervisorConfig {
    memosUrl: string;
    memosDataDir: string;
    memosManage: boolean;
    memosBinary: string;
}

export interface ProbeResult {
    reachable: boolean;
    profile?: MemosProfile;
    error?: string;
}

export interface SupervisorOptions {
    fetchImpl?: typeof fetch;
    probeTimeoutMs?: number;
    startupTimeoutMs?: number;
    pollIntervalMs?: number;
    spawnImpl?: typeof spawn;
}

interface ParsedTarget {
    hostname: string;
    port: number;
    http: boolean;
    loopback: boolean;
}

function parseTarget(url: string): ParsedTarget | null {
    try {
        const u = new URL(url);
        const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
        if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
        const hostname = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
        const loopback = hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
        return { hostname, port, http: u.protocol === "http:", loopback };
    } catch {
        return null;
    }
}

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

export class MemosSupervisor {
    private readonly getConfig: () => SupervisorConfig;
    private readonly fetchImpl: typeof fetch;
    private readonly spawnImpl: typeof spawn;
    private readonly probeTimeoutMs: number;
    private readonly startupTimeoutMs: number;
    private readonly pollIntervalMs: number;

    private child: ChildProcess | null = null;
    private lastError: string | null = null;
    private lastFailureAt = 0;
    private starting: Promise<void> | null = null;
    private configSignature = "";
    private disposed = false;

    constructor(getConfig: () => SupervisorConfig, opts: SupervisorOptions = {}) {
        this.getConfig = getConfig;
        this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
        this.spawnImpl = opts.spawnImpl ?? spawn;
        this.probeTimeoutMs = opts.probeTimeoutMs ?? 1500;
        this.startupTimeoutMs = opts.startupTimeoutMs ?? 20_000;
        this.pollIntervalMs = opts.pollIntervalMs ?? 250;
        this.configSignature = this.signature(this.getConfig());
    }

    private signature(cfg: SupervisorConfig): string {
        return JSON.stringify([cfg.memosUrl, cfg.memosDataDir, cfg.memosManage, cfg.memosBinary]);
    }

    /** Called after settings change; stops a child that was started with old settings. */
    reconfigure(): void {
        const cfg = this.getConfig();
        const sig = this.signature(cfg);
        if (sig === this.configSignature) return;
        this.configSignature = sig;
        this.lastError = null;
        this.lastFailureAt = 0;
        if (this.child) {
            log("info", "Memos settings changed; stopping managed Memos process");
            this.killChild();
        }
    }

    get pid(): number | undefined {
        return this.child?.pid;
    }

    get managedChildAlive(): boolean {
        return this.child !== null && this.child.exitCode === null && !this.child.killed;
    }

    /** Whether the configured target can be spawned (local http URL + manage enabled). */
    canManage(cfg: SupervisorConfig = this.getConfig()): boolean {
        if (!cfg.memosManage) return false;
        const t = parseTarget(cfg.memosUrl);
        return t !== null && t.http && t.loopback;
    }

    async probe(timeoutMs: number = this.probeTimeoutMs): Promise<ProbeResult> {
        const cfg = this.getConfig();
        const url = cfg.memosUrl.replace(/\/+$/, "") + "/api/instance/profile";
        try {
            const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
            if (!res.ok) {
                return { reachable: false, error: `Memos answered HTTP ${res.status}` };
            }
            let body: unknown = null;
            try {
                body = await res.json();
            } catch {
                return { reachable: false, error: "Memos returned a non-JSON profile response" };
            }
            const r = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
            return {
                reachable: true,
                profile: {
                    version: typeof r.version === "string" ? r.version : undefined,
                    commit: typeof r.commit === "string" ? r.commit : undefined,
                    needsSetup: r.needsSetup === true,
                    accessMode: typeof r.accessMode === "string" ? r.accessMode : undefined,
                },
            };
        } catch (e) {
            return { reachable: false, error: e instanceof Error ? e.message : String(e) };
        }
    }

    /**
     * Ensure Memos is reachable, spawning the managed binary when needed.
     * Resolves when a probe succeeds; rejects with a human-readable error otherwise.
     */
    async ensureRunning(): Promise<void> {
        if (this.disposed) throw new Error("Memos supervisor is disposed");
        const cfg = this.getConfig();
        this.reconfigure();

        const quick = await this.probe();
        if (quick.reachable) return;

        if (!this.canManage(cfg)) {
            throw new Error(`Memos is not reachable at ${cfg.memosUrl}${quick.error ? ` (${quick.error})` : ""}`);
        }
        if (this.starting) return this.starting;
        if (this.lastError && Date.now() - this.lastFailureAt < 3000) {
            throw new Error(this.lastError);
        }
        this.starting = this.spawnAndWait(cfg).finally(() => {
            this.starting = null;
        });
        return this.starting;
    }

    private async spawnAndWait(cfg: SupervisorConfig): Promise<void> {
        try {
            if (!cfg.memosBinary || !existsSync(cfg.memosBinary)) {
                throw new Error(`Memos binary not found at ${cfg.memosBinary || "(empty path)"}`);
            }
            const st = statSync(cfg.memosBinary);
            if (!st.isFile()) throw new Error(`Memos binary path is not a file: ${cfg.memosBinary}`);

            const target = parseTarget(cfg.memosUrl);
            if (!target) throw new Error(`Invalid Memos URL: ${cfg.memosUrl}`);

            mkdirSync(cfg.memosDataDir, { recursive: true });

            // If our tracked child is still alive but not answering, stop it first.
            if (this.child && this.managedChildAlive) this.killChild();

            const args = [
                "--port", String(target.port),
                "--addr", target.hostname === "localhost" ? "127.0.0.1" : target.hostname,
                "--data", cfg.memosDataDir,
                "--rate-limit=false",
                "--log-level", "warn",
            ];
            log("info", `Spawning Memos on port ${target.port} (data: ${cfg.memosDataDir})`);
            let child: ChildProcess;
            try {
                child = this.spawnImpl(cfg.memosBinary, args, {
                    cwd: cfg.memosDataDir,
                    stdio: "ignore",
                    windowsHide: true,
                });
            } catch (e) {
                throw new Error(`Could not start Memos: ${e instanceof Error ? e.message : String(e)}`);
            }
            this.child = child;
            let spawnError: string | null = null;
            child.once("error", err => {
                spawnError = `Could not start Memos: ${err.message}`;
                if (this.child === child) this.child = null;
            });
            child.once("exit", (code, signal) => {
                if (this.child === child) this.child = null;
                if (code !== 0 && code !== null && !this.disposed) {
                    log("warn", `Memos process exited with code ${code}${signal ? ` (${signal})` : ""}`);
                }
            });

            const deadline = Date.now() + this.startupTimeoutMs;
            while (Date.now() < deadline) {
                if (spawnError) throw new Error(spawnError);
                if (this.disposed) throw new Error("Memos supervisor is disposed");
                if (this.child !== child && !this.managedChildAlive && !spawnError) {
                    // Child exited before becoming reachable.
                    const code = child.exitCode;
                    if (code !== null && code !== 0) {
                        throw new Error(`Memos exited during startup with code ${code}`);
                    }
                }
                const p = await this.probe(Math.min(1000, this.probeTimeoutMs));
                if (p.reachable) {
                    log("info", `Memos is ready at ${cfg.memosUrl}`);
                    this.lastError = null;
                    return;
                }
                await sleep(this.pollIntervalMs);
            }
            this.killChild();
            throw new Error(`Memos did not become ready within ${Math.round(this.startupTimeoutMs / 1000)}s`);
        } catch (e) {
            this.lastError = e instanceof Error ? e.message : String(e);
            this.lastFailureAt = Date.now();
            throw new Error(this.lastError);
        }
    }

    private killChild(): void {
        const child = this.child;
        this.child = null;
        if (!child) return;
        try {
            if (child.exitCode === null) child.kill();
        } catch { /* already gone */ }
    }

    async stop(): Promise<void> {
        this.disposed = true;
        const child = this.child;
        this.child = null;
        if (!child || child.exitCode !== null) return;
        await new Promise<void>(resolve => {
            const timer = setTimeout(() => {
                try { child.kill("SIGKILL"); } catch { /* ignore */ }
                resolve();
            }, 3000);
            child.once("exit", () => {
                clearTimeout(timer);
                resolve();
            });
            try {
                child.kill();
            } catch {
                clearTimeout(timer);
                resolve();
            }
        });
    }
}
