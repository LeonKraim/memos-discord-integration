/**
 * Typed Memos 26.10/26.11 REST adapter.
 *
 * Live-verified against memos 26.11.3 (2026-12-24):
 *   GET    /api/instance/profile (no auth)     -> {version, needsSetup, ...}
 *   POST   /api/users                          body = {username, password, displayName} -> 200 user | 409
 *   POST   /api/auth/signin                    body = {passwordCredentials:{username,password}} -> {accessToken}
 *   POST   /api/users/<u>/personalAccessTokens Bearer session token, {description, expiresInDays:0} -> {token}
 *   POST   /api/memos?memoId=<uid>             body = {content, visibility} -> 200 memo | 409 {code:6} duplicate
 *   GET    /api/memos/<uid>                    -> 200 memo | 404 {code:5}
 *   GET    /api/memos?pageSize=&pageToken=     -> {memos:[...], nextPageToken}
 *   PATCH  /api/memos/<uid>?updateMask=content body = {content}   -> 200 memo
 *   PATCH  /api/memos/<uid>?updateMask=pinned  body = {pinned}    -> 200 memo
 *   DELETE /api/memos/<uid>                    -> 200 {} | 404 {code:5}
 *   POST   /api/attachments                    body = {filename, type, content(base64), memo:"memos/<uid>"} -> 200 attachment
 *   GET    /file/attachments/<uid>             Bearer token -> attachment bytes (401 without auth)
 */
import { MAX_UPLOAD_CHUNK_BYTES, type NoteAttachment } from "../shared/protocol.ts";

export class MemosApiError extends Error {
    readonly status: number;
    readonly apiCode: number | undefined;
    readonly apiMessage: string;
    constructor(status: number, apiCode: number | undefined, apiMessage: string) {
        super(`Memos API error ${status}${apiCode !== undefined ? ` (code ${apiCode})` : ""}: ${apiMessage}`);
        this.name = "MemosApiError";
        this.status = status;
        this.apiCode = apiCode;
        this.apiMessage = apiMessage;
    }
}

export class MemosNetworkError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MemosNetworkError";
    }
}

export interface MemosProfile {
    version?: string;
    commit?: string;
    needsSetup?: boolean;
    accessMode?: string;
}

export interface MemosMemo {
    uid: string;
    name: string;
    creator: string;
    content: string;
    visibility: string;
    pinned: boolean;
    state: string;
    tags: string[];
    createTime: string;
    updateTime: string;
    attachments: NoteAttachment[];
    parent?: string;
}

export interface MemosClientOptions {
    baseUrl: string;
    token?: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
}

export interface DowngradeInfo {
    ok: boolean;
    okMajor?: boolean;
}

export interface SignInResult {
    accessToken: string;
    accessTokenExpireTime?: string;
    user?: { name?: string; username?: string; role?: string };
}

export interface ParsedVersion {
    major: number;
    minor: number;
    patch: number;
}

const DEFAULT_TIMEOUT_MS = 8000;

function stripTrailingSlash(url: string): string {
    return url.replace(/\/+$/, "");
}

export function parseVersion(version: string | undefined | null): ParsedVersion | null {
    if (typeof version !== "string") return null;
    const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(version.trim());
    if (!m) return null;
    return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3] ?? 0) };
}

/**
 * Memos 26.10 and 26.11 speak the API this adapter targets. Newer 26.x minor
 * releases are assumed wire-compatible (flagged ok but not okMajor-verified).
 */
export function checkMemosVersion(version: string | undefined | null): DowngradeInfo {
    const v = parseVersion(version);
    if (!v) return { ok: false, okMajor: false };
    if (v.major !== 26) return { ok: false, okMajor: false };
    return { ok: true, okMajor: v.minor === 10 || v.minor === 11 };
}

function parseSize(v: unknown): number {
    if (typeof v === "number" && Number.isFinite(v)) return Math.max(0, Math.floor(v));
    if (typeof v === "string" && /^\d+$/.test(v.trim())) return Math.min(Number.MAX_SAFE_INTEGER, Number(v.trim()));
    return 0;
}

function normalizeAttachment(raw: unknown): NoteAttachment | null {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Record<string, unknown>;
    const name = typeof r.name === "string" ? r.name : "";
    return {
        name,
        filename: typeof r.filename === "string" ? r.filename : "",
        type: typeof r.type === "string" ? r.type : "",
        size: parseSize(r.size),
    };
}

