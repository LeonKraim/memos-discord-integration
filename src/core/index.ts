/**
 * Memos Notes core service entry point.
 * Run with: node src/core/index.ts
 */
import { APP_NAME } from "../shared/protocol.ts";
import { CoreApp } from "./app.ts";
import { resolvePaths } from "./config.ts";
import { log } from "./logger.ts";
import { createCoreServer } from "./server.ts";

async function main(): Promise<void> {
    const paths = resolvePaths(process.env);
    const app = new CoreApp(paths, { startTimers: true });

    let server: Awaited<ReturnType<typeof createCoreServer>>;
    try {
        server = await createCoreServer({ port: app.config.port, token: app.token, app });
    } catch (e) {
        const code = (e as NodeJS.ErrnoException | undefined)?.code;
        if (code === "EADDRINUSE") {
            // Another core may already be running on the port.
            try {
                const res = await fetch(`http://127.0.0.1:${app.config.port}/health`, {
                    signal: AbortSignal.timeout(1500),
                });
                const body = (await res.json()) as { app?: string };
                if (body?.app === APP_NAME) {
                    log("info", `Memos Notes core is already running on port ${app.config.port}; exiting`);
                    await app.dispose();
                    process.exit(0);
                }
            } catch { /* fallthrough */ }
            log("error", `Port ${app.config.port} is already in use by another program. Change "port" in ${paths.configFile}.`);
            await app.dispose();
            process.exit(1);
        }
        log("error", `Could not start core server: ${e instanceof Error ? e.message : String(e)}`);
        await app.dispose();
        process.exit(1);
    }

    app.start();

    let shuttingDown = false;
    const shutdown = async (why: string) => {
        if (shuttingDown) return;
        shuttingDown = true;
        log("info", `Shutting down (${why})`);
        try { await server.close(); } catch { /* ignore */ }
        try { await app.dispose(); } catch { /* ignore */ }
        process.exit(0);
    };
    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
    process.on("unhandledRejection", reason => {
        log("error", `Unhandled rejection: ${reason instanceof Error ? reason.message : String(reason)}`);
    });
    process.on("uncaughtException", err => {
        log("error", `Uncaught exception: ${err.message}`);
    });
}

main().catch(e => {
    log("error", `Fatal startup error: ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
    process.exit(1);
});
