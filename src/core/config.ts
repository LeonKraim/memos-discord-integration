import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";
import { DEFAULT_CORE_PORT, LIMITS, MEMOS_DEFAULT_URL } from "../shared/protocol.ts";
import { appPaths, resolveHome, type AppPaths } from "./paths.ts";

export const ConfigSchema = z.object({
    memosUrl: z.string().url().refine(u => /^https?:\/\//i.test(u), "memosUrl must be http(s)").default(MEMOS_DEFAULT_URL),
    memosDataDir: z.string().max(LIMITS.maxPath).default(""),
    memosManage: z.boolean().default(true),
    memosBinary: z.string().max(LIMITS.maxPath).default(""),
    username: z.string().min(1).max(36).default("owner"),
    pat: z.string().max(LIMITS.maxPat).default(""),
    backupDir: z.string().max(LIMITS.maxPath).default(""),
    retention: z.number().int().min(LIMITS.minRetention).max(LIMITS.maxRetention).default(14),
    backupIntervalMinutes: z.number().int().min(LIMITS.minIntervalMinutes).max(LIMITS.maxIntervalMinutes).default(360),
    port: z.number().int().min(1024).max(65535).default(DEFAULT_CORE_PORT),
    collapseAfterSeconds: z.number().int().min(LIMITS.minCollapseSeconds).max(LIMITS.maxCollapseSeconds).default(120),
});

export type CoreConfig = z.infer<typeof ConfigSchema>;

export interface ConfigValidationError {
    field: string;
    message: string;
}

export function defaultConfig(paths: AppPaths): CoreConfig {
    return ConfigSchema.parse({
        memosUrl: MEMOS_DEFAULT_URL,
        memosDataDir: paths.defaultMemosDataDir,
        memosBinary: paths.defaultMemosBinary,
        username: "owner",
        pat: "",
        backupDir: "",
    });
}

export function samePath(a: string, b: string): boolean {
    return resolve(a).toLowerCase() === resolve(b).toLowerCase();
}

export function isInside(child: string, parent: string): boolean {
    const rel = relative(resolve(parent).toLowerCase(), resolve(child).toLowerCase());
    return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/** Returns "" when valid, otherwise a human readable reason. */
export function validateConfig(cfg: CoreConfig): string {
    if (!isAbsolute(cfg.memosDataDir)) return "Memos data folder must be an absolute path";
    if (!isAbsolute(cfg.memosBinary)) return "Memos binary path must be an absolute path";
    try {
        const u = new URL(cfg.memosUrl);
        if (u.protocol !== "http:" && u.protocol !== "https:") return "Memos URL must start with http:// or https://";
    } catch {
        return "Memos URL is not a valid URL";
    }
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,34}[A-Za-z0-9])?$/.test(cfg.username)) {
        return "Memos username may only contain letters, digits and hyphens (1-36 chars)";
    }
    if (cfg.backupDir) {
        if (!isAbsolute(cfg.backupDir)) return "Backup folder must be an absolute path";
        if (isInside(cfg.backupDir, cfg.memosDataDir) || samePath(cfg.backupDir, cfg.memosDataDir)) {
            return "Backup folder must not be the Memos data folder or inside it";
        }
    }
    if (cfg.pat && !/^[\x21-\x7e]+$/.test(cfg.pat)) return "Memos access token contains invalid characters";
    if (!Number.isInteger(cfg.retention) || cfg.retention < LIMITS.minRetention || cfg.retention > LIMITS.maxRetention) {
        return `Backup copies to keep must be a whole number from ${LIMITS.minRetention} to ${LIMITS.maxRetention}`;
    }
    if (!Number.isInteger(cfg.backupIntervalMinutes) || cfg.backupIntervalMinutes < LIMITS.minIntervalMinutes || cfg.backupIntervalMinutes > LIMITS.maxIntervalMinutes) {
        return `Backup interval must be a whole number of minutes from ${LIMITS.minIntervalMinutes} to ${LIMITS.maxIntervalMinutes}`;
    }
    if (!Number.isInteger(cfg.collapseAfterSeconds) || cfg.collapseAfterSeconds < LIMITS.minCollapseSeconds || cfg.collapseAfterSeconds > LIMITS.maxCollapseSeconds) {
        return `Bubble collapse timeout must be a whole number of seconds from ${LIMITS.minCollapseSeconds} to ${LIMITS.maxCollapseSeconds}`;
    }
    return "";
}

export function loadConfig(paths: AppPaths): CoreConfig {
    const defaults = defaultConfig(paths);
    if (!existsSync(paths.configFile)) return defaults;
    const raw = JSON.parse(readFileSync(paths.configFile, "utf-8"));
    const parsed = ConfigSchema.safeParse(raw);
    if (!parsed.success) {
        const issues = parsed.error.issues.map(i => `${i.path.join(".") || "config"}: ${i.message}`).join("; ");
        throw new Error(`Invalid config ${paths.configFile}: ${issues}`);
    }
    const cfg = parsed.data;
    if (!cfg.memosDataDir) cfg.memosDataDir = defaults.memosDataDir;
    if (!cfg.memosBinary) cfg.memosBinary = defaults.memosBinary;
    return cfg;
}

export function saveConfig(paths: AppPaths, cfg: CoreConfig): void {
    const reason = validateConfig(cfg);
    if (reason) throw new Error(reason);
    mkdirSync(dirname(paths.configFile), { recursive: true });
    const tmp = `${paths.configFile}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", { encoding: "utf-8", mode: 0o600 });
    renameSync(tmp, paths.configFile);
}

export const PATCHABLE_KEYS = [
    "memosUrl", "memosDataDir", "memosManage", "memosBinary", "username", "pat",
    "backupDir", "retention", "backupIntervalMinutes", "collapseAfterSeconds",
] as const;

export interface ConfigPatchResult {
    ok: boolean;
    config?: CoreConfig;
    errors?: ConfigValidationError[];
}

/** Apply a partial settings patch and validate the merged result. Never throws. */
export function applyConfigPatch(cfg: CoreConfig, patch: Record<string, unknown>, paths: AppPaths): ConfigPatchResult {
    const merged: Record<string, unknown> = { ...cfg };
    const errors: ConfigValidationError[] = [];
    for (const key of PATCHABLE_KEYS) {
        if (patch[key] !== undefined) merged[key] = patch[key];
    }
    const parsed = ConfigSchema.safeParse(merged);
    if (!parsed.success) {
        for (const issue of parsed.error.issues) {
            errors.push({ field: issue.path.join(".") || "config", message: issue.message });
        }
        return { ok: false, errors };
    }
    const next = parsed.data;
    if (!next.memosDataDir) next.memosDataDir = paths.defaultMemosDataDir;
    if (!next.memosBinary) next.memosBinary = paths.defaultMemosBinary;
    const reason = validateConfig(next);
    if (reason) {
        errors.push({ field: "config", message: reason });
        return { ok: false, errors };
    }
    return { ok: true, config: next };
}

export function ensureHome(paths: AppPaths): void {
    mkdirSync(paths.home, { recursive: true });
    mkdirSync(paths.logsDir, { recursive: true });
}

export function resolvePaths(env: NodeJS.ProcessEnv = process.env): AppPaths {
    return appPaths(resolveHome(env));
}

export { join };