export function normalizeMemo(raw: unknown): MemosMemo {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const name = typeof r.name === "string" ? r.name : "";
    const uidFromName = name.startsWith("memos/") ? name.slice("memos/".length) : name;
    const uid = typeof r.uid === "string" && r.uid ? r.uid : uidFromName;
    const tags = Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === "string") : [];
    const attachments = Array.isArray(r.attachments)
        ? r.attachments.map(normalizeAttachment).filter((a): a is NoteAttachment => a !== null)
        : [];
    return {
        uid,
        name: name || `memos/${uid}`,
        creator: typeof r.creator === "string" ? r.creator : "",
        content: typeof r.content === "string" ? r.content : "",
        visibility: typeof r.visibility === "string" ? r.visibility : "PRIVATE",
        pinned: r.pinned === true,
        state: typeof r.state === "string" ? r.state : "NORMAL",
        tags,
        createTime: typeof r.createTime === "string" ? r.createTime : "",
        updateTime: typeof r.updateTime === "string" ? r.updateTime : "",
        attachments,
        parent: typeof r.parent === "string" && r.parent ? r.parent : undefined,
    };
}

function apiErrorDetails(body: unknown, fallbackText: string): { code?: number; message: string } {
    if (body && typeof body === "object") {
        const b = body as Record<string, unknown>;
        const code = typeof b.code === "number" ? b.code : typeof b.code === "string" && /^\d+$/.test(b.code) ? Number(b.code) : undefined;
        const message = typeof b.message === "string" && b.message ? b.message : typeof b.error === "string" ? b.error : fallbackText;
        return { code, message };
    }
    return { message: fallbackText };
}

export class MemosClient {
    readonly baseUrl: string;
    token: string;
    private readonly fetchImpl: typeof fetch;
    private readonly timeoutMs: number;

    constructor(opts: MemosClientOptions) {
        this.baseUrl = stripTrailingSlash(opts.baseUrl);
        this.token = opts.token ?? "";
        this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
        this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    }

    private async request<T>(
        method: string,
        path: string,
        opts: { body?: unknown; auth?: boolean; tokenOverride?: string; allowStatuses?: number[]; allowEmptyBody?: boolean; timeoutMs?: number } = {},
    ): Promise<T> {
        const headers: Record<string, string> = { Accept: "application/json" };
        if (opts.body !== undefined) headers["Content-Type"] = "application/json";
        const token = opts.tokenOverride ?? (opts.auth === false ? "" : this.token);
        if (token) headers.Authorization = `Bearer ${token}`;

        let res: Response;
        try {
            res = await this.fetchImpl(this.baseUrl + path, {
                method,
                headers,
                body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
                signal: AbortSignal.timeout(opts.timeoutMs ?? this.timeoutMs),
            });
        } catch (e) {
            const name = e && typeof e === "object" && "name" in e ? String((e as { name?: unknown }).name) : "";
            if (name === "TimeoutError" || name === "AbortError") {
                throw new MemosNetworkError(`Memos request timed out after ${this.timeoutMs}ms (${method} ${path})`);
            }
            const msg = e instanceof Error ? e.message : String(e);
            throw new MemosNetworkError(`Memos is unreachable (${method} ${path}): ${msg}`);
        }

        let text = "";
        try {
            text = await res.text();
        } catch {
            text = "";
        }
        let parsed: unknown = undefined;
        if (text) {
            try {
                parsed = JSON.parse(text);
            } catch {
                parsed = undefined;
            }
        }

        if (!res.ok && !(opts.allowStatuses && opts.allowStatuses.includes(res.status))) {
            const details = apiErrorDetails(parsed, text.slice(0, 200) || res.statusText || `HTTP ${res.status}`);
            throw new MemosApiError(res.status, details.code, details.message);
        }
        // A 2xx that isn't JSON (proxy error page, captive portal, wrong service)
        // must never look like an empty result: an empty memo list would be
        // reconciled as "everything was deleted remotely".
        if (parsed === undefined && res.ok && !opts.allowEmptyBody) {
            const detail = text.trim() ? "Memos returned a non-JSON response" : "Memos returned an empty response";
            throw new MemosApiError(502, undefined, `${detail} (HTTP ${res.status} for ${method} ${path})`);
        }
        return parsed as T;
    }

    async getProfile(): Promise<MemosProfile> {
        const raw = await this.request<Record<string, unknown>>("GET", "/api/instance/profile", { auth: false });
        const r = raw ?? {};
        return {
            version: typeof r.version === "string" ? r.version : undefined,
            commit: typeof r.commit === "string" ? r.commit : undefined,
            needsSetup: r.needsSetup === true,
            accessMode: typeof r.accessMode === "string" ? r.accessMode : undefined,
        };
    }

    async signIn(username: string, password: string): Promise<SignInResult> {
        const raw = await this.request<Record<string, unknown>>("POST", "/api/auth/signin", {
            auth: false,
            body: { passwordCredentials: { username, password } },
        });
        const token = raw?.accessToken;
        if (typeof token !== "string" || !token) {
            throw new MemosApiError(500, undefined, "Sign-in response did not include an access token");
        }
        const user = raw.user && typeof raw.user === "object" ? (raw.user as SignInResult["user"]) : undefined;
        return {
            accessToken: token,
            accessTokenExpireTime: typeof raw.accessTokenExpireTime === "string" ? raw.accessTokenExpireTime : undefined,
            user,
        };
    }

