import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dialog } from "../shims/electron.ts";
import { pickFolder, rpc } from "../../src/userplugins/memosNotes/native.ts";

const TOKEN = "a".repeat(64);
const evt = { sender: {} };

let home: string;
let server: Server | null;
let lastHeaders: IncomingMessage["headers"] | null;
let lastBody: string;
let respond: (req: IncomingMessage, res: ServerResponse, body: string) => void;

async function startServer(): Promise<number> {
    return new Promise(resolve => {
        server = createServer((req, res) => {
            lastHeaders = req.headers;
            let body = "";
            req.on("data", c => { body += c; });
            req.on("end", () => {
                lastBody = body;
                respond(req, res, body);
            });
        });
        server.listen(0, "127.0.0.1", () => {
            const addr = server!.address();
            resolve(typeof addr === "object" && addr ? addr.port : 0);
        });
    });
}

function writeConfig(port: number, extra: Record<string, unknown> = {}): void {
    writeFileSync(join(home, "config.json"), JSON.stringify({ port, ...extra }), "utf-8");
}

function writeToken(token: string): void {
    writeFileSync(join(home, "core-token.txt"), token + "\n", "utf-8");
}

beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "mn-native-"));
    process.env.MEMOS_NOTES_HOME = home;
    lastHeaders = null;
    lastBody = "";
    respond = (_req, res) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, result: { ok: true } }));
    };
});

afterEach(async () => {
    delete process.env.MEMOS_NOTES_HOME;
    if (server) {
        await new Promise<void>(r => server!.close(() => r()));
        server = null;
    }
    try { rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe("native rpc bridge", () => {
    it("rejects unknown methods before touching the network", async () => {
        const res = await rpc(evt, "eval", {});
        expect(res).toEqual({ ok: false, error: { code: "invalid_input", message: "Unknown Memos Notes core method" } });
        expect(await rpc(evt, 42)).toEqual({ ok: false, error: { code: "invalid_input", message: "Unknown Memos Notes core method" } });
    });

    it("returns core_unauthorized when the token file is missing or malformed", async () => {
        const res = await rpc(evt, "health");
        expect(res.ok).toBe(false);
        expect(res.error?.code).toBe("core_unauthorized");
        writeToken("short");
        const res2 = await rpc(evt, "health");
        expect(res2.error?.code).toBe("core_unauthorized");
    });

    it("sends POST /rpc with bearer token and JSON body, returns envelope", async () => {
        const port = await startServer();
        writeConfig(port);
        writeToken(TOKEN);
        const res = await rpc(evt, "createNote", { content: "hi" });
        expect(res).toEqual({ ok: true, result: { ok: true } });
        expect(lastHeaders?.authorization).toBe(`Bearer ${TOKEN}`);
        expect(lastHeaders?.["content-type"]).toBe("application/json");
        expect(JSON.parse(lastBody)).toEqual({ method: "createNote", params: { content: "hi" } });
    });

    it("passes through core error envelopes verbatim", async () => {
        const port = await startServer();
        writeConfig(port);
        writeToken(TOKEN);
        respond = (_req, res) => {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: { code: "not_found", message: "Note not found" } }));
        };
        const res = await rpc(evt, "deleteNote", { id: "x" });
        expect(res).toEqual({ ok: false, error: { code: "not_found", message: "Note not found" } });
    });

    it("maps a plain 401/403 response to core_unauthorized", async () => {
        const port = await startServer();
        writeConfig(port);
        writeToken(TOKEN);
        respond = (_req, res) => {
            res.writeHead(401, { "Content-Type": "text/plain" });
            res.end("nope");
        };
        expect((await rpc(evt, "health")).error?.code).toBe("core_unauthorized");
        respond = (_req, res) => {
            res.writeHead(403, { "Content-Type": "text/plain" });
            res.end("nope");
        };
        expect((await rpc(evt, "health")).error?.code).toBe("core_unauthorized");
    });

    it("maps unexpected non-JSON/JSON responses to core_bad_response", async () => {
        const port = await startServer();
        writeConfig(port);
        writeToken(TOKEN);
        respond = (_req, res) => {
            res.writeHead(200, { "Content-Type": "text/html" });
            res.end("<html>proxy</html>");
        };
        const res = await rpc(evt, "health");
        expect(res.error?.code).toBe("core_bad_response");
        expect(res.error?.message).toContain("HTTP 200");

        respond = (_req, res) => {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ unexpected: true }));
        };
        const res2 = await rpc(evt, "health");
        expect(res2.error?.code).toBe("core_bad_response");
        expect(res2.error?.message).toContain("HTTP 500");
    });

    it("returns core_offline with the configured port when nothing is listening", async () => {
        const port = await startServer();
        await new Promise<void>(r => server!.close(() => r()));
        server = null;
        writeConfig(port);
        writeToken(TOKEN);
        const res = await rpc(evt, "status");
        expect(res.ok).toBe(false);
        expect(res.error?.code).toBe("core_offline");
        expect(res.error?.message).toContain(`port ${port}`);
    });

    it("falls back to port 5321 when config has an invalid port", async () => {
        const port = await startServer();
        writeConfig(80); // out of the allowed range
        writeToken(TOKEN);
        // If a real core is running on 5321 this hits it and it rejects our fake
        // token; only the offline case can assert the fallback port message.
        const res = await rpc(evt, "status");
        if (!res.ok) {
            if (res.error?.code === "core_offline") {
                expect(res.error?.message).toContain("port 5321");
            } else {
                expect(["unauthorized", "core_unauthorized"]).toContain(res.error?.code);
            }
        }
        // keep server referenced
        expect(port).toBeGreaterThan(0);
    });
});

describe("native pickFolder", () => {
    const original = dialog.impl;
    afterEach(() => {
        dialog.impl = original;
    });

    it("opens a directory dialog and returns the chosen path", async () => {
        let seen: unknown;
        dialog.impl = async opts => {
            seen = opts;
            return { canceled: false, filePaths: ["C:\\Users\\me\\Backups"] };
        };
        const picked = await pickFolder(evt, "  Choose backup folder  ", "  C:\\Users\\me  ");
        expect(picked).toBe("C:\\Users\\me\\Backups");
        expect(seen).toEqual({
            title: "Choose backup folder",
            properties: ["openDirectory", "createDirectory"],
            defaultPath: "C:\\Users\\me",
        });

        dialog.impl = async opts => {
            seen = opts;
            return { canceled: false, filePaths: ["C:\\Y"] };
        };
        await pickFolder(evt, "", "");
        expect((seen as { title: string }).title).toBe("Choose folder");
        expect("defaultPath" in (seen as object)).toBe(false);
    });

    it("caps long titles and default paths", async () => {
        let seen: { title?: string; defaultPath?: string } | undefined;
        dialog.impl = async opts => {
            seen = opts;
            return { canceled: true, filePaths: [] };
        };
        const res = await pickFolder(evt, "t".repeat(500), "p".repeat(500));
        expect(res).toBeNull();
        expect(seen?.title).toHaveLength(80);
        expect(seen?.defaultPath).toHaveLength(260);
    });

    it("returns null on cancel, empty selection, or dialog errors", async () => {
        dialog.impl = async () => ({ canceled: true, filePaths: ["C:\\Ignored"] });
        expect(await pickFolder(evt, "x")).toBeNull();
        dialog.impl = async () => ({ canceled: false, filePaths: [] });
        expect(await pickFolder(evt, "x")).toBeNull();
        dialog.impl = async () => { throw new Error("dialog crashed"); };
        expect(await pickFolder(evt, "x")).toBeNull();
    });
});
