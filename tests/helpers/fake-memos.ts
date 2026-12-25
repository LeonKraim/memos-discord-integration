/**
 * In-memory fake of the Memos 26.11 REST API, exposed as a `fetch` implementation
 * so the core's MemosClient / NotesSync / CoreApp can be exercised with fault
 * injection (offline, 401, 500, garbage, duplicate, pagination, external edits).
 */
import type { NoteAttachment } from "../../src/shared/protocol.ts";
import { extractTags } from "../../src/shared/tags.ts";

export interface FakeAttachmentFile {
    uid: string;
    memoUid: string;
    filename: string;
    type: string;
    bytes: Uint8Array;
}

export interface FakeMemo {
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

export interface FakeUser {
    username: string;
    password: string;
    displayName: string;
}

interface FaultRule {
    method?: string;
    pathIncludes?: string;
    status?: number;
    body?: unknown;
    rawBody?: string;
    network?: boolean;
    message?: string;
    remaining: number;
}

export interface FakeMemosOptions {
    version?: string;
    /** Force `needsSetup` regardless of users (to simulate odd server states). */
    forceNeedsSetup?: boolean;
    /** Server-side tag parser; defaults to a simple '#'-token scanner. */
    tagParser?: (content: string) => string[];
    /** Cap page size returned by listMemos (to force pagination). */
    maxPageSize?: number;
    /** Artificial delay (ms) before answering each request. */
    latencyMs?: number;
}

export function defaultServerTags(content: string): string[] {
    return extractTags(content);
}

function json(status: number, body: unknown): Response {
    if (body === undefined) {
        return new Response("", { status, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });
}

export class FakeMemos {
    readonly baseUrl = "http://fake-memos.local";
    version: string;
    offline = false;
    users = new Map<string, FakeUser>();
    pats = new Map<string, { username: string; description: string }>();
    sessions = new Map<string, string>();
    memos = new Map<string, FakeMemo>();
    attachments = new Map<string, FakeAttachmentFile>();
    /** Chunked uploads created by POST /api/attachments:upload (replace flow). */
    private pendingUploads = new Map<string, {
        replaceUid: string;
        memoUid: string;
        filename: string;
        type: string;
        bytes: Buffer;
    }>();
    requests: Array<{ method: string; path: string; hasAuth: boolean }> = [];
    faults: FaultRule[] = [];
    tagParser: (content: string) => string[];
    maxPageSize: number;
    latencyMs: number;
    forceNeedsSetup?: boolean;

    private counter = 0;
    private clock = 0;
    private readonly fetchImpl: typeof fetch;

    constructor(opts: FakeMemosOptions = {}) {
        this.version = opts.version ?? "26.11.3";
        this.forceNeedsSetup = opts.forceNeedsSetup;
        this.tagParser = opts.tagParser ?? defaultServerTags;
        this.maxPageSize = opts.maxPageSize ?? 1000;
        this.latencyMs = opts.latencyMs ?? 0;
        this.fetchImpl = (input, init) => this.handle(input, init);
    }

    /** Bound fetch function (safe to pass around). */
    get fetch(): typeof fetch {
        return this.fetchImpl;
    }

    private tick(): string {
        this.clock += 1;
        return new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + this.clock * 1000).toISOString();
    }

    private nextToken(prefix: string): string {
        this.counter += 1;
        return `${prefix}_${this.counter}_${"x".repeat(16)}`;
    }

    // ---------------------------------------------------------- test controls

    setOffline(offline: boolean): void {
        this.offline = offline;
    }

    /** Queue a fault; applies to the next matching request unless times > 1. */
    fault(rule: Omit<FaultRule, "remaining"> & { times?: number }): void {
        this.faults.push({
            method: rule.method?.toUpperCase(),
            pathIncludes: rule.pathIncludes,
            status: rule.status,
            body: rule.body,
            rawBody: rule.rawBody,
            network: rule.network,
            message: rule.message,
            remaining: rule.times ?? 1,
        });
    }

    clearFaults(): void {
        this.faults = [];
    }

    requestsFor(method: string, pathIncludes: string): number {
        return this.requests.filter(r => r.method === method.toUpperCase() && r.path.includes(pathIncludes)).length;
    }

    /** External (remote-side) mutation helpers, bypassing auth like a direct Memos edit. */
    addMemo(input: { uid?: string; content: string; creator?: string; pinned?: boolean; parent?: string }): FakeMemo {
        this.counter += 1;
        const uid = input.uid ?? `remote-${this.counter}`;
        const now = this.tick();
        const memo: FakeMemo = {
            uid,
            name: `memos/${uid}`,
            creator: input.creator ?? "users/owner",
            content: input.content,
            visibility: "PRIVATE",
            pinned: input.pinned ?? false,
            state: "NORMAL",
            tags: this.tagParser(input.content),
            createTime: now,
            updateTime: now,
            attachments: [],
            parent: input.parent,
        };
        this.memos.set(uid, memo);
        return memo;
    }

    editMemo(uid: string, patch: { content?: string; pinned?: boolean }): FakeMemo | null {
        const memo = this.memos.get(uid);
        if (!memo) return null;
        if (patch.content !== undefined) {
            memo.content = patch.content;
            memo.tags = this.tagParser(patch.content);
        }
        if (patch.pinned !== undefined) memo.pinned = patch.pinned;
        memo.updateTime = this.tick();
        return memo;
    }

    deleteMemoDirect(uid: string): boolean {
        return this.memos.delete(uid);
    }

    getMemoDirect(uid: string): FakeMemo | undefined {
        return this.memos.get(uid);
    }

    memosByCreator(creator: string): FakeMemo[] {
        return [...this.memos.values()].filter(m => m.creator === creator);
    }

    /** Directly add an attachment to a memo (remote-side mutation). */
    addAttachmentDirect(memoUid: string, input: { filename: string; type: string; bytes: Uint8Array | Buffer | string }): FakeAttachmentFile | null {
        const memo = this.memos.get(memoUid);
        if (!memo) return null;
        const attUid = `att-${++this.counter}`;
        const bytes = typeof input.bytes === "string"
            ? Buffer.from(input.bytes, "base64")
            : Buffer.from(input.bytes);
        const file: FakeAttachmentFile = { uid: attUid, memoUid, filename: input.filename, type: input.type, bytes };
        this.attachments.set(attUid, file);
        memo.attachments.push({ name: `attachments/${attUid}`, filename: input.filename, type: input.type, size: bytes.length });
        return file;
    }

    attachmentsFor(memoUid: string): FakeAttachmentFile[] {
        return [...this.attachments.values()].filter(a => a.memoUid === memoUid);
    }

    // ---------------------------------------------------------- request handling

    private authOwner(init?: RequestInit): string | null {
        const headers = new Headers(init?.headers as HeadersInit | undefined);
        const auth = headers.get("authorization") ?? "";
        const m = /^Bearer\s+(\S+)$/i.exec(auth.trim());
        if (!m) return null;
        const token = m[1];
        if (this.pats.has(token)) return this.pats.get(token)!.username;
        if (this.sessions.has(token)) return this.sessions.get(token)!;
        return null;
    }

    private async handle(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
        const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
        const method = (init?.method ?? "GET").toUpperCase();
        const path = url.pathname + url.search;
        this.requests.push({ method, path, hasAuth: !!init?.headers && Object.keys(init.headers as object).some(k => k.toLowerCase() === "authorization") });

        if (this.latencyMs > 0) await new Promise(r => setTimeout(r, this.latencyMs));

        // Fault rules can simulate network failures or arbitrary responses.
        for (const rule of this.faults) {
            if (rule.remaining <= 0) continue;
            if (rule.method && rule.method !== method) continue;
            if (rule.pathIncludes && !path.includes(rule.pathIncludes)) continue;
            rule.remaining -= 1;
            if (rule.network) throw new TypeError(rule.message ?? "fetch failed");
            if (rule.rawBody !== undefined) {
                return new Response(rule.rawBody, { status: rule.status ?? 200 });
            }
            return json(rule.status ?? 500, rule.body ?? { code: 2, message: "injected fault" });
        }

        if (this.offline) throw new TypeError("fetch failed");

        const body: Record<string, unknown> = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};

        try {
            // --- Profile (no auth)
            if (method === "GET" && url.pathname === "/api/instance/profile") {
                const needsSetup = this.forceNeedsSetup ?? this.users.size === 0;
                return json(200, {
                    version: this.version,
                    commit: "fakecommit",
                    needsSetup,
                    accessMode: "PRIVATE",
                });
            }

            // --- Create user (no auth)
            if (method === "POST" && url.pathname === "/api/users") {
                const username = typeof body.username === "string" ? body.username : "";
                const password = typeof body.password === "string" ? body.password : "";
                if (!username || !password) return json(400, { code: 3, message: "username and password are required" });
                if (this.users.has(username)) return json(409, { code: 6, message: "user already exists" });
                this.users.set(username, {
                    username,
                    password,
                    displayName: typeof body.displayName === "string" ? body.displayName : username,
                });
                return json(200, { name: `users/${username}`, username });
            }

            // --- Sign in (no auth)
            if (method === "POST" && url.pathname === "/api/auth/signin") {
                const creds = (body.passwordCredentials ?? {}) as { username?: string; password?: string };
                const user = creds.username ? this.users.get(creds.username) : undefined;
                if (!user || user.password !== creds.password) {
                    return json(401, { code: 16, message: "incorrect username or password" });
                }
                const token = this.nextToken("session");
                this.sessions.set(token, user.username);
                return json(200, {
                    accessToken: token,
                    accessTokenExpireTime: "9999-12-31T23:59:59Z",
                    user: { name: `users/${user.username}`, username: user.username, role: "OWNER" },
                });
            }

            // --- Personal access tokens
            const patMatch = /^\/api\/users\/([^/]+)\/personalAccessTokens$/.exec(url.pathname);
            if (method === "POST" && patMatch) {
                const username = decodeURIComponent(patMatch[1]);
                const owner = this.authOwner(init);
                if (!owner) return json(401, { code: 16, message: "unauthenticated" });
                if (owner !== username) return json(403, { code: 7, message: "permission denied" });
                if (!this.users.has(username)) return json(404, { code: 5, message: "user not found" });
                const token = this.nextToken("memos_pat_fake");
                this.pats.set(token, {
                    username,
                    description: typeof body.description === "string" ? body.description : "",
                });
                return json(200, { token, description: body.description ?? "", expiresAt: null });
            }

            // --- Attachments (auth required)
            if (method === "POST" && url.pathname === "/api/attachments") {
                const owner = this.authOwner(init);
                if (!owner) return json(401, { code: 16, message: "unauthenticated" });
                const memoRef = typeof body.memo === "string" ? body.memo : "";
                const memoUid = memoRef.startsWith("memos/") ? memoRef.slice("memos/".length) : memoRef;
                const memo = this.memos.get(memoUid);
                if (!memo) return json(404, { code: 5, message: "memo not found" });
                if (memo.creator !== `users/${owner}`) return json(403, { code: 7, message: "permission denied" });
                const filename = typeof body.filename === "string" ? body.filename : "";
                if (!filename.trim()) return json(400, { code: 3, message: "filename is required" });
                if (typeof body.content !== "string") return json(400, { code: 3, message: "content is required" });
                const bytes = Buffer.from(body.content, "base64");
                const attUid = `att-${++this.counter}`;
                const type = typeof body.type === "string" && body.type
                    ? body.type
                    : (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 ? "image/png" : "application/octet-stream");
                const createTime = this.tick();
                this.attachments.set(attUid, { uid: attUid, memoUid, filename, type, bytes });
                memo.attachments.push({ name: `attachments/${attUid}`, filename, type, size: bytes.length });
                return json(200, {
                    name: `attachments/${attUid}`,
                    creator: `users/${owner}`,
                    filename,
                    type,
                    content: "",
                    externalLink: "",
                    size: String(bytes.length),
                    createTime,
                });
            }

            if (method === "POST" && url.pathname === "/api/attachments:upload") {
                const owner = this.authOwner(init);
                if (!owner) return json(401, { code: 16, message: "unauthenticated" });
                const uploadId = typeof body.uploadId === "string" ? body.uploadId : "";
                if (!uploadId) {
                    const spec = (body.spec ?? {}) as Record<string, unknown>;
                    const attachment = (spec.attachment ?? {}) as Record<string, unknown>;
                    const replaceRef = typeof spec.replaceAttachment === "string" ? spec.replaceAttachment : "";
                    const replaceUid = replaceRef.startsWith("attachments/") ? replaceRef.slice("attachments/".length) : "";
                    const target = replaceUid ? this.attachments.get(replaceUid) : undefined;
                    const memo = target ? this.memos.get(target.memoUid) : undefined;
                    if (!target || !memo) return json(404, { code: 5, message: "attachment not found" });
                    if (memo.creator !== `users/${owner}`) return json(403, { code: 7, message: "permission denied" });
                    const filename = typeof attachment.filename === "string" ? attachment.filename : "";
                    const type = typeof attachment.type === "string" ? attachment.type : "";
                    if (!filename.trim()) return json(400, { code: 3, message: "filename is required" });
                    const nextId = `upload-${++this.counter}`;
                    this.pendingUploads.set(nextId, {
                        replaceUid,
                        memoUid: target.memoUid,
                        filename,
                        type,
                        bytes: Buffer.alloc(0),
                    });
                    return json(200, {
                        uploadId: nextId,
                        committedSize: "0",
                        maxChunkSize: 2 * 1024 * 1024,
                    });
                }
                const pending = this.pendingUploads.get(uploadId);
                if (!pending) return json(404, { code: 5, message: "upload not found" });
                const writeOffset = Number(body.writeOffset ?? 0);
                if (!Number.isInteger(writeOffset) || writeOffset !== pending.bytes.length) {
                    return json(400, { code: 3, message: "invalid writeOffset" });
                }
                if (typeof body.data !== "string") return json(400, { code: 3, message: "data is required" });
                const chunk = Buffer.from(body.data, "base64");
                pending.bytes = Buffer.concat([pending.bytes, chunk]);
                if (body.finishWrite !== true) {
                    return json(200, { uploadId, committedSize: String(pending.bytes.length) });
                }
                const target = this.attachments.get(pending.replaceUid);
                const memo = target ? this.memos.get(target.memoUid) : undefined;
                if (!target || !memo) return json(404, { code: 5, message: "attachment not found" });
                target.filename = pending.filename;
                target.type = pending.type || "application/octet-stream";
                target.bytes = new Uint8Array(pending.bytes);
                const attName = `attachments/${pending.replaceUid}`;
                memo.attachments = memo.attachments.map(a => (
                    a.name === attName
                        ? { ...a, filename: target.filename, type: target.type, size: target.bytes.length }
                        : a
                ));
                memo.updateTime = this.tick();
                this.pendingUploads.delete(uploadId);
                return json(200, {
                    uploadId,
                    attachment: {
                        name: attName,
                        filename: target.filename,
                        type: target.type,
                        size: String(target.bytes.length),
                        createTime: memo.createTime,
                    },
                });
            }

            const fileMatch = /^\/file\/attachments\/([^/]+)$/.exec(url.pathname);
            if (method === "GET" && fileMatch) {
                const owner = this.authOwner(init);
                if (!owner) return json(401, { code: 16, message: "unauthenticated" });
                const uid = decodeURIComponent(fileMatch[1]);
                const file = this.attachments.get(uid);
                if (!file) return json(404, { code: 5, message: "attachment not found" });
                const memo = this.memos.get(file.memoUid);
                if (memo && memo.creator !== `users/${owner}`) return json(403, { code: 7, message: "permission denied" });
                return new Response(new Uint8Array(file.bytes), {
                    status: 200,
                    headers: { "Content-Type": file.type || "application/octet-stream" },
                });
            }

            // Everything below requires auth.
            if (url.pathname.startsWith("/api/memos")) {
                const owner = this.authOwner(init);
                if (!owner) return json(401, { code: 16, message: "unauthenticated" });

                if (method === "POST" && url.pathname === "/api/memos") {
                    const memoId = url.searchParams.get("memoId") ?? "";
                    const uid = memoId || `gen-${++this.counter}`;
                    if (this.memos.has(uid)) return json(409, { code: 6, message: "memo already exists" });
                    const content = typeof body.content === "string" ? body.content : "";
                    const now = this.tick();
                    const memo: FakeMemo = {
                        uid,
                        name: `memos/${uid}`,
                        creator: `users/${owner}`,
                        content,
                        visibility: typeof body.visibility === "string" ? body.visibility : "PRIVATE",
                        pinned: body.pinned === true,
                        state: "NORMAL",
                        tags: this.tagParser(content),
                        createTime: now,
                        updateTime: now,
                        attachments: [],
                    };
                    this.memos.set(uid, memo);
                    return json(200, memo);
                }

                if (method === "GET" && url.pathname === "/api/memos") {
                    const all = [...this.memos.values()].sort((a, b) => a.createTime.localeCompare(b.createTime) || a.uid.localeCompare(b.uid));
                    const asked = Number(url.searchParams.get("pageSize") ?? 100) || 100;
                    const pageSize = Math.max(1, Math.min(asked, this.maxPageSize));
                    const offset = Number(url.searchParams.get("pageToken") ?? "0") || 0;
                    const page = all.slice(offset, offset + pageSize);
                    const next = offset + pageSize < all.length ? String(offset + pageSize) : "";
                    return json(200, next ? { memos: page, nextPageToken: next } : { memos: page });
                }

                const memoMatch = /^\/api\/memos\/([^/]+)$/.exec(url.pathname);
                if (memoMatch) {
                    const uid = decodeURIComponent(memoMatch[1]);
                    const memo = this.memos.get(uid);
                    if (method === "GET") {
                        if (!memo) return json(404, { code: 5, message: "memo not found" });
                        return json(200, memo);
                    }
                    if (method === "PATCH") {
                        if (!memo) return json(404, { code: 5, message: "memo not found" });
                        if (memo.creator !== `users/${owner}`) return json(403, { code: 7, message: "permission denied" });
                        const mask = (url.searchParams.get("updateMask") ?? "").split(",").map(s => s.trim()).filter(Boolean);
                        if (mask.includes("content") && typeof body.content === "string") {
                            memo.content = body.content;
                            memo.tags = this.tagParser(body.content);
                        }
                        if (mask.includes("pinned")) memo.pinned = body.pinned === true;
                        memo.updateTime = this.tick();
                        return json(200, memo);
                    }
                    if (method === "DELETE") {
                        if (!memo) return json(404, { code: 5, message: "memo not found" });
                        if (memo.creator !== `users/${owner}`) return json(403, { code: 7, message: "permission denied" });
                        this.memos.delete(uid);
                        return json(200, {});
                    }
                }
            }

            return json(404, { code: 5, message: `no route for ${method} ${url.pathname}` });
        } catch (e) {
            return json(500, { code: 2, message: e instanceof Error ? e.message : String(e) });
        }
    }
}
