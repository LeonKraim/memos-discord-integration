/** Integration: MemosSupervisor adoption, spawn, failure, backoff and cleanup. */
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ChildProcess, spawn } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { MemosSupervisor, type SupervisorConfig } from "../../src/core/memos-supervisor.ts";
import { makeTempHome, type TempHome } from "../helpers/core-harness.ts";

class FakeChild extends EventEmitter {
    pid = 4242;
    exitCode: number | null = null;
    killed = false;
    killSignal: string | undefined;
    kill(signal?: string): boolean {
        this.killed = true;
        this.killSignal = signal;
        if (this.exitCode === null) {
            this.exitCode = 0;
            this.emit("exit", 0, signal ?? null);
        }
        return true;
    }
    exitNow(code: number | null): void {
        this.exitCode = code;
        this.emit("exit", code, null);
    }
}

const homes: TempHome[] = [];
const supervisors: MemosSupervisor[] = [];

afterEach(async () => {
    while (supervisors.length) {
        try { await supervisors.pop()!.stop(); } catch { /* ignore */ }
    }
    while (homes.length) homes.pop()!.cleanup();
});

function setup() {
    const tmp = makeTempHome("mn-supervisor-");
    homes.push(tmp);
    const binary = join(tmp.home, "memos.exe");
    writeFileSync(binary, "fake binary", "utf-8");
    const dataDir = join(tmp.home, "memos-data");
    const cfg: SupervisorConfig = {
        memosUrl: "http://127.0.0.1:5230",
        memosDataDir: dataDir,
        memosManage: true,
        memosBinary: binary,
    };
    return { tmp, binary, dataDir, cfg };
}

function profileResponse(extra: Record<string, unknown> = {}): Response {
    return new Response(JSON.stringify({ version: "26.11.3", commit: "abc", needsSetup: false, accessMode: "PRIVATE", ...extra }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
    });
}

