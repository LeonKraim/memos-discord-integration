/**
 * Core application object: owns config, state DB, Memos supervisor, sync
 * engine and backup scheduler, and exposes the RPC methods used by the plugin.
 */
import { randomBytes } from "node:crypto";
import {
    APP_NAME,
    CORE_METHODS,
    CORE_VERSION,
    LIMITS,
    LOCAL_ATTACHMENT_PREFIX,
    MAX_ATTACHMENTS_PER_NOTE,
    MAX_ATTACHMENT_BYTES,
    MAX_UPLOAD_CHUNK_BYTES,
    NOTE_POSITIONS_KV_KEY,
    SERVER_ATTACHMENT_PREFIX,
    base64ToBytes,
    checkAttachmentFilename,
    checkAttachmentType,
    checkBase64,
    checkContent,
    checkNotePositions,
    checkUploadId,
    errorMessage,
    guessMimeType,
    isLocalAttachmentName,
    isUid,
    randomUid,
    sanitizeAttachmentFilename,
    type AttachmentData,
    type BackupResult,
    type BackupStatus,
    type BeginAttachmentResult,
    type CoreMethod,
    type CoreStatus,
    type MemosStatus,
    type Note,
    type NoteAttachment,
    type PublicSettings,
    type RemoteImageData,
    type UploadProgress,
} from "../shared/protocol.ts";
import { extractTags } from "../shared/tags.ts";
import { filterNotes, sortConversation } from "../shared/notes.ts";
import {
    BackupScheduler,
    listSnapshots,
    runBackup,
    type BackupOptions,
} from "./backup.ts";
import { applyConfigPatch, defaultConfig, loadConfig, saveConfig, type CoreConfig } from "./config.ts";
import { invalidInput, notFound, UserError } from "./errors.ts";
import { initLogger, log, tailLogs as readLogTail } from "./logger.ts";
import { checkMemosVersion, MemosClient, MemosApiError, MemosNetworkError, type MemosProfile } from "./memos-client.ts";
import { MemosSupervisor, type ProbeResult, type SupervisorOptions } from "./memos-supervisor.ts";
import { NotesSync, type SyncReport } from "./notes-service.ts";
import type { AppPaths } from "./paths.ts";
import { rowToNote, StateDb, type NoteRow } from "./state-db.ts";
import { loadOrCreateToken } from "./token.ts";
import { UploadStore } from "./uploads.ts";

const REMOTE_IMAGE_MAX_URL = 4096;
const REMOTE_IMAGE_TIMEOUT_MS = 15_000;

/** Sniff common raster image formats from their magic bytes. */
function sniffImageType(bytes: Uint8Array): string {
    const b = bytes;
    if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
        return "image/png";
    }
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
    if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "image/gif";
    if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
        return "image/webp";
    }
    if (b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d) return "image/bmp";
    if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70 && ((b[8] === 0x61 && b[9] === 0x76 && b[10] === 0x69 && b[11] === 0x66) || (b[8] === 0x61 && b[9] === 0x76 && b[10] === 0x69 && b[11] === 0x73))) {
        return "image/avif";
    }
    return "";
}

function extensionForImageType(type: string): string {
    switch (type.toLowerCase()) {
        case "image/png": return "png";
        case "image/jpeg":
        case "image/jpg": return "jpg";
        case "image/gif": return "gif";
        case "image/webp": return "webp";
        case "image/avif": return "avif";
        case "image/bmp": return "bmp";
        case "image/svg+xml": return "svg";
        default: return "img";
    }
}

async function readImageBody(res: Response, maxBytes: number): Promise<Buffer> {
    const body = res.body as ReadableStream<Uint8Array> | null | undefined;
    if (body && typeof (body as ReadableStream<Uint8Array>).getReader === "function") {
        const reader = body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value || value.byteLength === 0) continue;
                total += value.byteLength;
                if (total > maxBytes) {
                    try { await reader.cancel(); } catch { /* ignore */ }
                    throw invalidInput("Image is too large (max 10 MB)");
                }
                chunks.push(value);
            }
        } catch (e) {
            if (e instanceof UserError) throw e;
            throw new UserError("internal", "Couldn't finish loading that image");
        }
        return Buffer.concat(chunks.map(c => Buffer.from(c)));
    }
    let buf: ArrayBuffer;
    try {
        buf = await res.arrayBuffer();
    } catch {
        throw new UserError("internal", "Couldn't finish loading that image");
    }
    if (buf.byteLength > maxBytes) throw invalidInput("Image is too large (max 10 MB)");
    return Buffer.from(new Uint8Array(buf));
}