    async createUser(username: string, password: string, displayName?: string): Promise<Record<string, unknown>> {
        return this.request<Record<string, unknown>>("POST", "/api/users", {
            auth: false,
            body: { username, password, displayName: displayName || username },
        });
    }

    async createPersonalAccessToken(sessionToken: string, username: string, description: string): Promise<string> {
        const raw = await this.request<Record<string, unknown>>(
            "POST",
            `/api/users/${encodeURIComponent(username)}/personalAccessTokens`,
            { tokenOverride: sessionToken, body: { description, expiresInDays: 0 } },
        );
        const token = raw?.token;
        if (typeof token !== "string" || !token) {
            throw new MemosApiError(500, undefined, "Memos did not return a personal access token");
        }
        return token;
    }

    async createMemo(input: { uid: string; content: string; visibility?: string }): Promise<MemosMemo> {
        const raw = await this.request<unknown>("POST", `/api/memos?memoId=${encodeURIComponent(input.uid)}`, {
            body: { content: input.content, visibility: input.visibility ?? "PRIVATE" },
        });
        return normalizeMemo(raw);
    }

    async getMemo(uid: string): Promise<MemosMemo> {
        const raw = await this.request<unknown>("GET", `/api/memos/${encodeURIComponent(uid)}`);
        return normalizeMemo(raw);
    }

    async listMemos(opts: { pageSize?: number; maxPages?: number } = {}): Promise<MemosMemo[]> {
        const pageSize = Math.max(1, Math.min(100, opts.pageSize ?? 100));
        const maxPages = Math.max(1, opts.maxPages ?? 200);
        const out: MemosMemo[] = [];
        const seenTokens = new Set<string>();
        let pageToken = "";
        for (let page = 0; page < maxPages; page++) {
            const qs = new URLSearchParams({ pageSize: String(pageSize) });
            if (pageToken) qs.set("pageToken", pageToken);
            const raw = await this.request<Record<string, unknown>>("GET", `/api/memos?${qs.toString()}`);
            if (!raw || typeof raw !== "object") {
                throw new MemosApiError(502, undefined, "Memos returned an unexpected memo list response");
            }
            const list = Array.isArray(raw.memos) ? raw.memos : Array.isArray(raw) ? raw : null;
            if (!list) {
                throw new MemosApiError(502, undefined, "Memos returned an unexpected memo list response");
            }
            for (const item of list) out.push(normalizeMemo(item));
            const next = typeof raw?.nextPageToken === "string" ? raw.nextPageToken : "";
            if (!next || seenTokens.has(next)) break;
            seenTokens.add(next);
            pageToken = next;
        }
        return out;
    }

    async updateMemo(uid: string, patch: { content?: string; pinned?: boolean }): Promise<MemosMemo> {
        const masks: string[] = [];
        const body: Record<string, unknown> = {};
        if (patch.content !== undefined) {
            masks.push("content");
            body.content = patch.content;
        }
        if (patch.pinned !== undefined) {
            masks.push("pinned");
            body.pinned = patch.pinned;
        }
        if (masks.length === 0) return this.getMemo(uid);
        const raw = await this.request<unknown>(
            "PATCH",
            `/api/memos/${encodeURIComponent(uid)}?updateMask=${encodeURIComponent(masks.join(","))}`,
            { body },
        );
        return normalizeMemo(raw);
    }

    async deleteMemo(uid: string): Promise<void> {
        await this.request<unknown>("DELETE", `/api/memos/${encodeURIComponent(uid)}`, { allowStatuses: [404], allowEmptyBody: true });
    }

    /** Upload one attachment to a memo (content is base64). */
    async createAttachment(input: { memoUid: string; filename: string; type: string; content: string }): Promise<NoteAttachment> {
        const raw = await this.request<unknown>("POST", "/api/attachments", {
            body: { filename: input.filename, type: input.type, content: input.content, memo: `memos/${input.memoUid}` },
            timeoutMs: Math.max(this.timeoutMs, 60_000),
        });
        const att = normalizeAttachment(raw);
        if (!att || !att.name) throw new MemosApiError(502, undefined, "Memos returned an unexpected attachment response");
        if (!att.name.includes("/")) att.name = `attachments/${att.name}`;
        if (!att.filename && att.name.startsWith("attachments/")) {
            return { ...att, filename: att.filename || input.filename, type: att.type || input.type };
        }
        return att;
    }