describe("integration: MemosSupervisor", () => {
    it("only manages local loopback http URLs when memosManage is enabled", () => {
        const { cfg } = setup();
        const sup = new MemosSupervisor(() => cfg);
        expect(sup.canManage()).toBe(true);
        expect(sup.canManage({ ...cfg, memosManage: false })).toBe(false);
        expect(sup.canManage({ ...cfg, memosUrl: "https://127.0.0.1:5230" })).toBe(false);
        expect(sup.canManage({ ...cfg, memosUrl: "http://memos.example.com:5230" })).toBe(false);
        expect(sup.canManage({ ...cfg, memosUrl: "http://localhost:5230" })).toBe(true);
        expect(sup.canManage({ ...cfg, memosUrl: "not a url" })).toBe(false);
    });

    it("probes an existing Memos and parses the profile without spawning", async () => {
        const { cfg } = setup();
        const spawned: string[] = [];
        const sup = new MemosSupervisor(() => cfg, {
            fetchImpl: (async () => profileResponse()) as typeof fetch,
            spawnImpl: ((cmd: string) => {
                spawned.push(cmd);
                return new FakeChild() as unknown as ChildProcess;
            }) as unknown as typeof spawn,
        });
        supervisors.push(sup);
        await sup.ensureRunning();
        expect(spawned).toEqual([]);
        expect(sup.managedChildAlive).toBe(false);
        const p = await sup.probe(500);
        expect(p.reachable).toBe(true);
        expect(p.profile?.version).toBe("26.11.3");
    });

    it("reports probe failures (HTTP error and non-JSON body)", async () => {
        const { cfg } = setup();
        const supHttp = new MemosSupervisor(() => cfg, {
            fetchImpl: (async () => new Response("no", { status: 503 })) as typeof fetch,
            spawnImpl: (() => new FakeChild() as unknown as ChildProcess) as unknown as typeof spawn,
        });
        supervisors.push(supHttp);
        const a = await supHttp.probe(500);
        expect(a.reachable).toBe(false);
        expect(a.error).toMatch(/HTTP 503/);

        const supHtml = new MemosSupervisor(() => cfg, {
            fetchImpl: (async () => new Response("<html>login</html>", { status: 200 })) as typeof fetch,
            spawnImpl: (() => new FakeChild() as unknown as ChildProcess) as unknown as typeof spawn,
        });
        supervisors.push(supHtml);
        const b = await supHtml.probe(500);
        expect(b.reachable).toBe(false);
        expect(b.error).toMatch(/non-JSON/i);
    });

    it("spawns the binary with port/addr/data when unreachable, then adopts it", async () => {
        const { cfg, dataDir } = setup();
        let up = false;
        const calls: string[] = [];
        let spawnedArgs: string[] = [];
        let spawnedCmd = "";
        let spawnedCwd: string | undefined;
        let child: FakeChild | null = null;
        const sup = new MemosSupervisor(() => cfg, {
            fetchImpl: (async (input: any) => {
                calls.push(String(input));
                if (!up) throw new TypeError("fetch failed");
                return profileResponse();
            }) as typeof fetch,
            spawnImpl: ((cmd: string, args: string[], opts: { cwd?: string }) => {
                spawnedCmd = cmd;
                spawnedArgs = args;
                spawnedCwd = opts.cwd;
                child = new FakeChild();
                up = true;
                return child as unknown as ChildProcess;
            }) as unknown as typeof spawn,
            pollIntervalMs: 2,
            startupTimeoutMs: 2000,
        });
        supervisors.push(sup);

        await sup.ensureRunning();
        expect(spawnedCmd).toBe(cfg.memosBinary);
        expect(spawnedArgs).toEqual([
            "--port", "5230",
            "--addr", "127.0.0.1",
            "--data", dataDir,
            "--rate-limit=false",
            "--log-level", "warn",
        ]);
        expect(spawnedCwd).toBe(dataDir);
        expect(sup.pid).toBe(child!.pid);
        expect(sup.managedChildAlive).toBe(true);
        expect(calls.some(u => u.endsWith("/api/instance/profile"))).toBe(true);

        await sup.stop();
        expect(child!.killed).toBe(true);
        expect(sup.managedChildAlive).toBe(false);
        expect(child!.killSignal).toBeUndefined();
    });

    it("surfaces binary path problems before spawning", async () => {
        const { cfg, tmp, binary } = setup();
        let spawns = 0;
        const spawnImpl = (() => {
            spawns++;
            return new FakeChild() as unknown as ChildProcess;
        }) as unknown as typeof spawn;
        const failingFetch = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;

        const missing = new MemosSupervisor(() => ({ ...cfg, memosBinary: join(tmp.home, "missing.exe") }), {
            fetchImpl: failingFetch,
            spawnImpl,
            pollIntervalMs: 1,
            startupTimeoutMs: 300,
        });
        supervisors.push(missing);
        await expect(missing.ensureRunning()).rejects.toThrow(/Memos binary not found/);

        const notFile = new MemosSupervisor(() => ({ ...cfg, memosBinary: tmp.home }), {
            fetchImpl: failingFetch,
            spawnImpl,
            pollIntervalMs: 1,
            startupTimeoutMs: 300,
        });
        supervisors.push(notFile);
        await expect(notFile.ensureRunning()).rejects.toThrow(/not a file/);

        const invalidUrl = new MemosSupervisor(() => ({ ...cfg, memosUrl: "ftp://127.0.0.1:5230" }), {
            fetchImpl: failingFetch,
            spawnImpl,
            pollIntervalMs: 1,
            startupTimeoutMs: 300,
        });
        supervisors.push(invalidUrl);
        await expect(invalidUrl.ensureRunning()).rejects.toThrow(/Memos is not reachable/);

        expect(spawns).toBe(0);
        expect(binary).toBeTruthy();
    });

    it("handles a spawn error and backs off instead of hammering spawn", async () => {
        const { cfg } = setup();
        let spawns = 0;
        const sup = new MemosSupervisor(() => cfg, {
            fetchImpl: (async () => { throw new TypeError("fetch failed"); }) as typeof fetch,
            spawnImpl: (() => {
                spawns++;
                const c = new FakeChild();
                queueMicrotask(() => c.emit("error", new Error("ENOENT")));
                return c as unknown as ChildProcess;
            }) as unknown as typeof spawn,
            pollIntervalMs: 1,
            startupTimeoutMs: 1000,
        });
        supervisors.push(sup);

        await expect(sup.ensureRunning()).rejects.toThrow(/Could not start Memos: ENOENT/);
        expect(spawns).toBe(1);
        await expect(sup.ensureRunning()).rejects.toThrow(/Could not start Memos: ENOENT/);
        expect(spawns).toBe(1);
    });

    it("reports a non-zero child exit during startup and cleans up the child", async () => {
        const { cfg } = setup();
        let child: FakeChild | null = null;
        const sup = new MemosSupervisor(() => cfg, {
            fetchImpl: (async () => { throw new TypeError("fetch failed"); }) as typeof fetch,
            spawnImpl: (() => {
                child = new FakeChild();
                const c = child;
                queueMicrotask(() => c.exitNow(3));
                return c as unknown as ChildProcess;
            }) as unknown as typeof spawn,
            pollIntervalMs: 2,
            startupTimeoutMs: 1000,
        });
        supervisors.push(sup);
        await expect(sup.ensureRunning()).rejects.toThrow(/exited during startup with code 3/);
        expect(sup.managedChildAlive).toBe(false);
        expect(child!.killed).toBe(false);
    });

    it("times out and kills a child that never becomes ready", async () => {
        const { cfg } = setup();
        let child: FakeChild | null = null;
        const sup = new MemosSupervisor(() => cfg, {
            fetchImpl: (async () => { throw new TypeError("fetch failed"); }) as typeof fetch,
            spawnImpl: (() => {
                child = new FakeChild();
                return child as unknown as ChildProcess;
            }) as unknown as typeof spawn,
            pollIntervalMs: 5,
            startupTimeoutMs: 120,
        });
        supervisors.push(sup);
        await expect(sup.ensureRunning()).rejects.toThrow(/did not become ready/);
        expect(child!.killed).toBe(true);
        expect(sup.managedChildAlive).toBe(false);
    });

    it("kills a managed child when settings change and re-adopts the new URL on the next ensure", async () => {
        const { cfg } = setup();
        let current: SupervisorConfig = { ...cfg };
        let up = false;
        let child: FakeChild | null = null;
        const sup = new MemosSupervisor(() => current, {
            fetchImpl: (async () => {
                if (!up) throw new TypeError("fetch failed");
                return profileResponse();
            }) as typeof fetch,
            spawnImpl: (() => {
                child = new FakeChild();
                up = true;
                return child as unknown as ChildProcess;
            }) as unknown as typeof spawn,
            pollIntervalMs: 2,
            startupTimeoutMs: 1000,
        });
        supervisors.push(sup);
        await sup.ensureRunning();
        expect(sup.managedChildAlive).toBe(true);

        current = { ...current, memosUrl: "http://127.0.0.1:5231" };
        sup.reconfigure();
        expect(child!.killed).toBe(true);
        expect(sup.managedChildAlive).toBe(false);
        expect(sup.pid).toBeUndefined();

        // New URL is reachable already (adopted, no new spawn).
        await sup.ensureRunning();
        expect(sup.managedChildAlive).toBe(false);
    });

    it("stop() is safe without a child and after dispose", async () => {
        const { cfg } = setup();
        const sup = new MemosSupervisor(() => cfg, {
            fetchImpl: (async () => profileResponse()) as typeof fetch,
            spawnImpl: (() => new FakeChild() as unknown as ChildProcess) as unknown as typeof spawn,
        });
        await sup.stop();
        await expect(sup.ensureRunning()).rejects.toThrow(/disposed/);
    });
});