export interface CoreAppOptions {
    fetchImpl?: typeof fetch;
    /** Enable background timers (sync retries, periodic reconcile, backup schedule). */
    startTimers?: boolean;
    echoLogs?: boolean;
    schedulerStartupDelayMs?: number;
    supervisor?: Partial<SupervisorOptions>;
    /** Override clock-based "now" for tests. */
    now?: () => Date;
}

interface BackupLast {
    runAt: string;
    ok: boolean;
    error?: string;
    snapshot?: string;
}

export class CoreApp {
    readonly paths: AppPaths;
    readonly token: string;
    config: CoreConfig;
    configError: string | null = null;
    private readonly opts: CoreAppOptions;
    private readonly db: StateDb;
    private readonly uploads: UploadStore;
    private readonly supervisor: MemosSupervisor;
    private readonly sync: NotesSync;
    private readonly scheduler: BackupScheduler;
    private started = false;
    private disposed = false;
    private accountPromise: Promise<void> | null = null;
    private lastProbe: { at: number; url: string; result: ProbeResult } | null = null;
    private probeInflight: Promise<ProbeResult> | null = null;
    private lastSyncKick = 0;
    private initialBackupKicked = false;
    private lastSyncError: string | null = null;

    constructor(paths: AppPaths, opts: CoreAppOptions = {}) {
        this.paths = paths;
        this.opts = opts;
        initLogger(paths.logFile, { echo: opts.echoLogs });
        let cfg: CoreConfig;
        try {
            cfg = loadConfig(paths);
        } catch (e) {
            this.configError = errorMessage(e);
            log("error", `Could not load config (${this.configError}); starting with defaults`);
            cfg = defaultConfig(paths);
        }
        this.config = cfg;
        this.token = loadOrCreateToken(paths.tokenFile);
        this.db = new StateDb(paths.stateDb);
        this.uploads = new UploadStore(paths.uploadsDir, {
            now: opts.now ? () => opts.now!().getTime() : undefined,
        });
        this.supervisor = new MemosSupervisor(
            () => ({
                memosUrl: this.config.memosUrl,
                memosDataDir: this.config.memosDataDir,
                memosManage: this.config.memosManage,
                memosBinary: this.config.memosBinary,
            }),
            { fetchImpl: opts.fetchImpl, ...opts.supervisor },
        );
        this.sync = new NotesSync({
            db: this.db,
            getClient: () => this.makeClient(),
            getUsername: () => this.config.username,
            ensureReady: () => this.ensureReady(),
            onReport: r => this.recordSyncReport(r),
            timers: { enabled: opts.startTimers !== false },
            now: opts.now,
            uploads: this.uploads,
        });
        this.scheduler = new BackupScheduler({
            getConfig: () => ({
                backupDir: this.config.backupDir,
                retention: this.config.retention,
                backupIntervalMinutes: this.config.backupIntervalMinutes,
                memosDataDir: this.config.memosDataDir,
            }),
            getLastRunAt: () => {
                const last = this.db.getJsonKv<BackupLast | null>("backup.last", null);
                return last?.runAt ?? null;
            },
            run: o => this.executeBackup(o),
            startupDelayMs: opts.schedulerStartupDelayMs ?? 30_000,
            now: opts.now,
        });
    }

    start(): void {
        if (this.started) return;
        this.started = true;
        log("info", `Memos Notes core v${CORE_VERSION} starting (home: ${this.paths.home}, port: ${this.config.port})`);
        this.sync.startPeriodic();
        this.scheduler.start();
        try {
            this.uploads.ensureDir();
            void this.uploads.cleanup(this.sync.referencedUploadIds()).catch(() => {});
        } catch { /* staging dir is created on demand */ }
        this.sync.kick();
    }

    async dispose(): Promise<void> {
        if (this.disposed) return;
        this.disposed = true;
        this.sync.stop();
        this.scheduler.stop();
        try {
            await this.supervisor.stop();
        } catch { /* ignore */ }
        try {
            this.db.close();
        } catch { /* ignore */ }
        log("info", "Memos Notes core stopped");
    }

    private makeClient(): MemosClient {
        return new MemosClient({
            baseUrl: this.config.memosUrl,
            token: this.config.pat,
            fetchImpl: this.opts.fetchImpl,
        });
    }

    private nowIso(): string {
        return (this.opts.now ? this.opts.now() : new Date()).toISOString();
    }

    // ---------------------------------------------------------------- Memos readiness

    /** Ensure Memos is running and an access token is configured (creates the owner account on first run). */
    ensureReady(): Promise<void> {
        if (this.accountPromise) return this.accountPromise;
        const p = this.doEnsureReady().finally(() => {
            if (this.accountPromise === p) this.accountPromise = null;
        });
        this.accountPromise = p;
        return p;
    }