    /**
     * Replace an existing attachment's bytes in place (Memos 26.11 chunked
     * `POST /api/attachments:upload` with `replaceAttachment`). Keeps the
     * attachment's name/memo and returns its updated metadata.
     */
    async replaceAttachment(uid: string, input: { filename: string; type: string; bytes: Buffer }): Promise<NoteAttachment> {
        if (input.bytes.length === 0) throw new MemosApiError(400, undefined, "Attachment is empty");
        const targetName = `attachments/${uid}`;
        const path = "/api/attachments:upload";
        const timeoutMs = Math.max(this.timeoutMs, 60_000);
        const init = await this.request<Record<string, unknown>>("POST", path, {
            body: {
                spec: {
                    attachment: { filename: input.filename, type: input.type },
                    totalSize: String(input.bytes.length),
                    replaceAttachment: targetName,
                },
            },
            timeoutMs,
        });
        const uploadId = init && typeof init.uploadId === "string" ? init.uploadId : "";
        if (!uploadId) throw new MemosApiError(502, undefined, "Memos returned an unexpected upload response");
        const serverMax = init && typeof init.maxChunkSize === "number" && Number.isFinite(init.maxChunkSize) && init.maxChunkSize > 0
            ? Math.floor(init.maxChunkSize)
            : MAX_UPLOAD_CHUNK_BYTES;
        const chunkSize = Math.max(1, Math.min(serverMax, MAX_UPLOAD_CHUNK_BYTES));
        let offset = 0;
        let last: Record<string, unknown> | null = null;
        while (offset < input.bytes.length) {
            const end = Math.min(input.bytes.length, offset + chunkSize);
            last = await this.request<Record<string, unknown>>("POST", path, {
                body: {
                    uploadId,
                    writeOffset: String(offset),
                    data: input.bytes.subarray(offset, end).toString("base64"),
                    finishWrite: end === input.bytes.length,
                },
                timeoutMs,
            });
            offset = end;
        }
        const rawAtt = last && typeof last === "object" ? last.attachment : undefined;
        const att = normalizeAttachment(rawAtt);
        if (!att || !att.name) throw new MemosApiError(502, undefined, "Memos returned an unexpected attachment response");
        return {
            ...att,
            name: targetName,
            filename: att.filename || input.filename,
            type: att.type || input.type,
            size: att.size || input.bytes.length,
        };
    }

    /** Download an attachment's bytes from Memos (`GET /file/attachments/<uid>`). */
    async getAttachmentFile(uid: string): Promise<{ bytes: Buffer; contentType: string }> {
        const path = `/file/attachments/${encodeURIComponent(uid)}`;
        const headers: Record<string, string> = {};
        if (this.token) headers.Authorization = `Bearer ${this.token}`;
        let res: Response;
        try {
            res = await this.fetchImpl(this.baseUrl + path, { method: "GET", headers, signal: AbortSignal.timeout(this.timeoutMs) });
        } catch (e) {
            const name = e && typeof e === "object" && "name" in e ? String((e as { name?: unknown }).name) : "";
            if (name === "TimeoutError" || name === "AbortError") {
                throw new MemosNetworkError(`Memos request timed out after ${this.timeoutMs}ms (GET ${path})`);
            }
            const msg = e instanceof Error ? e.message : String(e);
            throw new MemosNetworkError(`Memos is unreachable (GET ${path}): ${msg}`);
        }
        if (!res.ok) {
            let parsed: unknown = undefined;
            let text = "";
            try {
                text = await res.text();
                parsed = text ? JSON.parse(text) : undefined;
            } catch { /* ignore */ }
            const details = apiErrorDetails(parsed, text.slice(0, 200) || res.statusText || `HTTP ${res.status}`);
            throw new MemosApiError(res.status, details.code, details.message);
        }
        let buf: Buffer;
        try {
            buf = Buffer.from(await res.arrayBuffer());
        } catch {
            throw new MemosNetworkError(`Memos response was interrupted (GET ${path})`);
        }
        if (buf.length > 32 * 1024 * 1024) throw new MemosApiError(502, undefined, "Attachment is too large to download");
        return { bytes: buf, contentType: (res.headers.get("content-type") || "").split(";")[0].trim() };
    }

    /** True when the error is a Memos 409 / code 6 "already exists". */
    static isDuplicate(e: unknown): boolean {
        return e instanceof MemosApiError && (e.status === 409 || e.apiCode === 6);
    }

    /** True when the error is a Memos 404 / code 5 "not found". */
    static isNotFound(e: unknown): boolean {
        return e instanceof MemosApiError && (e.status === 404 || e.apiCode === 5);
    }

    /** True when credentials were rejected. */
    static isAuthError(e: unknown): boolean {
        return e instanceof MemosApiError && (e.status === 401 || e.status === 403);
    }
}
