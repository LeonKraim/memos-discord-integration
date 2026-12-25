/**
 * Local HTTP RPC server (127.0.0.1 only).
 *
 *   GET  /health   -> {ok, app, coreVersion}          (no auth; used for liveness)
 *   POST /rpc      -> Bearer <core token>, JSON body {method, params}
 *                     response: {ok:true, result} | {ok:false, error:{code,message}}
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
    APP_NAME,
    CORE_VERSION,
    MAX_RPC_BODY_BYTES,
    type ApiErrorBody,
    type HealthBody,
    type RpcErrorCode,
    type RpcResponse,
} from "../shared/protocol.ts";
import type { CoreApp } from "./app.ts";
import { UserError } from "./errors.ts";
import { log } from "./logger.ts";
import { extractBearer, tokenEquals } from "./token.ts";

export interface CoreServerOptions {
    port: number;
    host?: string;
    token: string;
    app: CoreApp;
}

export interface CoreServer {
    readonly port: number;
    readonly host: string;
    close(): Promise<void>;
}

const STATUS_FOR_CODE: Record<RpcErrorCode, number> = {
    invalid_input: 400,
    unauthorized: 401,
    not_found: 404,
    memos_unavailable: 502,
    internal: 500,
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
    if (res.headersSent) return;
    const text = JSON.stringify(body);
    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(text),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
    });
    res.end(text);
}

function sendError(res: ServerResponse, status: number, code: RpcErrorCode, message: string): void {
    const body: RpcResponse = { ok: false, error: { code, message } };
    sendJson(res, status, body);
}

function readBody(req: IncomingMessage, limit: number): Promise<{ ok: true; text: string } | { ok: false; tooLarge: boolean }> {
    return new Promise(resolve => {
        const chunks: Buffer[] = [];
        let size = 0;
        let done = false;
        const finish = (result: { ok: true; text: string } | { ok: false; tooLarge: boolean }) => {
            if (done) return;
            done = true;
            resolve(result);
        };
        req.on("data", (chunk: Buffer) => {
            if (done) return;
            size += chunk.length;
            if (size > limit) {
                finish({ ok: false, tooLarge: true });
                req.resume();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => finish({ ok: true, text: Buffer.concat(chunks).toString("utf-8") }));
        req.on("error", () => finish({ ok: false, tooLarge: false }));
        req.on("aborted", () => finish({ ok: false, tooLarge: false }));
    });
}

export function createCoreServer(opts: CoreServerOptions): Promise<CoreServer> {
    const host = opts.host ?? "127.0.0.1";

    const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
        try {
            const url = new URL(req.url ?? "/", `http://${host}`);
            const method = (req.method ?? "GET").toUpperCase();

            // Native clients never send Origin; a browser page probing loopback would.
            if (req.headers.origin !== undefined) {
                sendError(res, 403, "unauthorized", "Cross-origin requests are not allowed");
                return;
            }

            if (url.pathname === "/health") {
                if (method !== "GET" && method !== "HEAD") {
                    sendError(res, 405, "invalid_input", "Method not allowed");
                    return;
                }
                const body: HealthBody = { ok: true, app: APP_NAME, coreVersion: CORE_VERSION };
                sendJson(res, 200, body);
                return;
            }

            if (url.pathname === "/rpc") {
                if (method !== "POST") {
                    sendError(res, 405, "invalid_input", "Method not allowed");
                    return;
                }
                const provided = extractBearer(req.headers.authorization);
                if (!tokenEquals(provided, opts.token)) {
                    sendError(res, 401, "unauthorized", "Missing or invalid core token");
                    return;
                }
                const body = await readBody(req, MAX_RPC_BODY_BYTES);
                if (!body.ok) {
                    if (body.tooLarge) {
                        const err: ApiErrorBody = { error: { code: "invalid_input", message: "Request body too large" } };
                        sendJson(res, 413, err);
                    } else {
                        sendError(res, 400, "invalid_input", "Could not read request body");
                    }
                    return;
                }
                let parsed: unknown;
                try {
                    parsed = JSON.parse(body.text);
                } catch {
                    sendError(res, 400, "invalid_input", "Request body is not valid JSON");
                    return;
                }
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
                    sendError(res, 400, "invalid_input", "Request must be a JSON object");
                    return;
                }
                const p = parsed as Record<string, unknown>;
                if (typeof p.method !== "string") {
                    sendError(res, 400, "invalid_input", "Request must include a method name");
                    return;
                }
                try {
                    const result = await opts.app.rpc(p.method, p.params);
                    const ok: RpcResponse = { ok: true, result };
                    sendJson(res, 200, ok);
                } catch (e) {
                    if (e instanceof UserError) {
                        sendError(res, STATUS_FOR_CODE[e.code] ?? 500, e.code, e.message);
                        return;
                    }
                    const msg = e instanceof Error ? e.message : String(e);
                    log("error", `RPC ${p.method} failed: ${msg}`);
                    sendError(res, 500, "internal", `Internal error: ${msg}`);
                }
                return;
            }

            sendError(res, 404, "not_found", "Not found");
        } catch (e) {
            log("error", `HTTP handler error: ${e instanceof Error ? e.message : String(e)}`);
            sendError(res, 500, "internal", "Internal server error");
        }
    };

    return new Promise((resolve, reject) => {
        const server: Server = createServer((req, res) => {
            void handler(req, res);
        });
        server.on("clientError", (_err, socket) => {
            try { socket.destroy(); } catch { /* ignore */ }
        });
        const onError = (err: Error) => {
            reject(err);
        };
        server.once("error", onError);
        server.listen(opts.port, host, () => {
            server.removeListener("error", onError);
            const addr = server.address();
            const actualPort = typeof addr === "object" && addr ? addr.port : opts.port;
            log("info", `Core RPC server listening on http://${host}:${actualPort}`);
            resolve({
                port: actualPort,
                host,
                close: () =>
                    new Promise<void>(done => {
                        try {
                            server.close(() => done());
                            server.closeAllConnections?.();
                        } catch {
                            done();
                        }
                    }),
            });
        });
    });
}