    private async doEnsureReady(): Promise<void> {
        const cfg = this.config;
        await this.supervisor.ensureRunning();
        const client = this.makeClient();
        let profile: MemosProfile;
        try {
            profile = await client.getProfile();
        } catch (e) {
            throw new Error(`Memos is not reachable at ${cfg.memosUrl}: ${errorMessage(e)}`);
        }
        this.lastProbe = { at: Date.now(), url: cfg.memosUrl, result: { reachable: true, profile } };

        if (profile.needsSetup) {
            await this.setupAccount(cfg.username);
            return;
        }
        if (!cfg.pat) {
            throw new Error(
                "Memos is already set up, but Memos Notes has no access token. Open Memos Notes settings and paste a Personal Access Token.",
            );
        }
    }

    private async setupAccount(username: string): Promise<void> {
        const client = this.makeClient();
        const password = randomBytes(24).toString("base64url");
        log("info", `First run: creating local Memos owner account "${username}"`);
        try {
            await client.createUser(username, password, username);
        } catch (e) {
            if (e instanceof MemosApiError && (e.status === 409 || e.status === 400)) {
                throw new Error(`Memos refused to create the owner account "${username}": ${e.apiMessage}`);
            }
            throw e;
        }
        const session = await client.signIn(username, password);
        const pat = await client.createPersonalAccessToken(session.accessToken, username, "Memos Notes local core");
        this.config = { ...this.config, pat };
        saveConfig(this.paths, this.config);
        this.lastProbe = null;
        log("info", "Memos owner account created; access token saved to config");
    }

    // ---------------------------------------------------------------- probe cache / status

    private async getProbe(): Promise<ProbeResult> {
        const url = this.config.memosUrl;
        if (this.lastProbe && this.lastProbe.url === url && Date.now() - this.lastProbe.at < 1500) {
            return this.lastProbe.result;
        }
        if (this.probeInflight) return this.probeInflight;
        const p = this.supervisor
            .probe(1200)
            .then(result => {
                this.lastProbe = { at: Date.now(), url, result };
                return result;
            })
            .finally(() => {
                if (this.probeInflight === p) this.probeInflight = null;
            });
        this.probeInflight = p;
        return p;
    }

    private currentVersion(): string | null {
        return this.lastProbe?.result.profile?.version ?? null;
    }

    private publicSettings(): PublicSettings {
        const c = this.config;
        return {
            memosUrl: c.memosUrl,
            memosDataDir: c.memosDataDir,
            memosManage: c.memosManage,
            memosBinary: c.memosBinary,
            username: c.username,
            patConfigured: Boolean(c.pat),
            backupDir: c.backupDir,
            retention: c.retention,
            backupIntervalMinutes: c.backupIntervalMinutes,
            port: c.port,
            collapseAfterSeconds: c.collapseAfterSeconds,
        };
    }

    private backupStatus(): BackupStatus {
        const c = this.config;
        const last = this.db.getJsonKv<BackupLast | null>("backup.last", null);
        const status: BackupStatus = {
            configured: Boolean(c.backupDir),
            dir: c.backupDir,
            snapshots: c.backupDir ? listSnapshots(c.backupDir).length : 0,
            retention: c.retention,
            intervalMinutes: c.backupIntervalMinutes,
        };
        if (last) {
            status.lastRunAt = last.runAt;
            status.lastOk = last.ok;
            if (last.snapshot) status.lastSnapshot = last.snapshot;
            if (!last.ok && last.error) status.lastError = last.error;
        }
        return status;
    }

    async status(): Promise<CoreStatus> {
        const cfg = this.config;
        const probe = await this.getProbe();
        const profile = probe.profile;
        const version = profile?.version;
        const ver = checkMemosVersion(version);
        let memosError: string | undefined;
        if (this.configError) {
            memosError = undefined; // config error is about the core, surfaced in logs/settings; keep memos status clean
        }
        if (!probe.reachable) {
            memosError = probe.error ?? "Memos is not reachable";
        } else if (version && !ver.ok) {
            memosError = `Unsupported Memos version ${version} (expected 26.10.x or 26.11.x)`;
        } else if (!cfg.pat && !profile?.needsSetup) {
            memosError = "No Memos access token configured";
        } else if (!profile?.needsSetup && this.lastSyncError) {
            memosError = this.lastSyncError;
        }
        const memos: MemosStatus = {
            configured: Boolean(cfg.pat) || profile?.needsSetup === true,
            reachable: probe.reachable,
            managed: this.supervisor.canManage(cfg),
            running: probe.reachable || this.supervisor.managedChildAlive,
            version: version ?? undefined,
            versionOk: version ? ver.ok : undefined,
            needsSetup: profile?.needsSetup,
            error: memosError,
        };
        const counts = this.db.counts();
        return {
            ok: true,
            app: APP_NAME,
            coreVersion: CORE_VERSION,
            time: this.nowIso(),
            memos,
            backup: this.backupStatus(),
            notes: counts,
        };
    }

