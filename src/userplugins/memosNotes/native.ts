/**
 * Electron main-process half of the Memos Notes plugin.
 *
 * This module is bundled by Vencord into the native (main process) bundle and
 * exposed to the renderer as `VencordNative.pluginHelpers.MemosNotes`.
 * It only ever talks to the fixed loopback core service and only forwards
 * allow-listed RPC methods — the renderer cannot make it fetch arbitrary URLs.
 */
import { dialog, type IpcMainInvokeEvent } from "electron";
import { readFileSync } from "fs";
import { join } from "path";
import { PLUGIN_CORE_METHODS, type PluginCoreMethod } from "./types";

const DEFAULT_PORT = 5321;
const DEFAULT_TIMEOUT_MS = 20_000;
const BACKUP_TIMEOUT_MS = 120_000;

export interface NativeEnvelope {
    ok: boolean;
    result?: unknown;
    error?: { code: string; message: string };
}

function fail(code: string, message: string): NativeEnvelope {
    return { ok: false, error: { code, message } };
}

function coreHome(): string {
    const override = process.env.MEMOS_NOTES_HOME;
    if (typeof override === "string" && override.trim()) return override.trim();
    const appData = process.env.APPDATA;
    if (typeof appData === "string" && appData) return join(appData, "MemosNotes");
    return join(process.env.USERPROFILE || process.cwd(), "AppData", "Roaming", "MemosNotes");
}

function corePort(): number {
    try {
        const raw = readFileSync(join(coreHome(), "config.json"), "utf8");
        const parsed = JSON.parse(raw) as { port?: unknown };
        const port = parsed?.port;
        if (typeof port === "number" && Number.isInteger(port) && port >= 1024 && port <= 65535) return port;
    } catch {
        // No config yet or unreadable: fall back to the default port.
    }
    return DEFAULT_PORT;
}

function coreToken(): string | null {
    try {
        const token = readFileSync(join(coreHome(), "core-token.txt"), "utf8").trim();
        return /^[0-9a-f]{64}$/i.test(token) ? token : null;
    } catch {
        return null;
    }
}

function isMethod(v: unknown): v is PluginCoreMethod {
    return typeof v === "string" && (PLUGIN_CORE_METHODS as readonly string[]).includes(v);
}

export async function rpc(_event: IpcMainInvokeEvent, method: unknown, params?: unknown): Promise<NativeEnvelope> {
    try {
        if (!isMethod(method)) {
            return fail("invalid_input", "Unknown Memos Notes core method");
        }
        const token = coreToken();
        if (!token) {
            return fail(
                "core_unauthorized",
                "Memos Notes core token is missing. Start the core once (scripts\\install-core.ps1 or npm run core).",
            );
        }
        const port = corePort();
        const timeoutMs = method === "backupNow" ? BACKUP_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
        const body = JSON.stringify({ method, params });
        let response: Response;
        try {
            response = await fetch(`http://127.0.0.1:${port}/rpc`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": `Bearer ${token}`,
                },
                body,
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch (e) {
            const name = (e as { name?: string })?.name;
            if (name === "TimeoutError" || name === "AbortError") {
                return fail("core_timeout", "The Memos Notes core did not respond in time.");
            }
            return fail(
                "core_offline",
                `The Memos Notes core is not running on port ${port}. Run scripts\\install-core.ps1 once, or start it with "npm run core".`,
            );
        }

        let raw: unknown = null;
        try {
            raw = await response.json();
        } catch {
            raw = null;
        }
        if (raw && typeof raw === "object" && typeof (raw as { ok?: unknown }).ok === "boolean") {
            return raw as NativeEnvelope;
        }
        if (response.status === 401 || response.status === 403) {
            return fail(
                "core_unauthorized",
                "The Memos Notes core rejected the access token. Restart the core, or reinstall it with scripts\\install-core.ps1.",
            );
        }
        return fail("core_bad_response", `The Memos Notes core returned an unexpected response (HTTP ${response.status}).`);
    } catch (e) {
        return fail("core_internal", e instanceof Error ? e.message : String(e));
    }
}

export async function pickFolder(_event: IpcMainInvokeEvent, title: unknown, defaultPath?: unknown): Promise<string | null> {
    try {
        const safeTitle = typeof title === "string" && title.trim() ? title.trim().slice(0, 80) : "Choose folder";
        const options: { title: string; properties: Array<"openDirectory" | "createDirectory">; defaultPath?: string } = {
            title: safeTitle,
            properties: ["openDirectory", "createDirectory"],
        };
        if (typeof defaultPath === "string" && defaultPath.trim()) {
            options.defaultPath = defaultPath.trim().slice(0, 260);
        }
        const result = await dialog.showOpenDialog(options);
        if (result.canceled || !result.filePaths?.length) return null;
        return result.filePaths[0];
    } catch {
        return null;
    }
}
