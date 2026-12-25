/**
 * Notes sync engine: local state.db outbox <-> Memos REST API.
 *
 * - Writes are local-first: every mutation lands in state.db as pending and
 *   is pushed by a single-flight background cycle.
 * - Create uses the note id as the Memos memoId, so a create whose response
 *   was lost is safely retried (409 already-exists -> seed + patch).
 * - Deletes are tombstones pushed until Memos confirms (or 404s).
 * - Pull reconciles external Memos edits: one-sided changes are adopted,
 *   two-sided conflicts keep the local text (and push it).
 */
import { randomUid, type Note } from "../shared/protocol.ts";
import { MemosApiError, MemosClient, MemosNetworkError, type MemosMemo } from "./memos-client.ts";
import { log } from "./logger.ts";
import type { NoteRow, StateDb } from "./state-db.ts";

export interface SyncReport {
    ok: boolean;
    pushed: number;
    pulled: number;
    error?: string;
    pending: number;
    errorCount: number;
}

export interface NotesSyncDeps {
    db: StateDb;
    getClient: () => MemosClient;
    getUsername: () => string;
    /** Ensures the managed Memos is running and an access token is configured. */
    ensureReady: () => Promise<void>;
    onReport?: (report: SyncReport) => void;
    timers?: { enabled: boolean; retryBaseMs?: number; retryMaxMs?: number; periodicMs?: number };
    now?: () => Date;
}

class AbortSync extends Error {}

function clip(s: string, max = 300): string {
    const one = s.replace(/\s+/g, " ").trim();
    return one.length > max ? one.slice(0, max - 1) + "…" : one;
}

function isAuthMessage(e: unknown): boolean {
    return MemosClient.isAuthError(e);
}

const AUTH_HINT =
    "Memos rejected the access token. Open Memos Notes settings and paste a fresh Personal Access Token.";

export class NotesSync {
    private readonly deps: NotesSyncDeps;
    private inflight: Promise<SyncReport> | null = null;
    private retryTimer: ReturnType<typeof setTimeout> | null = null;
    private periodicTimer: ReturnType<typeof setTimeout> | null = null;
    private retryAttempt = 0;
    private stopped = false;
    private readonly now: () => Date;

    constructor(deps: NotesSyncDeps) {
        this.deps = deps;
        this.now = deps.now ?? (() => new Date());
    }

    private nowIso(): string {
        return this.now().toISOString();
    }

    private counts(): { pending: number; errorCount: number } {
        const c = this.deps.db.counts();
        return { pending: c.pending, errorCount: c.error };
    }

    /** Fire-and-forget sync trigger used by mutations. */
    kick(): void {
        if (this.stopped) return;
        void this.syncNow();
    }

    startPeriodic(): void {
        const t = this.deps.timers;
        if (!t?.enabled) return;
        this.stopped = false;
        const period = t.periodicMs ?? 120_000;
        if (period <= 0) return;
        const arm = () => {
            if (this.stopped) return;
            this.periodicTimer = setTimeout(() => {
                this.periodicTimer = null;
                if (!this.stopped) {
                    this.kick();
                    arm();
                }
            }, period);
            if (typeof this.periodicTimer === "object" && this.periodicTimer && "unref" in this.periodicTimer) {
                (this.periodicTimer as unknown as { unref: () => void }).unref();
            }
        };
        arm();
    }

    stop(): void {
        this.stopped = true;
        if (this.retryTimer) clearTimeout(this.retryTimer);
        if (this.periodicTimer) clearTimeout(this.periodicTimer);
        this.retryTimer = null;
        this.periodicTimer = null;
    }

    /**
     * Run a full sync cycle (follow-up cycles while progress is being made).
     * Never rejects; failures are reported in the SyncReport.
     */
    async syncNow(): Promise<SyncReport> {
        while (this.inflight) {
            try { await this.inflight; } catch { /* never rejects */ }
        }
        let report: SyncReport = { ok: false, pushed: 0, pulled: 0, pending: 0, errorCount: 0 };
        const run = (async () => {
            try {
                for (let i = 0; i < 4; i++) {
                    report = await this.runCycle();
                    if (!report.ok) break;
                    if (report.pending === 0) break;
                    if (report.pushed + report.pulled === 0) break;
                }
                return report;
            } catch (e) {
                const { pending, errorCount } = this.counts();
                return { ok: false, pushed: 0, pulled: 0, error: e instanceof Error ? e.message : String(e), pending, errorCount };
            } finally {
                this.inflight = null;
            }
        })();
        this.inflight = run;
        const final = await run;
        this.afterCycle(final);
        return final;
    }