    private recordSyncReport(report: SyncReport): void {
        this.db.setJsonKv("sync.last", { at: this.nowIso(), ok: report.ok, error: report.error ?? null });
        if (report.ok && !report.error) {
            this.lastSyncError = null;
        } else if (report.error) {
            this.lastSyncError = report.error;
        }
        if (report.ok && !report.error && !this.initialBackupKicked && this.config.backupDir) {
            const last = this.db.getJsonKv<BackupLast | null>("backup.last", null);
            if (!last?.runAt) {
                this.initialBackupKicked = true;
                void this.scheduler.runNow(this.currentVersion() ?? undefined);
            }
        }
    }

    // ---------------------------------------------------------------- backup

    private async executeBackup(o: BackupOptions): Promise<BackupResult> {
        const res = await runBackup({ ...o, memosVersion: o.memosVersion ?? this.currentVersion() ?? undefined });
        const last: BackupLast = {
            runAt: res.finishedAt,
            ok: res.ok,
            error: res.ok ? undefined : (res.error ?? "Backup failed"),
            snapshot: res.snapshot,
        };
        this.db.setJsonKv("backup.last", last);
        return res;
    }

    private async backupNow(): Promise<BackupResult> {
        const startedAt = this.nowIso();
        if (!this.config.backupDir) {
            return { ok: false, error: "No backup folder is configured", startedAt, finishedAt: this.nowIso() };
        }
        const res = await this.scheduler.runNow(this.currentVersion() ?? undefined);
        if (!res) {
            return { ok: false, error: "No backup folder is configured", startedAt, finishedAt: this.nowIso() };
        }
        return res;
    }

    // ---------------------------------------------------------------- notes

    private async createNote(params: unknown): Promise<{ note: Note }> {
        const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
        const uploadIds: string[] = [];
        if (p.attachments !== undefined) {
            if (!Array.isArray(p.attachments)) throw invalidInput("attachments must be an array");
            if (p.attachments.length > MAX_ATTACHMENTS_PER_NOTE) {
                throw invalidInput(`Too many attachments (max ${MAX_ATTACHMENTS_PER_NOTE})`);
            }
            for (const raw of p.attachments) {
                const checkedId = checkUploadId(raw);
                if (!checkedId.ok || !checkedId.value) throw invalidInput(checkedId.error ?? "Invalid attachment upload id");
                if (!uploadIds.includes(checkedId.value)) uploadIds.push(checkedId.value);
            }
        }
        const checked = checkContent(p.content, { allowEmpty: uploadIds.length > 0 });
        if (!checked.ok || checked.value === undefined) throw invalidInput(checked.error ?? "Invalid note content");
        const content = checked.value;
        let id = isUid(p.clientId) ? p.clientId : randomUid();
        const existing = this.db.getNoteRow(id);
        if (existing && !existing.deleted) {
            return { note: rowToNote(existing) };
        }
        if (existing && existing.deleted) id = randomUid(); // never reuse a tombstoned id

        // Resolve staged uploads before touching the DB. An upload already
        // referenced by another note cannot be attached twice.
        const claimed = new Set<string>();
        for (const row of this.db.listNoteRows(true)) {
            if (row.deleted) continue;
            for (const a of row.attachments) {
                if (isLocalAttachmentName(a.name)) claimed.add(a.name.slice(LOCAL_ATTACHMENT_PREFIX.length));
            }
        }
        const attachments: NoteAttachment[] = [];
        for (const uploadId of uploadIds) {
            if (claimed.has(uploadId)) throw invalidInput("Attachment is already attached to another note");
            const stored = await this.uploads.read(uploadId);
            if (!stored) throw invalidInput("Attachment upload was not found (upload it first)");
            attachments.push(stored.attachment);
        }

        const now = this.nowIso();
        this.db.insertNote({
            id,
            content,
            tags: extractTags(content),
            pinned: false,
            created_at: now,
            updated_at: now,
            sync_state: "pending",
            attachments,
        });
        const row = this.db.getNoteRow(id);
        if (!row) throw new UserError("internal", "Failed to store note");
        this.sync.kick();
        return { note: rowToNote(row) };
    }

    // ---------------------------------------------------------------- attachments

    private async beginAttachment(params: unknown): Promise<BeginAttachmentResult> {
        const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
        const fn = checkAttachmentFilename(p.filename);
        if (!fn.ok || !fn.value) throw invalidInput(fn.error ?? "Invalid filename");
        const ty = checkAttachmentType(p.type);
        if (!ty.ok || ty.value === undefined) throw invalidInput(ty.error ?? "Invalid attachment type");
        let size = 0;
        if (p.size !== undefined) {
            if (typeof p.size !== "number" || !Number.isFinite(p.size) || p.size < 0) {
                throw invalidInput("size must be a non-negative number");
            }
            if (p.size > MAX_ATTACHMENT_BYTES) throw invalidInput("File is too large (max 10 MB)");
            size = Math.floor(p.size);
        }
        return this.uploads.begin({ filename: fn.value, type: ty.value, size });
    }

    private async appendAttachment(params: unknown): Promise<UploadProgress> {
        const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
        const checkedId = checkUploadId(p.uploadId);
        if (!checkedId.ok || !checkedId.value) throw invalidInput(checkedId.error ?? "Invalid upload id");
        const chunk = checkBase64(p.data, MAX_UPLOAD_CHUNK_BYTES);
        if (!chunk.ok) throw invalidInput(chunk.error ?? "Invalid attachment data");
        if (chunk.bytes === 0 && p.data !== "") throw invalidInput("Invalid attachment data");
        return this.uploads.append(checkedId.value, base64ToBytes(p.data as string));
    }

    private async finishAttachment(params: unknown): Promise<{ attachment: NoteAttachment }> {
        const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
        const checkedId = checkUploadId(p.uploadId);
        if (!checkedId.ok || !checkedId.value) throw invalidInput(checkedId.error ?? "Invalid upload id");
        return { attachment: await this.uploads.finish(checkedId.value) };
    }

    private async cancelAttachment(params: unknown): Promise<{ ok: true }> {
        const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
        const checkedId = checkUploadId(p.uploadId);
        if (!checkedId.ok || !checkedId.value) throw invalidInput(checkedId.error ?? "Invalid upload id");
        await this.uploads.cancel(checkedId.value);
        return { ok: true };
    }

    private async fetchRemoteImage(params: unknown): Promise<{ image: RemoteImageData }> {
        const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
        if (typeof p.url !== "string" || !p.url.trim()) throw invalidInput("Image URL is required");
        const rawUrl = p.url.trim();
        if (rawUrl.length > REMOTE_IMAGE_MAX_URL) throw invalidInput("Image URL is too long");
        let url: URL;
        try {
            url = new URL(rawUrl);
        } catch {
            throw invalidInput("That link isn't a valid URL");
        }
        if (url.protocol !== "http:" && url.protocol !== "https:") {
            throw invalidInput("Image URL must be http or https");
        }
        if (url.username || url.password) throw invalidInput("Image URL must not contain credentials");

        let rawFilename = "image";
        const segments = url.pathname.split("/").filter(Boolean);
        if (segments.length > 0) {
            const last = segments[segments.length - 1];
            try {
                rawFilename = decodeURIComponent(last) || "image";
            } catch {
                rawFilename = last || "image";
            }
        }
        let filename = sanitizeAttachmentFilename(rawFilename);

        const doFetch = this.opts.fetchImpl ?? fetch;
        let res: Response;
        try {
            res = await doFetch(url.href, {
                method: "GET",
                redirect: "follow",
                headers: { Accept: "image/*,*/*;q=0.5" },
                signal: AbortSignal.timeout(REMOTE_IMAGE_TIMEOUT_MS),
            });
        } catch (e) {
            const name = (e as { name?: string } | null)?.name;
            if (name === "TimeoutError" || name === "AbortError") {
                throw new UserError("internal", "That image link timed out");
            }
            throw new UserError("internal", "Couldn't load that image from the link");
        }
        if (!res.ok) {
            if (res.status === 404) throw notFound("Image not found at that link");
            throw new UserError("internal", `Couldn't load that image (HTTP ${res.status})`);
        }
        const headerRaw = String(res.headers?.get?.("content-type") ?? "").split(";")[0].trim().toLowerCase();
        const headerMime = /^image\/[a-z0-9][a-z0-9.+-]*$/.test(headerRaw) ? headerRaw : "";
        if (headerRaw && !headerMime && headerRaw !== "application/octet-stream" && headerRaw !== "binary/octet-stream") {
            throw invalidInput("That link isn't an image");
        }
        const declared = Number(res.headers?.get?.("content-length") ?? NaN);
        if (Number.isFinite(declared) && declared > MAX_ATTACHMENT_BYTES) {
            throw invalidInput("Image is too large (max 10 MB)");
        }
        const bytes = await readImageBody(res, MAX_ATTACHMENT_BYTES);
        if (bytes.length === 0) throw invalidInput("That link returned an empty file");
        const sniffed = sniffImageType(bytes);
        let type = headerMime || sniffed || guessMimeType(filename);
        if (!type) type = guessMimeType(filename, "");
        if (!type.toLowerCase().startsWith("image/")) throw invalidInput("That link isn't an image");
        type = type.toLowerCase();
        if (!/\.[a-z0-9]{2,5}$/i.test(filename)) {
            filename = `${filename}.${extensionForImageType(type)}`;
        }
        filename = sanitizeAttachmentFilename(filename);
        return {
            image: {
                filename,
                type,
                size: bytes.length,
                content: bytes.toString("base64"),
            },
        };
    }