    private afterCycle(report: SyncReport): void {
        try {
            this.deps.onReport?.(report);
        } catch (e) {
            log("warn", `sync report listener failed: ${e instanceof Error ? e.message : String(e)}`);
        }
        const t = this.deps.timers;
        if (!t?.enabled || this.stopped) return;
        if (report.pending > 0 || !report.ok) {
            this.scheduleRetry();
        } else {
            this.retryAttempt = 0;
            if (this.retryTimer) clearTimeout(this.retryTimer);
            this.retryTimer = null;
        }
    }

    private scheduleRetry(): void {
        const t = this.deps.timers;
        if (!t?.enabled || this.stopped) return;
        if (this.retryTimer) clearTimeout(this.retryTimer);
        const base = t.retryBaseMs ?? 1500;
        const max = t.retryMaxMs ?? 15_000;
        const delay = Math.min(max, base * Math.pow(2, Math.min(this.retryAttempt, 6)));
        this.retryAttempt++;
        this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            this.kick();
        }, delay);
        if (typeof this.retryTimer === "object" && this.retryTimer && "unref" in this.retryTimer) {
            (this.retryTimer as unknown as { unref: () => void }).unref();
        }
    }

    private isOutboxRow(r: NoteRow): boolean {
        return (
            r.deleted ||
            r.synced_at === null ||
            r.server_content === null ||
            r.sync_state !== "synced" ||
            r.server_content !== r.content ||
            (r.server_pinned ?? false) !== r.pinned
        );
    }

    private markOutboxError(message: string): void {
        const msg = clip(message);
        const rows = this.deps.db.listNoteRows(true);
        for (const r of rows) {
            if (!this.isOutboxRow(r)) continue;
            this.deps.db.putNote({ ...r, sync_state: "error", error: msg });
        }
    }

    private isOwned(m: MemosMemo, username: string): boolean {
        if (m.parent) return false;
        if (m.state && m.state !== "NORMAL") return false;
        return m.creator === `users/${username}`;
    }

    private rowFromRemote(m: MemosMemo, nowIso: string): NoteRow {
        return {
            id: m.uid,
            content: m.content,
            tags: m.tags,
            pinned: m.pinned,
            created_at: m.createTime || nowIso,
            updated_at: m.updateTime || nowIso,
            sync_state: "synced",
            error: null,
            attachments: m.attachments,
            server_content: m.content,
            server_pinned: m.pinned,
            server_tags: m.tags,
            synced_at: nowIso,
            deleted: false,
            deleted_at: null,
        };
    }

    /**
     * Record what Memos now stores for a note id without clobbering local
     * edits made while the request was in flight.
     */
    private seedServerSnapshot(id: string, memo: MemosMemo): void {
        const db = this.deps.db;
        const cur = db.getNoteRow(id);
        if (!cur) return;
        const now = this.nowIso();
        const dirty = cur.content !== memo.content || cur.pinned !== memo.pinned;
        const next: NoteRow = {
            ...cur,
            server_content: memo.content,
            server_pinned: memo.pinned,
            server_tags: memo.tags,
            synced_at: now,
            attachments: memo.attachments.length > 0 ? memo.attachments : cur.attachments,
            error: null,
        };
        // A note created locally and never edited has identical created/updated
        // timestamps. When Memos adopts it, normalise both to the server's clock
        // so clock skew can't make a brand-new note look edited.
        const untouchedLocally = cur.updated_at === cur.created_at;
        if (memo.createTime) next.created_at = memo.createTime;
        if (!dirty) {
            next.content = memo.content;
            next.pinned = memo.pinned;
            next.tags = memo.tags;
            // Memos does not always advance updateTime on PATCH; never move our
            // local "last edited" timestamp backwards when it lags behind.
            const memoUpdated = memo.updateTime ? Date.parse(memo.updateTime) : NaN;
            const curUpdated = Date.parse(cur.updated_at);
            if (untouchedLocally) {
                next.updated_at = memo.updateTime || memo.createTime || cur.updated_at;
            } else if (Number.isFinite(memoUpdated) && (!Number.isFinite(curUpdated) || memoUpdated >= curUpdated)) {
                next.updated_at = memo.updateTime || cur.updated_at;
            }
            next.sync_state = "synced";
        } else {
            next.sync_state = "pending";
        }
        db.putNote(next);
    }

    private resetServerSnapshot(id: string): void {
        const db = this.deps.db;
        const cur = db.getNoteRow(id);
        if (!cur) return;
        db.putNote({
            ...cur,
            server_content: null,
            server_pinned: null,
            server_tags: null,
            synced_at: null,
            sync_state: "pending",
            error: null,
        });
    }

    private async runCycle(): Promise<SyncReport> {
        const db = this.deps.db;
        const report: SyncReport = { ok: false, pushed: 0, pulled: 0, pending: 0, errorCount: 0 };
        try {
            await this.deps.ensureReady();
        } catch (e) {
            const msg = clip(e instanceof Error ? e.message : String(e));
            this.markOutboxError(msg);
            report.error = msg;
            const c = this.counts();
            report.pending = c.pending;
            report.errorCount = c.errorCount;
            return report;
        }

        const client = this.deps.getClient();
        try {
            // --- Push tombstones ---
            const initial = db.listNoteRows(true);
            for (const snap of initial) {
                if (!snap.deleted) continue;
                const row = db.getNoteRow(snap.id);
                if (!row || !row.deleted) continue;
                try {
                    await client.deleteMemo(row.id);
                    db.hardDelete(row.id);
                    report.pushed++;
                } catch (e) {
                    if (e instanceof MemosApiError && MemosClient.isAuthError(e)) throw new AbortSync(AUTH_HINT);
                    if (e instanceof MemosNetworkError) throw new AbortSync(e.message);
                    if (e instanceof MemosApiError) {
                        db.putNote({ ...row, sync_state: "error", error: clip(e.message) });
                        continue;
                    }
                    throw e;
                }
            }

            // --- Push upserts ---
            for (const snap of initial) {
                if (snap.deleted) continue;
                let row = db.getNoteRow(snap.id);
                if (!row || row.deleted) continue;
                if (!this.isOutboxRow(row)) continue;
                let did = false;
                try {
                    if (row.synced_at === null || row.server_content === null) {
                        const content = row.content;
                        try {
                            const memo = await client.createMemo({ uid: row.id, content });
                            this.seedServerSnapshot(row.id, memo);
                            did = true;
                        } catch (e) {
                            if (MemosClient.isDuplicate(e)) {
                                // A previous create landed but its response was lost.
                                try {
                                    const remote = await client.getMemo(row.id);
                                    this.seedServerSnapshot(row.id, remote);
                                    did = true;
                                } catch (e2) {
                                    if (MemosClient.isNotFound(e2)) {
                                        this.resetServerSnapshot(row.id);
                                        continue;
                                    }
                                    throw e2;
                                }
                            } else {
                                throw e;
                            }
                        }
                    }
                    row = db.getNoteRow(row.id);
                    if (!row || row.deleted) continue;
                    if (row.server_content !== row.content) {
                        const content = row.content;
                        try {
                            const memo = await client.updateMemo(row.id, { content });
                            this.seedServerSnapshot(row.id, memo);
                            did = true;
                        } catch (e) {
                            if (MemosClient.isNotFound(e)) {
                                this.resetServerSnapshot(row.id);
                                continue;
                            }
                            throw e;
                        }
                    }
                    row = db.getNoteRow(row.id);
                    if (!row || row.deleted) continue;
                    if ((row.server_pinned ?? false) !== row.pinned) {
                        const pinned = row.pinned;
                        try {
                            const memo = await client.updateMemo(row.id, { pinned });
                            this.seedServerSnapshot(row.id, memo);
                            did = true;
                        } catch (e) {
                            if (MemosClient.isNotFound(e)) {
                                this.resetServerSnapshot(row.id);
                                continue;
                            }
                            throw e;
                        }
                    }
                    if (did) report.pushed++;
                } catch (e) {
                    if (e instanceof MemosApiError && isAuthMessage(e)) throw new AbortSync(AUTH_HINT);
                    if (e instanceof MemosNetworkError) throw new AbortSync(e.message);
                    if (e instanceof AbortSync) throw e;
                    if (e instanceof MemosApiError) {
                        const fresh = db.getNoteRow(snap.id);
                        if (fresh) db.putNote({ ...fresh, sync_state: "error", error: clip(e.message) });
                        continue;
                    }
                    throw e;
                }
            }

            // --- Pull / reconcile ---
            const username = this.deps.getUsername();
            let remoteList: MemosMemo[];
            try {
                remoteList = await client.listMemos();
            } catch (e) {
                if (e instanceof MemosApiError && isAuthMessage(e)) throw new AbortSync(AUTH_HINT);
                if (e instanceof MemosNetworkError) throw new AbortSync(e.message);
                throw e;
            }
            const remote = new Map<string, MemosMemo>();
            for (const m of remoteList) {
                if (m.uid && this.isOwned(m, username)) remote.set(m.uid, m);
            }
            const nowIso = this.nowIso();

            for (const [uid, memo] of remote) {
                const row = db.getNoteRow(uid);
                if (!row) {
                    const fresh = this.rowFromRemote(memo, nowIso);
                    db.upsertRow(fresh);
                    report.pulled++;
                    continue;
                }
                if (row.deleted) continue;
                if (row.server_content === null || row.synced_at === null) continue; // still pending push
                const serverPinned = row.server_pinned ?? false;
                const localDirty = row.content !== row.server_content || row.pinned !== serverPinned;
                const remoteChanged = memo.content !== row.server_content || memo.pinned !== serverPinned;
                if (!remoteChanged) {
                    // Same note content; refresh authoritative tags/attachments/timestamps if anything moved.
                    const tagsChanged = JSON.stringify(memo.tags) !== JSON.stringify(row.server_tags ?? []);
                    const attChanged = JSON.stringify(memo.attachments) !== JSON.stringify(row.attachments);
                    if (tagsChanged || attChanged) {
                        const next: NoteRow = {
                            ...row,
                            server_tags: memo.tags,
                            attachments: memo.attachments,
                        };
                        if (!localDirty) {
                            next.tags = memo.tags;
                        }
                        db.putNote(next);
                    }
                } else if (!localDirty) {
                    const next: NoteRow = {
                        ...row,
                        content: memo.content,
                        pinned: memo.pinned,
                        tags: memo.tags,
                        attachments: memo.attachments,
                        created_at: memo.createTime || row.created_at,
                        updated_at: memo.updateTime || nowIso,
                        server_content: memo.content,
                        server_pinned: memo.pinned,
                        server_tags: memo.tags,
                        synced_at: nowIso,
                        sync_state: "synced",
                        error: null,
                    };
                    db.putNote(next);
                    report.pulled++;
                } else {
                    // Conflict: local edits win. Keep it queued for the next push.
                    if (row.sync_state === "synced") {
                        db.putNote({ ...row, sync_state: "pending" });
                    }
                }
            }

            // Local rows missing from Memos.
            const localRows = db.listNoteRows(false);
            for (const row of localRows) {
                if (remote.has(row.id)) continue;
                if (row.server_content === null || row.synced_at === null) continue; // never pushed; outbox handles it
                const serverPinned = row.server_pinned ?? false;
                const localDirty = row.content !== row.server_content || row.pinned !== serverPinned;
                if (localDirty) {
                    // Deleted remotely but edited locally -> recreate with the same id.
                    this.resetServerSnapshot(row.id);
                } else {
                    db.hardDelete(row.id);
                    report.pulled++;
                }
            }

            report.ok = true;
        } catch (e) {
            const msg = e instanceof AbortSync ? e.message : e instanceof Error ? e.message : String(e);
            if (e instanceof AbortSync || e instanceof MemosNetworkError || (e instanceof MemosApiError && isAuthMessage(e))) {
                this.markOutboxError(msg);
            } else {
                log("error", `Sync failed: ${msg}`);
            }
            report.error = clip(msg);
        }
        const c = this.counts();
        report.pending = c.pending;
        report.errorCount = c.errorCount;
        return report;
    }
}

export type { Note };