    private async replaceAttachment(params: unknown): Promise<{ attachment: NoteAttachment; note: Note }> {
        const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
        if (typeof p.name !== "string" || !p.name) throw invalidInput("Invalid attachment name");
        const name = p.name;
        const checkedId = checkUploadId(p.uploadId);
        if (!checkedId.ok || !checkedId.value) throw invalidInput(checkedId.error ?? "Invalid upload id");
        const sourceUploadId = checkedId.value;
        // Never discard bytes that already back a note's local attachment,
        // even when the replacement attempt is rejected.
        const sourceClaimed = this.db.listNoteRows(false)
            .some(row => row.attachments.some(a => a.name === `${LOCAL_ATTACHMENT_PREFIX}${sourceUploadId}`));

        try {
            const stored = await this.uploads.read(sourceUploadId);
            if (!stored) throw notFound("Upload not found");
            if (stored.bytes.length === 0) throw invalidInput("Attachment is empty");
            const sourceFilename = stored.attachment.filename;
            const sourceType = (stored.attachment.type || guessMimeType(sourceFilename, "")).toLowerCase();
            if (!sourceType.startsWith("image/")) throw invalidInput("Only images can be replaced in place");

            let row: NoteRow | null = null;
            for (const candidate of this.db.listNoteRows(false)) {
                if (candidate.attachments.some(a => a.name === name)) {
                    row = candidate;
                    break;
                }
            }
            if (!row) throw notFound("Attachment not found");

            let updatedAtt: NoteAttachment;
            if (isLocalAttachmentName(name)) {
                const targetUploadId = name.slice(LOCAL_ATTACHMENT_PREFIX.length);
                if (!isUid(targetUploadId)) throw invalidInput("Invalid attachment name");
                if (targetUploadId === sourceUploadId) throw invalidInput("Replacement upload must be new");
                updatedAtt = await this.uploads.overwrite(targetUploadId, {
                    filename: sourceFilename,
                    type: sourceType,
                    bytes: stored.bytes,
                });
            } else if (name.startsWith(SERVER_ATTACHMENT_PREFIX)) {
                const uid = name.slice(SERVER_ATTACHMENT_PREFIX.length);
                if (!isUid(uid)) throw invalidInput("Invalid attachment name");
                try {
                    await this.ensureReady();
                } catch (e) {
                    throw new UserError("memos_unavailable", errorMessage(e));
                }
                const client = this.makeClient();
                let replaced: NoteAttachment;
                try {
                    replaced = await client.replaceAttachment(uid, {
                        filename: sourceFilename,
                        type: sourceType,
                        bytes: stored.bytes,
                    });
                } catch (e) {
                    if (MemosClient.isNotFound(e)) throw notFound("Attachment not found");
                    if (e instanceof MemosApiError || e instanceof MemosNetworkError) {
                        throw new UserError("memos_unavailable", errorMessage(e));
                    }
                    throw e;
                }
                updatedAtt = {
                    name,
                    filename: replaced.filename || sourceFilename,
                    type: replaced.type || sourceType,
                    size: replaced.size || stored.bytes.length,
                };
            } else {
                throw invalidInput("Invalid attachment name");
            }

            const nextRow: NoteRow = {
                ...row,
                attachments: row.attachments.map(a => (a.name === name ? { ...updatedAtt, name } : a)),
            };
            this.db.putNote(nextRow);
            return { attachment: { ...updatedAtt, name }, note: rowToNote(nextRow) };
        } finally {
            if (!sourceClaimed) await this.uploads.cancel(sourceUploadId).catch(() => {});
        }
    }

    private async getAttachment(params: unknown): Promise<{ attachment: AttachmentData }> {
        const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
        if (typeof p.name !== "string" || !p.name) throw invalidInput("Invalid attachment name");
        const name = p.name;
        if (isLocalAttachmentName(name)) {
            const uploadId = name.slice(LOCAL_ATTACHMENT_PREFIX.length);
            if (!isUid(uploadId)) throw invalidInput("Invalid attachment name");
            const stored = await this.uploads.read(uploadId);
            if (!stored) throw notFound("Attachment not found");
            const a = stored.attachment;
            return {
                attachment: {
                    name: a.name,
                    filename: a.filename,
                    type: a.type || guessMimeType(a.filename),
                    size: stored.bytes.length,
                    content: stored.bytes.toString("base64"),
                },
            };
        }
        if (name.startsWith(SERVER_ATTACHMENT_PREFIX)) {
            const uid = name.slice(SERVER_ATTACHMENT_PREFIX.length);
            if (!isUid(uid)) throw invalidInput("Invalid attachment name");
            let meta: NoteAttachment | undefined;
            for (const row of this.db.listNoteRows(true)) {
                const hit = row.attachments.find(a => a.name === name);
                if (hit) { meta = hit; break; }
            }
            try {
                await this.ensureReady();
            } catch (e) {
                throw new UserError("memos_unavailable", errorMessage(e));
            }
            const client = this.makeClient();
            try {
                const file = await client.getAttachmentFile(uid);
                const type = (meta?.type && meta.type !== "application/octet-stream" ? meta.type : file.contentType)
                    || guessMimeType(meta?.filename ?? "", "application/octet-stream");
                return {
                    attachment: {
                        name,
                        filename: meta?.filename ?? uid,
                        type,
                        size: file.bytes.length,
                        content: file.bytes.toString("base64"),
                    },
                };
            } catch (e) {
                if (MemosClient.isNotFound(e)) throw notFound("Attachment not found");
                if (e instanceof MemosApiError || e instanceof MemosNetworkError) {
                    throw new UserError("memos_unavailable", errorMessage(e));
                }
                throw e;
            }
        }
        throw invalidInput("Invalid attachment name");
    }

    private updateNote(params: unknown): { note: Note } {
        const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
        if (!isUid(p.id)) throw invalidInput("Invalid note id");
        const row = this.db.getNoteRow(p.id);
        if (!row || row.deleted) throw notFound("Note not found");
        const hasContent = p.content !== undefined;
        const hasPinned = p.pinned !== undefined;
        if (!hasContent && !hasPinned) throw invalidInput("Nothing to update");
        const next = { ...row };
        if (hasContent) {
            const checked = checkContent(p.content);
            if (!checked.ok || checked.value === undefined) throw invalidInput(checked.error ?? "Invalid note content");
            if (checked.value !== row.content) {
                next.content = checked.value;
                next.tags = extractTags(checked.value);
            }
        }
        if (hasPinned) {
            if (typeof p.pinned !== "boolean") throw invalidInput("pinned must be true or false");
            if (p.pinned !== row.pinned) next.pinned = p.pinned;
        }
        if (next.content === row.content && next.pinned === row.pinned) {
            return { note: rowToNote(row) };
        }
        next.updated_at = this.nowIso();
        next.sync_state = "pending";
        next.error = null;
        this.db.putNote(next);
        this.sync.kick();
        const fresh = this.db.getNoteRow(row.id);
        return { note: rowToNote(fresh ?? next) };
    }

    private deleteNote(params: unknown): { ok: true; id: string } {
        const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
        if (!isUid(p.id)) throw invalidInput("Invalid note id");
        const row = this.db.getNoteRow(p.id);
        if (!row || row.deleted) throw notFound("Note not found");
        this.db.putNote({
            ...row,
            deleted: true,
            deleted_at: this.nowIso(),
            sync_state: "pending",
            error: null,
        });
        this.sync.kick();
        return { ok: true, id: row.id };
    }

    private listNotes(params: unknown): { notes: Note[] } {
        const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
        let query = "";
        let tag = "";
        if (p.query !== undefined) {
            if (typeof p.query !== "string") throw invalidInput("query must be a string");
            if (p.query.length > LIMITS.maxQuery) throw invalidInput(`query is too long (max ${LIMITS.maxQuery})`);
            query = p.query;
        }
        if (p.tag !== undefined) {
            if (typeof p.tag !== "string") throw invalidInput("tag must be a string");
            if (p.tag.length > LIMITS.maxTag) throw invalidInput(`tag is too long (max ${LIMITS.maxTag})`);
            tag = p.tag;
        }
        const notes = sortConversation(
            filterNotes(
                this.db.listNoteRows(false).map(rowToNote),
                { query, tag },
            ),
        );
        const now = Date.now();
        if (this.opts.startTimers !== false && now - this.lastSyncKick > 30_000) {
            this.lastSyncKick = now;
            this.sync.kick();
        }
        return { notes };
    }

    // ---------------------------------------------------------------- settings

    private saveSettings(params: unknown): { settings: PublicSettings } {
        if (!params || typeof params !== "object" || Array.isArray(params)) {
            throw invalidInput("Settings must be an object");
        }
        const raw = params as Record<string, unknown>;
        const patch: Record<string, unknown> = {};
        const keys = [
            "memosUrl", "memosDataDir", "memosManage", "memosBinary", "username",
            "backupDir", "retention", "backupIntervalMinutes", "collapseAfterSeconds",
        ] as const;
        for (const key of keys) {
            if (raw[key] !== undefined) patch[key] = raw[key];
        }
        if (raw.pat !== undefined) {
            if (typeof raw.pat !== "string") throw invalidInput("pat must be a string");
            patch.pat = raw.pat.trim();
        }
        if (patch.username !== undefined && patch.username !== this.config.username && this.config.pat) {
            throw invalidInput("Username can only be changed before the Memos account is created");
        }
        const res = applyConfigPatch(this.config, patch, this.paths);
        if (!res.ok || !res.config) {
            const msg = (res.errors ?? [])
                .map(e => (e.field === "config" ? e.message : `${e.field}: ${e.message}`))
                .join("; ");
            throw invalidInput(msg || "Invalid settings");
        }
        const next = res.config;
        try {
            saveConfig(this.paths, next);
        } catch (e) {
            throw invalidInput(errorMessage(e));
        }
        const prev = this.config;
        this.config = next;
        this.configError = null;

        const prevMemUrl = prev.memosUrl;
        const memosChanged = ["memosUrl", "memosDataDir", "memosManage", "memosBinary", "username"].some(k => k in patch);
        if (memosChanged) {
            this.lastProbe = null;
            this.supervisor.reconfigure();
        }
        if (prevMemUrl !== next.memosUrl) this.probeInflight = null;
        this.scheduler.reschedule();
        if (next.backupDir && next.backupDir !== prev.backupDir) {
            this.initialBackupKicked = true;
            void this.scheduler.runNow(this.currentVersion() ?? undefined);
        }
        this.sync.kick();
        return { settings: this.publicSettings() };
    }

    // ---------------------------------------------------------------- RPC dispatch

    async rpc(method: string, params: unknown): Promise<unknown> {
        if (!(CORE_METHODS as readonly string[]).includes(method)) {
            throw invalidInput(`Unknown method: ${String(method).slice(0, 50)}`);
        }
        const m = method as CoreMethod;
        switch (m) {
            case "health":
                return { ok: true, app: APP_NAME, coreVersion: CORE_VERSION };
            case "status":
                return this.status();
            case "listNotes":
                return this.listNotes(params);
            case "createNote":
                return this.createNote(params);
            case "updateNote":
                return this.updateNote(params);
            case "deleteNote":
                return this.deleteNote(params);
            case "backupNow":
                return this.backupNow();
            case "getSettings":
                return { settings: this.publicSettings() };
            case "saveSettings":
                return this.saveSettings(params);
            case "tailLogs": {
                const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
                let lines = 100;
                if (p.lines !== undefined) {
                    if (typeof p.lines !== "number" || !Number.isFinite(p.lines)) throw invalidInput("lines must be a number");
                    lines = Math.floor(p.lines);
                    if (lines < 1 || lines > LIMITS.maxLogLines) {
                        throw invalidInput(`lines must be between 1 and ${LIMITS.maxLogLines}`);
                    }
                }
                return { lines: readLogTail(lines) };
            }
            case "retrySync":
                this.sync.kick();
                return { ok: true };
            case "getNotePositions": {
                const raw = this.db.getJsonKv<Record<string, unknown>>(NOTE_POSITIONS_KV_KEY, {});
                const checked = checkNotePositions(raw);
                return { positions: checked.ok && checked.value ? checked.value : {} };
            }
            case "saveNotePositions": {
                const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
                const checked = checkNotePositions(p.positions);
                if (!checked.ok || !checked.value) throw invalidInput(checked.error ?? "Invalid positions");
                this.db.setJsonKv(NOTE_POSITIONS_KV_KEY, checked.value);
                return { ok: true, positions: checked.value };
            }
            case "beginAttachment":
                return this.beginAttachment(params);
            case "appendAttachment":
                return this.appendAttachment(params);
            case "finishAttachment":
                return this.finishAttachment(params);
            case "cancelAttachment":
                return this.cancelAttachment(params);
            case "getAttachment":
                return this.getAttachment(params);
            case "fetchRemoteImage":
                return this.fetchRemoteImage(params);
            case "replaceAttachment":
                return this.replaceAttachment(params);
        }
    }

    /** Test helper: run a sync cycle immediately. */
    syncNow(): Promise<SyncReport> {
        return this.sync.syncNow();
    }

    /** Test helper: read the state DB directly. */
    get state(): StateDb {
        return this.db;
    }
}
