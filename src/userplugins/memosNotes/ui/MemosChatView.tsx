import { Avatar, showToast, Tooltip, useCallback, useEffect, useMemo, useRef, useState } from "@webpack/common";
import type {
    ClipboardEvent as ReactClipboardEvent,
    DragEvent as ReactDragEvent,
    KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { CoreClient } from "../client";
import { getDiscordIdentity } from "../discordUser";
import { syncNotesActivity } from "../dmOrder";
import {
    AlertIcon,
    ArrowUpIcon,
    AttachIcon,
    BrushIcon,
    FileIcon,
    GiftIcon,
    GifIcon,
    InviteIcon,
    MicIcon,
    NotesIcon,
    PhoneIcon,
    PinIcon,
    SearchIcon,
    SmileIcon,
    StickerIcon,
    UsersIcon,
    VideoIcon,
    XIcon,
} from "../icons";
import type { CoreStatus, Note, NoteAttachment, NotePosition, NotePositions, PublicSettings } from "../types";
import { nextSpawnPosition, resolveOverlaps, type LayoutRect } from "../layout";
import {
    applyLocalEdit,
    collectTags,
    extractTags,
    filterNotes,
    formatDateDivider,
    formatTime,
    parseTagsInput,
    randomNoteId,
    rewriteTags,
    sortNotes,
    toggleTagInput,
    validateNoteText,
} from "../util";
import { invalidateAttachmentMedia, MediaLightbox, type LightboxImage } from "./AttachmentView";
import {
    MAX_ATTACHMENTS_PER_NOTE,
    MAX_ATTACHMENT_BYTES,
    base64ToBytes,
    formatBytes,
    guessMimeFromName,
    sanitizeUploadFilename,
    startUpload,
    validateUploadFile,
    type UploadHandle,
} from "./attachmentUtils";
import EmojiPicker from "./EmojiPicker";
import GifPicker, { type GifItem } from "./GifPicker";
import MarkupModal from "./MarkupModal";
import NoteBubble from "./NoteBubble";
import SettingsPanel from "./SettingsPanel";
import StickerPicker, { stickerFile, type StickerDef } from "./StickerPicker";
import { startVoiceRecording, type ActiveRecording } from "./voiceRecorder";

export interface MemosChatViewProps {
    client: CoreClient;
    onClose: () => void;
    /** Status/notes polling interval; 0 disables polling. */
    pollMs?: number;
}

type Conn = "connecting" | "online" | "offline";

interface Banner {
    kind: "error" | "info";
    text: string;
}

export interface PositionBounds {
    rowW: number;
    rowH: number;
    contentW: number;
    contentH: number;
    /** Top of the visible viewport in content coordinates; defaults to 0. */
    visibleTop?: number;
    /** Bottom of the visible viewport in content coordinates; defaults to contentH. */
    visibleBottom?: number;
}

const POSITION_PAD = 8;
/** Movement below this many pixels is a click, not a drag-off. */
export const DRAG_DETACH_THRESHOLD = 6;
/**
 * A dragged note's push zone is its whole rect plus this much padding: any
 * note within the padded zone is displaced, and two notes never sit closer
 * than this gap after a drop.
 */
export const DRAG_PUSH_PAD = 20;

/** Visual-only displacement of floating neighbours while a drag is in progress. */
interface DragPreview {
    id: string;
    deltas: Record<string, { dx: number; dy: number }>;
}

/** Layout measurements captured once when a drag starts (no per-move DOM reads). */
interface DragGeometry {
    id: string;
    base: NotePosition;
    rowW: number;
    rowH: number;
    clampBounds: PositionBounds;
    layoutBounds: { w: number; h: number; top: number };
    others: Array<{ id: string; rect: LayoutRect }>;
}

/**
 * Keep a detached note inside the visible conversation area. Zero sizes
 * (e.g. jsdom tests that never lay out elements) disable the matching axis.
 */
export function clampNotePosition(pos: { x: number; y: number }, b: PositionBounds): NotePosition {
    let x = Math.round(pos.x);
    let y = Math.round(pos.y);
    if (b.contentW > 0) {
        const maxX = Math.max(POSITION_PAD, b.contentW - Math.max(0, b.rowW) - POSITION_PAD);
        x = Math.max(POSITION_PAD, Math.min(maxX, x));
    }
    if (b.contentH > 0) {
        const top = Math.max(0, b.visibleTop ?? 0);
        const bottom = Math.max(top, b.visibleBottom ?? b.contentH);
        const minY = top + POSITION_PAD;
        const maxY = Math.max(minY, bottom - Math.max(0, b.rowH) - POSITION_PAD);
        y = Math.max(minY, Math.min(maxY, y));
    }
    return { x, y };
}

/**
 * Width a note row will occupy once detached. A row still in the timeline
 * spans the full conversation width, so it is sized from its bubble and
 * header content instead; a floating row already shrinks to fit.
 */
function measureRowWidth(rowEl: HTMLElement): number {
    if (rowEl.classList.contains("mn-bubble-row-floating")) return rowEl.offsetWidth;
    const bubbleW = rowEl.querySelector<HTMLElement>(".mn-bubble")?.offsetWidth ?? 0;
    const head = rowEl.querySelector<HTMLElement>(".mn-msg-head");
    let headW = 0;
    if (head) {
        const kids = [...head.children] as HTMLElement[];
        let widths = 0;
        for (const kid of kids) widths += kid.offsetWidth;
        if (widths > 0) headW = widths + 8 * Math.max(0, kids.length - 1);
    }
    const bodyW = Math.max(bubbleW, headW);
    if (bodyW <= 0) return rowEl.offsetWidth;
    const cs = typeof getComputedStyle === "function" ? getComputedStyle(rowEl) : null;
    const padL = cs ? parseFloat(cs.paddingLeft) || 0 : 16;
    const padR = cs ? parseFloat(cs.paddingRight) || 0 : 24;
    const gap = cs ? parseFloat(cs.columnGap) || 0 : 16;
    const avatarW = rowEl.querySelector<HTMLElement>(".mn-msg-avatar")?.offsetWidth || 40;
    return padL + padR + avatarW + gap + bodyW;
}

function dayKey(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "invalid";
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** Discord's 7-minute author grouping: a gap starts a new message group. */
export const MESSAGE_GROUP_GAP_MS = 7 * 60 * 1000;

/** True when `note` starts a new Discord message group after `prev`. */
export function isGroupStart(prev: Note | undefined, note: Note): boolean {
    if (!prev) return true;
    if (dayKey(prev.createdAt) !== dayKey(note.createdAt)) return true;
    const a = Date.parse(prev.createdAt);
    const b = Date.parse(note.createdAt);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return true;
    return b - a > MESSAGE_GROUP_GAP_MS;
}

// The composer draft survives closing/reopening the view in the same session.
let savedDraft = "";
export function resetViewDraftForTests(): void {
    savedDraft = "";
}

interface PendingUpload {
    key: string;
    filename: string;
    type: string;
    size: number;
    status: "uploading" | "done" | "error";
    uploadId?: string;
    attachment?: NoteAttachment;
    progress: number;
    error?: string;
    file?: File;
}

interface MediaSending {
    label: string;
    progress: number;
}

interface SendUpload {
    uploadId: string;
    attachment: NoteAttachment;
}

type PickerKind = "gif" | "emoji" | "sticker" | null;

function filesFromTransfer(dt: DataTransfer | null): File[] {
    if (!dt) return [];
    const files = dt.files ? Array.from(dt.files) : [];
    if (files.length > 0) return files;
    return [];
}

function hasFileTransfer(dt: DataTransfer | null): boolean {
    if (!dt) return false;
    if (dt.files && dt.files.length > 0) return true;
    try {
        return Array.from(dt.types || []).includes("Files");
    } catch {
        return false;
    }
}

function formatRecordingTime(seconds: number): string {
    const s = Math.max(0, Math.floor(seconds));
    return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export default function MemosChatView({ client, onClose, pollMs = 4000 }: MemosChatViewProps) {
    const [status, setStatus] = useState<CoreStatus | null>(null);
    const [notes, setNotes] = useState<Note[]>([]);
    const [settings, setSettings] = useState<PublicSettings | null>(null);
    const [conn, setConn] = useState<Conn>("connecting");
    const [coreError, setCoreError] = useState("");
    const [loaded, setLoaded] = useState(false);
    const [now, setNow] = useState(() => new Date());
    const [query, setQuery] = useState("");
    const [tagFilter, setTagFilter] = useState<string | null>(null);
    const [showPinned, setShowPinned] = useState(false);
    const [showMembers, setShowMembers] = useState(true);
    const [positions, setPositions] = useState<NotePositions>({});
    const [draft, setDraftState] = useState(savedDraft);
    const [composerError, setComposerError] = useState("");
    const [sending, setSending] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [editText, setEditText] = useState("");
    const [editError, setEditError] = useState("");
    const [taggingId, setTaggingId] = useState<string | null>(null);
    const [tagText, setTagText] = useState("");
    const [tagError, setTagError] = useState("");
    const [confirmId, setConfirmId] = useState<string | null>(null);
    const [banner, setBanner] = useState<Banner | null>(null);
    const [showSettings, setShowSettings] = useState(false);
    const [retrying, setRetrying] = useState(false);
    const [highlightedId, setHighlightedId] = useState<string | null>(null);
    const [pendingUploads, setPendingUploads] = useState<PendingUpload[]>([]);
    const [picker, setPicker] = useState<PickerKind>(null);
    const [showMarkup, setShowMarkup] = useState(false);
    const [markupImage, setMarkupImage] = useState<{ blob: Blob; filename: string; attachmentName?: string } | null>(null);
    const [lightbox, setLightbox] = useState<LightboxImage | null>(null);
    const [mediaSending, setMediaSending] = useState<MediaSending | null>(null);
    const [recordingSeconds, setRecordingSeconds] = useState<number | null>(null);
    const [dragOver, setDragOver] = useState(false);

    const disposedRef = useRef(false);
    const seqRef = useRef(0);
    const settingsRef = useRef<PublicSettings | null>(null);
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const nearBottomRef = useRef(true);
    const composerRef = useRef<HTMLTextAreaElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const pickerWrapRef = useRef<HTMLDivElement | null>(null);
    const pinnedRef = useRef<HTMLDivElement | null>(null);
    const pinnedBtnRef = useRef<HTMLButtonElement | null>(null);
    const innerRef = useRef<HTMLDivElement | null>(null);
    const panelRef = useRef<HTMLDivElement | null>(null);
    const lastVisibleCountRef = useRef(0);
    const positionsRef = useRef<NotePositions>({});
    const positionsLoadedRef = useRef(false);
    const dragGeomRef = useRef<DragGeometry | null>(null);
    const previewRef = useRef<DragPreview | null>(null);
    const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pendingJumpRef = useRef<string | null>(null);
    const pendingRef = useRef<PendingUpload[]>([]);
    const pendingSeqRef = useRef(0);
    const uploadHandlesRef = useRef<Map<string, UploadHandle>>(new Map());
    const mediaBusyRef = useRef(false);
    const mediaUploadRef = useRef<UploadHandle | null>(null);
    const recordingRef = useRef<ActiveRecording | null>(null);
    const draftRef = useRef(draft);
    draftRef.current = draft;
    const me = getDiscordIdentity();

    const setDraft = useCallback((value: string) => {
        savedDraft = value;
        setDraftState(value);
    }, []);

    const setPending = useCallback((updater: PendingUpload[] | ((prev: PendingUpload[]) => PendingUpload[])) => {
        const next = typeof updater === "function"
            ? (updater as (prev: PendingUpload[]) => PendingUpload[])(pendingRef.current)
            : updater;
        pendingRef.current = next;
        setPendingUploads(next);
    }, []);

    const refresh = useCallback(async () => {
        const seq = ++seqRef.current;
        const stale = () => disposedRef.current || seq !== seqRef.current;
        const st = await client.status();
        if (stale()) return;
        if (!st.ok) {
            setConn("offline");
            setCoreError(st.error.message);
            return;
        }
        setStatus(st.value);
        setConn("online");
        setCoreError("");
        setNow(new Date());
        const list = await client.listNotes({});
        if (stale()) return;
        if (list.ok) {
            setNotes(list.value.notes);
        } else {
            setBanner({ kind: "error", text: list.error.message });
        }
        if (!settingsRef.current) {
            const s = await client.getSettings();
            if (stale()) return;
            if (s.ok) {
                settingsRef.current = s.value.settings;
                setSettings(s.value.settings);
            }
        }
        if (!positionsLoadedRef.current) {
            const p = await client.getNotePositions();
            if (stale()) return;
            if (p.ok) {
                positionsLoadedRef.current = true;
                positionsRef.current = p.value.positions;
                setPositions(p.value.positions);
            }
        }
        setLoaded(true);
    }, [client]);

    useEffect(() => {
        disposedRef.current = false;
        void refresh();
        if (pollMs > 0) {
            const timer = setInterval(() => {
                if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
                void refresh();
            }, pollMs);
            return () => {
                disposedRef.current = true;
                clearInterval(timer);
            };
        }
        return () => {
            disposedRef.current = true;
        };
    }, [refresh, pollMs]);

    // Keep the DM-list row sorted by the newest note, like a normal conversation.
    useEffect(() => {
        if (loaded) syncNotesActivity(notes);
    }, [notes, loaded]);

    const sorted = useMemo(() => sortNotes(notes), [notes]);
    const tags = useMemo(() => collectTags(notes), [notes]);
    const visible = useMemo(() => filterNotes(sorted, { query, tag: tagFilter ?? "" }), [sorted, query, tagFilter]);
    const filtering = query.trim().length > 0 || tagFilter !== null;
    // While filtering, matching notes are shown as a plain chronological list:
    // no Pinned section split and no detached/floating arrangement.
    const floatingNotes = useMemo(() => (filtering ? [] : visible.filter(n => positions[n.id])), [filtering, visible, positions]);
    const pinnedNotes = useMemo(() => sorted.filter(n => n.pinned), [sorted]);
    const pinnedFlowNotes = useMemo(() => pinnedNotes.filter(n => !positions[n.id]), [pinnedNotes, positions]);
    const timelineNotes = useMemo(() => visible.filter(n => !n.pinned && !positions[n.id]), [visible, positions]);

    useEffect(() => () => {
        if (highlightTimerRef.current) {
            clearTimeout(highlightTimerRef.current);
            highlightTimerRef.current = null;
        }
    }, []);

    // Scroll a jumped-to pinned note into view once its row is on screen
    // (clearing an active filter may need one more render first).
    useEffect(() => {
        const id = pendingJumpRef.current;
        if (!id || highlightedId !== id) return;
        const scroller = scrollRef.current;
        const row = scroller?.querySelector<HTMLElement>(`.mn-bubble-row[data-note-id="${id}"]`);
        if (!scroller || !row) return;
        pendingJumpRef.current = null;
        const sRect = scroller.getBoundingClientRect();
        const rRect = row.getBoundingClientRect();
        const target = scroller.scrollTop + (rRect.top - sRect.top) - Math.max(0, (scroller.clientHeight - rRect.height) / 2);
        const top = Math.max(0, Math.round(target));
        if (typeof scroller.scrollTo === "function") {
            try {
                scroller.scrollTo({ top, behavior: "smooth" });
            } catch {
                scroller.scrollTop = top;
            }
        } else {
            scroller.scrollTop = top;
        }
    }, [highlightedId, query, tagFilter, visible]);

    // Drop a tag filter whose tag no longer exists.
    useEffect(() => {
        if (!loaded || !tagFilter) return;
        if (!tags.some(t => t.toLowerCase() === tagFilter.toLowerCase())) setTagFilter(null);
    }, [loaded, tagFilter, tags]);

    // Clicking outside the composer/picker area closes any open picker.
    useEffect(() => {
        if (!picker || typeof document === "undefined") return;
        const onDown = (e: MouseEvent) => {
            if (pickerWrapRef.current && !pickerWrapRef.current.contains(e.target as Node)) setPicker(null);
        };
        document.addEventListener("mousedown", onDown);
        return () => document.removeEventListener("mousedown", onDown);
    }, [picker]);

    // Cancel in-flight uploads and recordings when the view unmounts.
    useEffect(() => {
        return () => {
            for (const handle of uploadHandlesRef.current.values()) handle.cancel();
            uploadHandlesRef.current.clear();
            mediaUploadRef.current?.cancel();
            mediaUploadRef.current = null;
            recordingRef.current?.cancel();
            recordingRef.current = null;
        };
    }, []);

    // Clicking outside the Pinned Messages popover (including its header button) closes it.
    useEffect(() => {
        if (!showPinned || typeof document === "undefined") return;
        const onDown = (e: MouseEvent) => {
            const target = e.target as Node;
            if (pinnedRef.current?.contains(target)) return;
            if (pinnedBtnRef.current?.contains(target)) return;
            setShowPinned(false);
        };
        document.addEventListener("mousedown", onDown);
        return () => document.removeEventListener("mousedown", onDown);
    }, [showPinned]);


    // Keep the conversation pinned to the newest note when new notes arrive at the bottom.
    useEffect(() => {
        if (!loaded) return;
        const grew = visible.length > lastVisibleCountRef.current;
        lastVisibleCountRef.current = visible.length;
        if (!grew) return;
        if (!nearBottomRef.current) return;
        const el = scrollRef.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [visible.length, loaded]);

    const replaceNote = useCallback((note: Note) => {
        setNotes(prev => {
            const idx = prev.findIndex(n => n.id === note.id);
            if (idx === -1) return [...prev, note];
            const copy = [...prev];
            copy[idx] = note;
            return copy;
        });
    }, []);

    const removeNote = useCallback((id: string) => {
        setNotes(prev => prev.filter(n => n.id !== id));
    }, []);

    const markOfflineIfTransport = useCallback((code: string, message: string) => {
        if (client.isOfflineError(code)) {
            setConn("offline");
            setCoreError(message);
        }
    }, [client]);

    function startEntryUpload(key: string, file: File) {
        const handle = startUpload(client, file, {
            onUploadId: uploadId => {
                if (disposedRef.current) return;
                setPending(prev => prev.map(p => (p.key === key ? { ...p, uploadId } : p)));
            },
            onProgress: (received, total) => {
                if (disposedRef.current) return;
                const progress = total > 0 ? Math.min(1, received / total) : 1;
                setPending(prev => prev.map(p => (p.key === key ? { ...p, progress } : p)));
            },
        });
        uploadHandlesRef.current.set(key, handle);
        void handle.promise.then(res => {
            if (uploadHandlesRef.current.get(key) === handle) uploadHandlesRef.current.delete(key);
            if (disposedRef.current) return;
            if (res.ok) {
                setPending(prev => prev.map(p => (p.key === key ? {
                    ...p,
                    status: "done",
                    uploadId: res.uploadId,
                    attachment: res.attachment,
                    progress: 1,
                    error: undefined,
                } : p)));
            } else if (!res.cancelled) {
                setPending(prev => prev.map(p => (p.key === key ? { ...p, status: "error", error: res.error } : p)));
                if (res.code && client.isOfflineError(res.code)) {
                    setConn("offline");
                    setCoreError(res.error);
                }
            }
        });
    }

    function addFiles(files: File[]) {
        for (const file of Array.from(files)) {
            if (pendingRef.current.length >= MAX_ATTACHMENTS_PER_NOTE) {
                const msg = `You can attach up to ${MAX_ATTACHMENTS_PER_NOTE} files to a note`;
                notify(msg, "error");
                setComposerError(msg);
                break;
            }
            const bad = validateUploadFile(file);
            if (bad) {
                notify(bad, "error");
                setComposerError(bad);
                continue;
            }
            const filename = sanitizeUploadFilename(file.name || "file");
            const type = file.type || guessMimeFromName(filename);
            const key = `up-${++pendingSeqRef.current}`;
            const entry: PendingUpload = {
                key,
                filename,
                type,
                size: file.size,
                status: "uploading",
                progress: 0,
                file,
            };
            setPending(prev => [...prev, entry]);
            startEntryUpload(key, file);
        }
    }

    function removePending(key: string) {
        const entry = pendingRef.current.find(p => p.key === key);
        const handle = uploadHandlesRef.current.get(key);
        if (handle) {
            handle.cancel();
            uploadHandlesRef.current.delete(key);
        }
        if (entry?.uploadId) void client.cancelAttachment(entry.uploadId);
        setPending(prev => prev.filter(p => p.key !== key));
    }

    function retryPending(key: string) {
        const entry = pendingRef.current.find(p => p.key === key);
        if (!entry?.file || entry.status === "uploading") return;
        setPending(prev => prev.map(p => (p.key === key ? {
            ...p,
            status: "uploading",
            progress: 0,
            uploadId: undefined,
            attachment: undefined,
            error: undefined,
        } : p)));
        startEntryUpload(key, entry.file);
    }

    function handleFilesPicked(files: FileList | File[]) {
        const list = Array.from(files);
        if (list.length === 0) return;
        setComposerError("");
        setPicker(null);
        addFiles(list);
    }

    async function sendNoteNow(
        content: string,
        uploads: SendUpload[],
        restore: { draft: string; pending: PendingUpload[] },
    ): Promise<boolean> {
        const clientId = randomNoteId();
        const nowIso = new Date().toISOString();
        const optimistic: Note = {
            id: clientId,
            content,
            tags: extractTags(content),
            pinned: false,
            createdAt: nowIso,
            updatedAt: nowIso,
            syncState: "pending",
            attachments: uploads.map(u => u.attachment),
        };
        // With detached/floating notes on screen, a newly typed note must not
        // land in the timeline under one of them or far below the screen: give
        // it the lowest free point directly below every rendered note.
        const filteringNow = query.trim().length > 0 || tagFilter !== null;
        const spawn = !filteringNow && floatingNotes.length > 0
            ? nextSpawnPosition(measureRenderedNotes())
            : null;
        setSending(true);
        setDraft("");
        if (spawn) {
            const next = { ...positionsRef.current, [clientId]: spawn };
            positionsRef.current = next;
            setPositions(next);
        }
        replaceNote(optimistic);
        const res = await client.createNote({
            content,
            clientId,
            attachments: uploads.map(u => u.uploadId),
        });
        if (disposedRef.current) return false;
        setSending(false);
        if (res.ok) {
            const savedNote = res.value.note;
            if (spawn) {
                if (savedNote.id !== clientId) {
                    const next = { ...positionsRef.current };
                    delete next[clientId];
                    next[savedNote.id] = spawn;
                    positionsRef.current = next;
                    setPositions(next);
                    void persistPositions(next);
                } else {
                    void persistPositions({ ...positionsRef.current });
                }
            }
            replaceNote(savedNote);
            void refresh();
            return true;
        }
        // Not persisted: drop the optimistic bubble and give the text and
        // attachments back so the user can retry.
        if (spawn) {
            const next = { ...positionsRef.current };
            delete next[clientId];
            positionsRef.current = next;
            setPositions(next);
        }
        removeNote(clientId);
        setDraft(restore.draft);
        if (restore.pending.length > 0) setPending(prev => [...restore.pending, ...prev]);
        markOfflineIfTransport(res.error.code, res.error.message);
        setComposerError(res.error.message);
        return false;
    }

    async function handleSend() {
        if (sending || mediaBusyRef.current) return;
        setPicker(null);
        setComposerError("");
        if (recordingRef.current) {
            setComposerError("Stop recording first, or cancel it.");
            return;
        }
        const uploads = pendingRef.current;
        if (uploads.some(p => p.status === "uploading")) {
            setComposerError("Wait for attachments to finish uploading.");
            return;
        }
        if (uploads.some(p => p.status === "error")) {
            setComposerError("Retry or remove the failed attachment first.");
            return;
        }
        const done = uploads.filter((p): p is PendingUpload & { uploadId: string; attachment: NoteAttachment } =>
            p.status === "done" && !!p.uploadId && !!p.attachment);
        const contentRaw = draft;
        let content = "";
        if (contentRaw.trim().length > 0) {
            const checked = validateNoteText(contentRaw);
            if (!checked.ok) {
                setComposerError(checked.error);
                return;
            }
            content = checked.value;
        } else if (done.length === 0) {
            const checked = validateNoteText(contentRaw);
            setComposerError(checked.ok ? "Write something or attach a file first." : checked.error);
            return;
        }
        if (conn === "offline") {
            setComposerError("The Memos Notes core isn't reachable right now. Your draft is kept.");
            return;
        }
        setPending([]);
        await sendNoteNow(
            content,
            done.map(p => ({ uploadId: p.uploadId, attachment: p.attachment })),
            { draft: contentRaw, pending: uploads },
        );
    }

    async function sendUploadedMedia(file: File, label: string) {
        const handle = startUpload(client, file, {
            onProgress: (received, total) => {
                if (disposedRef.current) return;
                const progress = total > 0 ? Math.min(1, received / total) : 1;
                setMediaSending(prev => (prev ? { ...prev, progress } : prev));
            },
        });
        mediaUploadRef.current = handle;
        const res = await handle.promise;
        if (mediaUploadRef.current === handle) mediaUploadRef.current = null;
        if (disposedRef.current) return;
        setMediaSending(null);
        mediaBusyRef.current = false;
        if (!res.ok) {
            if (res.cancelled) return;
            if (res.code && client.isOfflineError(res.code)) {
                setConn("offline");
                setCoreError(res.error);
            }
            setComposerError(res.error);
            return;
        }
        const contentRaw = draftRef.current;
        let content = "";
        if (contentRaw.trim().length > 0) {
            const checked = validateNoteText(contentRaw);
            if (!checked.ok) {
                const pendingEntry: PendingUpload = {
                    key: `up-${++pendingSeqRef.current}`,
                    filename: res.attachment.filename,
                    type: res.attachment.type,
                    size: res.attachment.size,
                    status: "done",
                    uploadId: res.uploadId,
                    attachment: res.attachment,
                    progress: 1,
                };
                setPending(prev => [...prev, pendingEntry]);
                setComposerError(checked.error);
                return;
            }
            content = checked.value;
        }
        const pendingEntry: PendingUpload = {
            key: `up-${++pendingSeqRef.current}`,
            filename: res.attachment.filename,
            type: res.attachment.type,
            size: res.attachment.size,
            status: "done",
            uploadId: res.uploadId,
            attachment: res.attachment,
            progress: 1,
        };
        await sendNoteNow(content, [{ uploadId: res.uploadId, attachment: res.attachment }], {
            draft: contentRaw,
            pending: [pendingEntry],
        });
    }

    async function sendFetchedMedia(url: string, filename: string, type: string, label: string) {
        if (mediaBusyRef.current || sending) return;
        setPicker(null);
        setComposerError("");
        if (conn === "offline") {
            setComposerError("The Memos Notes core isn't reachable right now. Your draft is kept.");
            return;
        }
        mediaBusyRef.current = true;
        setMediaSending({ label, progress: 0 });
        let file: File;
        try {
            // Download through the local core: Discord's page CSP blocks
            // renderer fetches to GIF CDNs (e.g. static.klipy.com).
            const res = await client.fetchRemoteImage(url);
            if (!res.ok) {
                if (client.isOfflineError(res.error.code)) {
                    setConn("offline");
                    setCoreError(res.error.message);
                }
                throw new Error(`Couldn't load that ${label}`);
            }
            const data = res.value.image;
            const bytes = base64ToBytes(data.content || "");
            if (bytes.length === 0) throw new Error(`That ${label} was empty`);
            if (bytes.length > MAX_ATTACHMENT_BYTES) throw new Error(`${label} is too large (max 10 MB)`);
            file = new File([bytes as unknown as BlobPart], sanitizeUploadFilename(filename), {
                type: data.type || type || "application/octet-stream",
            });
        } catch (e) {
            if (disposedRef.current) return;
            setMediaSending(null);
            mediaBusyRef.current = false;
            setComposerError(e instanceof Error && e.message ? e.message : `Couldn't load that ${label}`);
            return;
        }
        if (disposedRef.current) return;
        await sendUploadedMedia(file, label);
    }

    function handlePickGif(gif: GifItem) {
        if (mediaBusyRef.current || sending) return;
        void sendFetchedMedia(gif.src, `gif-${gif.id}.gif`, "image/gif", "GIF");
    }

    function handlePickSticker(sticker: StickerDef) {
        if (mediaBusyRef.current || sending) return;
        setPicker(null);
        setComposerError("");
        if (conn === "offline") {
            setComposerError("The Memos Notes core isn't reachable right now. Your draft is kept.");
            return;
        }
        mediaBusyRef.current = true;
        setMediaSending({ label: "Sticker", progress: 0 });
        let file: File;
        try {
            file = stickerFile(sticker);
        } catch {
            mediaBusyRef.current = false;
            setMediaSending(null);
            setComposerError("Couldn't load that sticker");
            return;
        }
        void sendUploadedMedia(file, "Sticker");
    }

    function handlePickEmoji(emoji: string) {
        setPicker(null);
        insertDraftText(emoji);
    }

    function togglePicker(kind: Exclude<PickerKind, null>) {
        setPicker(prev => (prev === kind ? null : kind));
    }

    async function handleRecordAudio() {
        if (recordingRef.current) return;
        setPicker(null);
        setComposerError("");
        if (conn === "offline") {
            setComposerError("The Memos Notes core isn't reachable right now. Your draft is kept.");
            return;
        }
        const res = await startVoiceRecording(seconds => {
            if (!disposedRef.current) setRecordingSeconds(seconds);
        });
        if (disposedRef.current) {
            if (res.ok) res.recording.cancel();
            return;
        }
        if (!res.ok) {
            notify(res.error.message, "error");
            setComposerError(res.error.message);
            return;
        }
        recordingRef.current = res.recording;
        setRecordingSeconds(0);
    }

    async function handleStopRecording() {
        const rec = recordingRef.current;
        if (!rec) return;
        recordingRef.current = null;
        const res = await rec.stop();
        setRecordingSeconds(null);
        if (disposedRef.current) return;
        if (!res.ok) {
            notify(res.error, "error");
            setComposerError(res.error);
            return;
        }
        addFiles([res.file]);
    }

    function handleCancelRecording() {
        const rec = recordingRef.current;
        recordingRef.current = null;
        rec?.cancel();
        setRecordingSeconds(null);
    }

    async function handleMarkupAttach(file: File) {
        setComposerError("");
        const targetName = markupImage?.attachmentName;
        if (!targetName) {
            // New drawing or edited linked image: attach the PNG normally.
            addFiles([file]);
            return;
        }
        // Editing an existing note attachment saves the edited PNG back into
        // the same attachment slot (same name/UID) instead of adding a chip.
        const staged = await startUpload(client, file).promise;
        if (disposedRef.current) {
            if (staged.ok) void client.cancelAttachment(staged.uploadId);
            return;
        }
        if (!staged.ok) {
            throw new Error(staged.error || "Couldn't upload the edited image");
        }
        const res = await client.replaceAttachment(targetName, staged.uploadId);
        if (disposedRef.current) return;
        if (!res.ok) {
            void client.cancelAttachment(staged.uploadId);
            markOfflineIfTransport(res.error.code, res.error.message);
            throw new Error(res.error.message || "Couldn't save the edited image in place");
        }
        const updated = res.value.note;
        invalidateAttachmentMedia(targetName);
        setNotes(prev => (
            prev.some(n => n.id === updated.id)
                ? prev.map(n => (n.id === updated.id ? updated : n))
                : [...prev, updated]
        ));
        notify("Image saved in place", "success");
    }

    function closeMarkup() {
        setShowMarkup(false);
        setMarkupImage(null);
    }

    async function loadImageForMarkup(media: LightboxImage): Promise<Blob> {
        if (media.attachmentName) {
            const res = await client.getAttachment(media.attachmentName);
            if (!res.ok) throw new Error(res.error.message || "Couldn't load that image for markup");
            const data = res.value.attachment;
            const mime = data.type || guessMimeFromName(data.filename || media.filename) || "image/png";
            const bytes = base64ToBytes(data.content || "");
            return new Blob([bytes as unknown as BlobPart], { type: mime });
        }
        // Linked images are downloaded by the local core: the Discord renderer
        // cannot fetch arbitrary remote hosts because of CORS.
        const res = await client.fetchRemoteImage(media.url);
        if (!res.ok) throw new Error(res.error.message || "Couldn't load that image for markup");
        const data = res.value.image;
        const mime = data.type || guessMimeFromName(data.filename || media.filename) || "image/png";
        const bytes = base64ToBytes(data.content || "");
        return new Blob([bytes as unknown as BlobPart], { type: mime });
    }

    async function handleEditLightboxImage() {
        const media = lightbox;
        if (!media) return;
        try {
            const blob = await loadImageForMarkup(media);
            if (disposedRef.current) return;
            setLightbox(null);
            setPicker(null);
            setMarkupImage({ blob, filename: media.filename, attachmentName: media.attachmentName });
            setShowMarkup(true);
        } catch (err) {
            if (disposedRef.current) return;
            notify(err instanceof Error && err.message ? err.message : "Couldn't load that image for markup", "error");
        }
    }

    function handleRootDragOver(e: ReactDragEvent<HTMLDivElement>) {
        if (!hasFileTransfer(e.dataTransfer)) return;
        e.preventDefault();
        if (!dragOver) setDragOver(true);
    }

    function handleRootDragLeave(e: ReactDragEvent<HTMLDivElement>) {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setDragOver(false);
    }

    function handleRootDrop(e: ReactDragEvent<HTMLDivElement>) {
        if (!hasFileTransfer(e.dataTransfer)) {
            setDragOver(false);
            return;
        }
        e.preventDefault();
        setDragOver(false);
        const files = filesFromTransfer(e.dataTransfer);
        if (files.length === 0) return;
        setComposerError("");
        setPicker(null);
        addFiles(files);
    }

    function handleComposerPaste(e: ReactClipboardEvent<HTMLTextAreaElement>) {
        const files = filesFromTransfer(e.clipboardData);
        if (files.length === 0) return;
        e.preventDefault();
        setComposerError("");
        setPicker(null);
        addFiles(files);
    }

    function handleEditStart(note: Note) {
        setEditingId(note.id);
        setEditText(note.content);
        setEditError("");
        setTaggingId(null);
        setTagText("");
        setTagError("");
        setConfirmId(null);
    }

    function handleEditCancel() {
        setEditingId(null);
        setEditText("");
        setEditError("");
    }

    async function handleEditSave() {
        if (!editingId) return;
        const note = notes.find(n => n.id === editingId);
        if (!note) {
            handleEditCancel();
            return;
        }
        const checked = validateNoteText(editText);
        if (!checked.ok) {
            setEditError(checked.error);
            return;
        }
        if (checked.value === note.content) {
            handleEditCancel();
            return;
        }
        const previous = note;
        const nowIso = new Date().toISOString();
        setEditError("");
        replaceNote(applyLocalEdit(note, { content: checked.value }, nowIso));
        setEditingId(null);
        setEditText("");
        const res = await client.updateNote({ id: note.id, content: checked.value });
        if (disposedRef.current) return;
        if (res.ok) {
            replaceNote(res.value.note);
            void refresh();
            return;
        }
        replaceNote(previous);
        markOfflineIfTransport(res.error.code, res.error.message);
        setBanner({ kind: "error", text: res.error.message });
    }

    function handleTagStart(note: Note) {
        setTaggingId(note.id);
        setTagText(note.tags.map(tag => `#${tag}`).join(" "));
        setTagError("");
        setEditingId(null);
        setEditText("");
        setEditError("");
        setConfirmId(null);
    }

    function handleTagToggle(tag: string) {
        setTagText(prev => toggleTagInput(prev, tag));
        setTagError("");
    }

    function handleTagCancel() {
        setTaggingId(null);
        setTagText("");
        setTagError("");
    }

    async function handleTagSave() {
        if (!taggingId) return;
        const note = notes.find(n => n.id === taggingId);
        if (!note) {
            handleTagCancel();
            return;
        }
        const parsed = parseTagsInput(tagText);
        if (!parsed.ok) {
            setTagError(parsed.error);
            return;
        }
        const sameTags = parsed.tags.length === note.tags.length &&
            parsed.tags.every(tag => note.tags.includes(tag));
        const nextContent = rewriteTags(note.content, parsed.tags);
        if (nextContent === note.content) {
            if (sameTags) {
                handleTagCancel();
            } else {
                setTagError("These tags can't be changed from the note text.");
            }
            return;
        }
        const checked = validateNoteText(nextContent);
        if (!checked.ok) {
            setTagError(checked.error === "Note cannot be empty" ? "A note needs some text besides its tags." : checked.error);
            return;
        }
        const previous = note;
        const nowIso = new Date().toISOString();
        setTagError("");
        replaceNote(applyLocalEdit(note, { content: checked.value }, nowIso));
        setTaggingId(null);
        setTagText("");
        const res = await client.updateNote({ id: note.id, content: checked.value });
        if (disposedRef.current) return;
        if (res.ok) {
            replaceNote(res.value.note);
            void refresh();
            return;
        }
        replaceNote(previous);
        markOfflineIfTransport(res.error.code, res.error.message);
        setBanner({ kind: "error", text: res.error.message });
    }

    async function handleTogglePin(note: Note) {
        const previous = note;
        replaceNote(applyLocalEdit(note, { pinned: !note.pinned }, new Date().toISOString()));
        const res = await client.updateNote({ id: note.id, pinned: !note.pinned });
        if (disposedRef.current) return;
        if (res.ok) {
            replaceNote(res.value.note);
            void refresh();
            return;
        }
        replaceNote(previous);
        markOfflineIfTransport(res.error.code, res.error.message);
        if (res.error.code === "not_found") removeNote(note.id);
        setBanner({ kind: "error", text: res.error.message });
    }

    function handleDeleteAsk(note: Note) {
        setConfirmId(note.id);
        if (editingId === note.id) handleEditCancel();
        if (taggingId === note.id) handleTagCancel();
    }

    async function handleDeleteConfirm(note: Note) {
        setConfirmId(null);
        const previous = note;
        removeNote(note.id);
        const res = await client.deleteNote(note.id);
        if (disposedRef.current) return;
        if (res.ok || res.error.code === "not_found") {
            void refresh();
            return;
        }
        replaceNote(previous);
        markOfflineIfTransport(res.error.code, res.error.message);
        setBanner({ kind: "error", text: res.error.message });
    }

    async function handleCopy(note: Note) {
        try {
            if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(note.content);
                notify("Copied note text", "success");
            } else {
                notify("Clipboard is not available here");
            }
        } catch {
            notify("Could not copy to clipboard");
        }
    }

    async function handleRetry() {
        if (retrying) return;
        setRetrying(true);
        const res = await client.retrySync();
        if (disposedRef.current) return;
        setRetrying(false);
        if (!res.ok) {
            markOfflineIfTransport(res.error.code, res.error.message);
            setBanner({ kind: "error", text: res.error.message });
            return;
        }
        notify("Retrying sync…");
        void refresh();
        if (pollMs > 0) {
            setTimeout(() => {
                if (!disposedRef.current) void refresh();
            }, 600);
        }
    }

    function handleSettingsSaved(next: PublicSettings) {
        settingsRef.current = next;
        setSettings(next);
        setShowSettings(false);
        notify("Settings saved", "success");
        void refresh();
    }

    // ---------- Free positioning: drag any note anywhere in the conversation ----------

    function findRowEl(noteId: string): HTMLElement | null {
        const inner = innerRef.current;
        if (!inner) return null;
        const rows = inner.querySelectorAll<HTMLElement>(".mn-bubble-row");
        for (const row of rows) {
            if (row.getAttribute("data-note-id") === noteId) return row;
        }
        return null;
    }

    /** Content-space rects of every rendered note (timeline flow + floating). */
    function measureRenderedNotes(): LayoutRect[] {
        const inner = innerRef.current;
        if (!inner) return [];
        const innerRect = inner.getBoundingClientRect();
        const rects: LayoutRect[] = [];
        for (const el of Array.from(inner.querySelectorAll<HTMLElement>(".mn-bubble-row"))) {
            const id = el.getAttribute("data-note-id");
            const saved = id ? positionsRef.current[id] : undefined;
            if (el.classList.contains("mn-bubble-row-floating") && saved) {
                rects.push({ x: saved.x, y: saved.y, w: el.offsetWidth, h: el.offsetHeight });
                continue;
            }
            const box = el.getBoundingClientRect();
            if (box.width > 0 || box.height > 0) {
                rects.push({ x: box.left - innerRect.left, y: box.top - innerRect.top, w: box.width, h: box.height });
            } else {
                rects.push({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
            }
        }
        return rects;
    }

    async function persistPositions(next: NotePositions) {
        const res = await client.saveNotePositions(next);
        if (disposedRef.current) return;
        if (!res.ok) {
            markOfflineIfTransport(res.error.code, res.error.message);
            setBanner({ kind: "error", text: `Couldn't save note layout: ${res.error.message}` });
        }
    }

    function layoutBounds(): { w: number; h: number; top: number } {
        const inner = innerRef.current;
        if (!inner) return { w: 0, h: 0, top: 0 };
        const viewportH = scrollRef.current?.clientHeight ?? 0;
        if (viewportH > 0) {
            const top = Math.max(0, scrollRef.current?.scrollTop ?? 0);
            return {
                w: inner.clientWidth,
                h: Math.max(inner.scrollHeight, top + viewportH),
                top,
            };
        }
        return { w: inner.clientWidth, h: Math.max(inner.scrollHeight, 0), top: 0 };
    }

    /** Visible-viewport-aware bounds for clamping a row of the given size. */
    function positionBounds(rowW: number, rowH: number): PositionBounds {
        const inner = innerRef.current;
        const viewportH = scrollRef.current?.clientHeight ?? 0;
        const contentW = inner?.clientWidth ?? 0;
        const scrollH = inner?.scrollHeight ?? 0;
        if (viewportH > 0) {
            const top = Math.max(0, scrollRef.current?.scrollTop ?? 0);
            return {
                rowW,
                rowH,
                contentW,
                contentH: Math.max(scrollH, top + viewportH),
                visibleTop: top,
                visibleBottom: top + viewportH,
            };
        }
        return { rowW, rowH, contentW, contentH: Math.max(scrollH, 0) };
    }

    /**
     * Capture the dragged note's geometry and every floating neighbour once
     * at drag start, so pointer moves never re-read the DOM.
     */
    function buildDragGeometry(note: Note): DragGeometry | null {
        const rowEl = findRowEl(note.id);
        const inner = innerRef.current;
        if (!rowEl || !inner) return null;
        const existing = positionsRef.current[note.id];
        const base = existing ? { x: existing.x, y: existing.y } : { x: rowEl.offsetLeft, y: rowEl.offsetTop };
        const rowW = existing ? rowEl.offsetWidth : measureRowWidth(rowEl);
        const rowH = rowEl.offsetHeight;
        const others: Array<{ id: string; rect: LayoutRect }> = [];
        for (const el of inner.querySelectorAll<HTMLElement>(".mn-bubble-row-floating")) {
            const id = el.getAttribute("data-note-id");
            if (!id || id === note.id) continue;
            const pos = positionsRef.current[id];
            const w = el.offsetWidth;
            const h = el.offsetHeight;
            if (!pos || w <= 0 || h <= 0) continue;
            others.push({ id, rect: { x: pos.x, y: pos.y, w, h } });
        }
        return {
            id: note.id,
            base,
            rowW,
            rowH,
            clampBounds: positionBounds(rowW, rowH),
            layoutBounds: layoutBounds(),
            others,
        };
    }

    function getDragGeometry(note: Note): DragGeometry | null {
        if (dragGeomRef.current && dragGeomRef.current.id === note.id) return dragGeomRef.current;
        const geom = buildDragGeometry(note);
        dragGeomRef.current = geom;
        return geom;
    }

    /**
     * Clamp a live drag offset so the visual bubble stays inside the visible
     * conversation area with padding while the pointer keeps moving.
     */
    function constrainDragOffset(note: Note, offset: { x: number; y: number }): { x: number; y: number } {
        const geom = getDragGeometry(note);
        if (!geom) return offset;
        if (geom.rowW <= 0 || geom.rowH <= 0) return offset;
        const clamped = clampNotePosition({ x: geom.base.x + offset.x, y: geom.base.y + offset.y }, geom.clampBounds);
        return { x: clamped.x - geom.base.x, y: clamped.y - geom.base.y };
    }

    /**
     * Visual-only displacement of floating neighbours: written straight to
     * the DOM (no React render per pointer move) and never persisted.
     */
    function setDragPreview(noteId: string, deltas: Record<string, { dx: number; dy: number }>) {
        const prev = previewRef.current;
        if (prev) {
            for (const id of Object.keys(prev.deltas)) {
                if (id in deltas) continue;
                const el = findRowEl(id);
                if (!el) continue;
                el.style.transform = "";
                el.setAttribute("data-preview-pushed", "false");
            }
        }
        for (const [id, d] of Object.entries(deltas)) {
            if (d.dx === 0 && d.dy === 0) continue;
            const el = findRowEl(id);
            if (!el) continue;
            el.style.transform = `translate3d(${d.dx}px, ${d.dy}px, 0)`;
            el.setAttribute("data-preview-pushed", "true");
        }
        previewRef.current = Object.keys(deltas).length > 0 ? { id: noteId, deltas } : null;
    }

    function clearDragPreview(_noteId: string) {
        const prev = previewRef.current;
        if (!prev) return;
        for (const id of Object.keys(prev.deltas)) {
            const el = findRowEl(id);
            if (!el) continue;
            el.style.transform = "";
            el.setAttribute("data-preview-pushed", "false");
        }
        previewRef.current = null;
    }

    // While a note is dragged, floating neighbours only preview the push:
    // their saved positions stay untouched until the note is actually dropped.
    // Timeline notes are never moved or detached by someone else's drag.
    function handleBubbleDragMove(note: Note, offset: { x: number; y: number }) {
        if (Math.hypot(offset.x, offset.y) < DRAG_DETACH_THRESHOLD) {
            clearDragPreview(note.id);
            return;
        }
        const geom = getDragGeometry(note);
        if (!geom) return;
        if (geom.rowW <= 0 || geom.rowH <= 0) return;
        if (geom.others.length === 0) {
            clearDragPreview(note.id);
            return;
        }
        const moving: LayoutRect = { x: geom.base.x + offset.x, y: geom.base.y + offset.y, w: geom.rowW, h: geom.rowH };
        // Fast greedy preview only; no global repack while the pointer moves,
        // and only notes touching the dragged bubble preview a push.
        const { moved } = resolveOverlaps(moving, geom.others, geom.layoutBounds, DRAG_PUSH_PAD, 4, { repack: false, local: true });
        const deltas: Record<string, { dx: number; dy: number }> = {};
        for (const [id, pos] of Object.entries(moved)) {
            const origin = geom.others.find(o => o.id === id)?.rect;
            if (origin) deltas[id] = { dx: pos.x - origin.x, dy: pos.y - origin.y };
        }
        setDragPreview(note.id, deltas);
    }

    function handleBubbleDrop(note: Note, _clientX: number, _clientY: number, offset?: { x: number; y: number }): boolean {
        const dx = offset?.x ?? 0;
        const dy = offset?.y ?? 0;
        // Tiny pointer jitter is a click, not a drag: spring back to the same spot.
        if (Math.hypot(dx, dy) < DRAG_DETACH_THRESHOLD) {
            dragGeomRef.current = null;
            clearDragPreview(note.id);
            return false;
        }
        const geom = getDragGeometry(note);
        if (!geom) return false;
        const clamped = clampNotePosition({ x: geom.base.x + dx, y: geom.base.y + dy }, geom.clampBounds);
        const { moved, unresolved } = geom.others.length > 0 && geom.rowW > 0 && geom.rowH > 0
            ? resolveOverlaps(
                { x: clamped.x, y: clamped.y, w: geom.rowW, h: geom.rowH },
                geom.others,
                geom.layoutBounds,
                DRAG_PUSH_PAD,
                4,
                { repack: false, local: true },
            )
            : { moved: {}, unresolved: [] };
        dragGeomRef.current = null;
        clearDragPreview(note.id);
        const next = { ...positionsRef.current, ...moved, [note.id]: clamped };
        positionsRef.current = next;
        setPositions(next);
        void persistPositions(next);
        if (unresolved.length > 0) {
            notify("Not enough room to move every note out of the way. Some notes may overlap.", "error");
        }
        return true;
    }

    function handleReleasePosition(note: Note) {
        if (!positionsRef.current[note.id]) return;
        const next = { ...positionsRef.current };
        delete next[note.id];
        positionsRef.current = next;
        setPositions(next);
        void persistPositions(next);
    }

    function handleRootKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
        if (e.key !== "Escape") return;
        if (lightbox) {
            e.stopPropagation();
            setLightbox(null);
            return;
        }
        if (showSettings) {
            e.stopPropagation();
            setShowSettings(false);
            return;
        }
        if (picker) {
            e.stopPropagation();
            setPicker(null);
            return;
        }
        if (showMarkup) {
            e.stopPropagation();
            closeMarkup();
            return;
        }
        if (editingId) {
            e.stopPropagation();
            handleEditCancel();
            return;
        }
        if (taggingId) {
            e.stopPropagation();
            handleTagCancel();
            return;
        }
        if (confirmId) {
            e.stopPropagation();
            setConfirmId(null);
            return;
        }
        if (showPinned) {
            e.stopPropagation();
            setShowPinned(false);
            return;
        }
        if (query || tagFilter) {
            e.stopPropagation();
            setQuery("");
            setTagFilter(null);
            return;
        }
        if (draft.length > 0) return; // never discard typed text on Escape
        e.stopPropagation();
        onClose();
    }

    function handleBackdropClick() {
        if (showSettings) {
            setShowSettings(false);
            return;
        }
        if (editingId) {
            handleEditCancel();
            return;
        }
        if (taggingId) {
            handleTagCancel();
            return;
        }
        onClose();
    }

    function handleComposerKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
        if (e.key === "Enter" && !e.shiftKey && !(e.nativeEvent as unknown as { isComposing?: boolean }).isComposing) {
            e.preventDefault();
            void handleSend();
        }
    }

    function handleDraftChange(value: string, el: HTMLTextAreaElement | null) {
        setDraft(value);
        setComposerError("");
        if (el) {
            el.style.height = "auto";
            // Discord's composer input is one 56px row and grows up to 180px.
            const next = Math.min(180, Math.max(56, el.scrollHeight || 56));
            el.style.height = `${next}px`;
        }
    }

    /** Insert text into the draft at the composer caret and focus the composer. */
    function insertDraftText(text: string) {
        const el = composerRef.current;
        const active = typeof document !== "undefined" && !!el && document.activeElement === el;
        const start = active && typeof el.selectionStart === "number" ? el.selectionStart : draft.length;
        const end = active && typeof el.selectionEnd === "number" ? el.selectionEnd : draft.length;
        const before = draft.slice(0, start);
        const pad = before.length > 0 && !/\s$/.test(before) ? " " : "";
        const insert = `${pad}${text}`;
        const next = before + insert + draft.slice(end);
        const caret = start + insert.length;
        setDraft(next);
        setComposerError("");
        if (el) {
            el.focus();
            const placeCaret = () => {
                try { el.setSelectionRange(caret, caret); } catch { /* ignore */ }
                el.style.height = "auto";
                el.style.height = `${Math.min(180, Math.max(56, el.scrollHeight || 56))}px`;
            };
            if (typeof requestAnimationFrame === "function") requestAnimationFrame(placeCaret);
            else placeCaret();
        }
    }

    function handleTagClick(tag: string) {
        setTagFilter(prev => (prev && prev.toLowerCase() === tag.toLowerCase() ? null : tag));
    }

    /** Close the pinned menu, reveal the note (clearing filters if needed) and briefly highlight it. */
    function handlePinnedJump(note: Note) {
        setShowPinned(false);
        if (!visible.some(n => n.id === note.id)) {
            setQuery("");
            setTagFilter(null);
        }
        pendingJumpRef.current = note.id;
        setHighlightedId(note.id);
        if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = setTimeout(() => {
            highlightTimerRef.current = null;
            pendingJumpRef.current = null;
            setHighlightedId(null);
        }, 1800);
    }

    /** Native Discord toast when available, in-pane banner otherwise. */
    function notify(text: string, kind: "info" | "success" | "error" = "info") {
        if (typeof showToast === "function") {
            if (kind === "info") showToast({ text });
            else showToast({ text, variant: kind === "error" ? "critical" : "success" });
            return;
        }
        setBanner({ kind: kind === "error" ? "error" : "info", text });
    }

    function nativeUnavailable(feature: string) {
        notify(`${feature} aren't part of Memos Notes.`);
    }

    const waiting = status ? status.notes.pending + status.notes.error : 0;
    let subtitle = "Connecting…";
    let dotClass = "mn-dot mn-dot-wait";
    if (conn === "offline") {
        subtitle = "Core offline";
        dotClass = "mn-dot mn-dot-err";
    } else if (status) {
        if (waiting > 0) {
            subtitle = `${waiting} note${waiting === 1 ? "" : "s"} waiting to sync`;
            dotClass = "mn-dot mn-dot-wait";
        } else if (!status.memos.reachable) {
            subtitle = "Memos starting…";
            dotClass = "mn-dot mn-dot-wait";
        } else if (status.memos.needsSetup) {
            subtitle = "Setting up Memos…";
            dotClass = "mn-dot mn-dot-wait";
        } else if (status.memos.error) {
            subtitle = "Sync issue";
            dotClass = "mn-dot mn-dot-err";
        } else {
            subtitle = `Synced${status.memos.version ? ` · Memos ${status.memos.version}` : ""}`;
            dotClass = "mn-dot mn-dot-ok";
        }
    }

    const renderBubble = (note: Note, groupStart = true, flat = false) => {
        const isEditing = editingId === note.id;
        const isTagging = taggingId === note.id;
        const floatPos = flat ? undefined : positions[note.id];
        return (
            <NoteBubble
                key={note.id}
                note={note}
                now={now}
                groupStart={groupStart}
                collapseAfterSeconds={settings?.collapseAfterSeconds ?? 120}
                editing={isEditing}
                editText={isEditing ? editText : ""}
                editError={isEditing ? editError : ""}
                tagging={isTagging}
                tagText={isTagging ? tagText : ""}
                tagError={isTagging ? tagError : ""}
                existingTags={tags}
                confirmingDelete={confirmId === note.id}
                onEditStart={handleEditStart}
                onEditChange={v => {
                    setEditText(v);
                    setEditError("");
                }}
                onEditSave={() => void handleEditSave()}
                onEditCancel={handleEditCancel}
                onTagStart={handleTagStart}
                onTagChange={v => {
                    setTagText(v);
                    setTagError("");
                }}
                onTagSave={() => void handleTagSave()}
                onTagCancel={handleTagCancel}
                onTagToggle={handleTagToggle}
                onDeleteAsk={handleDeleteAsk}
                onDeleteConfirm={n => void handleDeleteConfirm(n)}
                onDeleteCancel={() => setConfirmId(null)}
                onTogglePin={n => void handleTogglePin(n)}
                onCopy={n => void handleCopy(n)}
                onTagClick={handleTagClick}
                onRetry={() => void handleRetry()}
                client={client}
                onOpenImage={media => setLightbox(media)}
                highlighted={highlightedId === note.id}
                floatPos={floatPos}
                onReleasePosition={handleReleasePosition}
                onDragMove={offset => handleBubbleDragMove(note, offset)}
                constrainDrag={offset => constrainDragOffset(note, offset)}
                onDragEnd={() => {
                    dragGeomRef.current = null;
                    clearDragPreview(note.id);
                }}
                onDrop={(clientX, clientY, offset) => handleBubbleDrop(note, clientX, clientY, offset)}
            />
        );
    };

    return (
        <div
            className={`mn-root${dragOver ? " mn-root-dragover" : ""}`}
            role="dialog"
            aria-label="Memos Notes"
            tabIndex={-1}
            onKeyDown={handleRootKeyDown}
            onDragOver={handleRootDragOver}
            onDragLeave={handleRootDragLeave}
            onDrop={handleRootDrop}
        >
            <div className="mn-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) handleBackdropClick(); }} />
            <div className="mn-card">
                {!loaded && conn === "connecting" && (
                    <div className="mn-offline" role="status">
                        <div className="mn-spinner" aria-hidden="true" />
                        <div className="mn-offline-title">Connecting to Memos Notes…</div>
                    </div>
                )}

                {!loaded && conn === "offline" && (
                    <div className="mn-offline" role="alert">
                        <div className="mn-offline-icon"><AlertIcon size={28} /></div>
                        <div className="mn-offline-title">Can't reach the Memos Notes core</div>
                        <div className="mn-offline-text">{coreError || "The local core service is not responding."}</div>
                        <div className="mn-offline-help">
                            Run <code>scripts\install-core.ps1</code> once to set up the core, or start it manually with <code>npm run core</code>.
                        </div>
                        <div className="mn-offline-actions">
                            <button type="button" className="mn-btn mn-btn-primary" onClick={() => void refresh()}>Retry</button>
                            <button type="button" className="mn-btn mn-btn-ghost" onClick={onClose}>Close</button>
                        </div>
                    </div>
                )}

                {loaded && (
                    <>
                        <header className="mn-header">
                            <div className="mn-header-inner">
                                <div
                                    className="mn-title-wrap"
                                    role="button"
                                    tabIndex={0}
                                    aria-label="Edit Memos Notes"
                                    title={subtitle}
                                    onClick={() => { setShowSettings(true); setBanner(null); }}
                                    onKeyDown={e => {
                                        if (e.key === "Enter" || e.key === " ") {
                                            e.preventDefault();
                                            setShowSettings(true);
                                            setBanner(null);
                                        }
                                    }}
                                >
                                    <span className="mn-header-avatar" aria-hidden="true">
                                        <NotesIcon size={16} />
                                    </span>
                                    <div className="mn-title-text">
                                        <div className="mn-title-line">
                                            <span className="mn-title">Memos Notes</span>
                                            <span className={`${dotClass} mn-sr-only`} aria-hidden="true" />
                                        </div>
                                        <div className="mn-subtitle mn-sr-only" data-testid="mn-subtitle">{subtitle}</div>
                                    </div>
                                </div>
                                <div className="mn-header-actions">
                                    <Tooltip text="Start Voice Call">
                                        {tp => (
                                            <button
                                                {...tp}
                                                type="button"
                                                className="mn-icon-btn mn-header-btn"
                                                aria-label="Start Voice Call"
                                                onClick={() => nativeUnavailable("Voice calls")}
                                            >
                                                <PhoneIcon size={20} />
                                            </button>
                                        )}
                                    </Tooltip>
                                    <Tooltip text="Start Video Call">
                                        {tp => (
                                            <button
                                                {...tp}
                                                type="button"
                                                className="mn-icon-btn mn-header-btn"
                                                aria-label="Start Video Call"
                                                onClick={() => nativeUnavailable("Video calls")}
                                            >
                                                <VideoIcon size={20} />
                                            </button>
                                        )}
                                    </Tooltip>
                                    <Tooltip text="Pinned Messages">
                                        {tp => (
                                            <button
                                                {...tp}
                                                ref={pinnedBtnRef}
                                                type="button"
                                                className={`mn-icon-btn mn-header-btn${showPinned ? " mn-header-btn-active" : ""}`}
                                                aria-label="Pinned Messages"
                                                aria-haspopup="dialog"
                                                aria-expanded={showPinned}
                                                onClick={() => setShowPinned(v => !v)}
                                            >
                                                <PinIcon size={20} />
                                            </button>
                                        )}
                                    </Tooltip>
                                    <Tooltip text="Invite to Group DM">
                                        {tp => (
                                            <button
                                                {...tp}
                                                type="button"
                                                className="mn-icon-btn mn-header-btn"
                                                aria-label="Invite to Group DM"
                                                onClick={() => nativeUnavailable("Group invites")}
                                            >
                                                <InviteIcon size={20} />
                                            </button>
                                        )}
                                    </Tooltip>
                                    <Tooltip text={showMembers ? "Hide Member List" : "Show Member List"}>
                                        {tp => (
                                            <button
                                                {...tp}
                                                type="button"
                                                className={`mn-icon-btn mn-header-btn${showMembers ? " mn-header-btn-active" : ""}`}
                                                aria-label={showMembers ? "Hide Member List" : "Show Member List"}
                                                aria-pressed={showMembers}
                                                onClick={() => {
                                                    setShowMembers(v => !v);
                                                }}
                                            >
                                                <UsersIcon size={20} />
                                            </button>
                                        )}
                                    </Tooltip>
                                    <div className="mn-search">
                                        <div className="mn-search-bar">
                                            <input
                                                className="mn-search-input"
                                                type="search"
                                                aria-label="Search notes"
                                                placeholder="Search"
                                                value={query}
                                                onChange={e => setQuery(e.target.value)}
                                            />
                                            {query ? (
                                                <button type="button" className="mn-search-clear" aria-label="Clear search" onClick={() => setQuery("")}>
                                                    <XIcon size={16} />
                                                </button>
                                            ) : (
                                                <span className="mn-search-icon" aria-hidden="true">
                                                    <SearchIcon size={16} />
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </header>

                        <div className="mn-body">
                            <div className="mn-main" ref={panelRef}>
                                {showPinned && (
                                    <div className="mn-pinned-popout" role="dialog" aria-label="Pinned Messages" ref={pinnedRef}>
                                        <div className="mn-pinned-head">
                                            <span className="mn-pinned-head-icon" aria-hidden="true">
                                                <PinIcon size={24} />
                                            </span>
                                            <h2 className="mn-pinned-title">Pinned Messages</h2>
                                        </div>
                                        <div className="mn-pinned-list" role="list" aria-label="Pinned notes">
                                            {pinnedNotes.length === 0 ? (
                                                <div className="mn-pinned-empty">
                                                    This conversation doesn't have any pinned notes... yet.
                                                </div>
                                            ) : (
                                                pinnedNotes.map(note => (
                                                    <div key={note.id} className="mn-pinned-item" role="listitem">
                                                        <button
                                                            type="button"
                                                            className="mn-pinned-item-main"
                                                            aria-label={`Jump to pinned note: ${note.content}`}
                                                            title="Jump to note"
                                                            onClick={() => handlePinnedJump(note)}
                                                        >
                                                            <div className="mn-pinned-item-head">
                                                                <span className="mn-pinned-author">{me.name}</span>
                                                                <span className="mn-pinned-time">{formatTime(note.createdAt, now)}</span>
                                                            </div>
                                                            <div className="mn-pinned-text">{note.content}</div>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="mn-icon-btn mn-pinned-unpin"
                                                            aria-label="Unpin note"
                                                            title="Unpin"
                                                            onClick={() => void handleTogglePin(note)}
                                                        >
                                                            <XIcon size={16} />
                                                        </button>
                                                    </div>
                                                ))
                                            )}
                                        </div>
                                        <div className="mn-pinned-foot">
                                            <span className="mn-pinned-protip">Protip:</span> You can pin a note from its context menu.
                                        </div>
                                    </div>
                                )}
                                <div className="mn-banners">
                                    {conn === "offline" && (
                                        <div className="mn-banner mn-banner-error" role="alert">
                                            <AlertIcon size={14} />
                                            <span className="mn-banner-text">Core offline: {coreError}</span>
                                            <button type="button" className="mn-link-btn" onClick={() => void refresh()}>Retry</button>
                                        </div>
                                    )}
                                    {conn === "online" && status?.memos.error && (
                                        <div className="mn-banner mn-banner-warn" role="status">
                                            <AlertIcon size={14} />
                                            <span className="mn-banner-text">Memos: {status.memos.error}</span>
                                        </div>
                                    )}
                                    {banner && (
                                        <div
                                            className={`mn-banner mn-banner-${banner.kind === "error" ? "error" : "info"}`}
                                            role={banner.kind === "error" ? "alert" : "status"}
                                        >
                                            <span className="mn-banner-text">{banner.text}</span>
                                            <button type="button" className="mn-banner-x" aria-label="Dismiss message" onClick={() => setBanner(null)}>
                                                <XIcon size={12} />
                                            </button>
                                        </div>
                                    )}
                                </div>

                                <div className="mn-toolbar">
                                    <div className="mn-filters" role="group" aria-label="Filter by tag">
                                        {tags.length > 0 ? (
                                            <>
                                                <button
                                                    type="button"
                                                    className={`mn-chip${tagFilter === null ? " mn-chip-active" : ""}`}
                                                    aria-pressed={tagFilter === null}
                                                    onClick={() => setTagFilter(null)}
                                                >
                                                    All
                                                </button>
                                                {tags.map(tag => (
                                                    <button
                                                        key={tag}
                                                        type="button"
                                                        className={`mn-chip${tagFilter && tagFilter.toLowerCase() === tag.toLowerCase() ? " mn-chip-active" : ""}`}
                                                        aria-pressed={!!tagFilter && tagFilter.toLowerCase() === tag.toLowerCase()}
                                                        onClick={() => handleTagClick(tag)}
                                                    >
                                                        #{tag}
                                                    </button>
                                                ))}
                                            </>
                                        ) : (
                                            <span className="mn-tags-empty">No tags yet — add #tag to a note</span>
                                        )}
                                    </div>
                                </div>

                                <div
                                    className="mn-scroll"
                                    ref={scrollRef}
                                    data-testid="mn-scroll"
                                    onScroll={e => {
                                        const el = e.currentTarget;
                                        nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
                                    }}
                                >
                                    <div className="mn-scroll-inner" ref={innerRef}>
                                    {visible.length === 0 ? (
                                        <div className="mn-empty">
                                            {notes.length === 0 ? (
                                                <>
                                                    <div className="mn-empty-title">No notes yet</div>
                                                    <div className="mn-empty-text">
                                                        Every message you send here becomes a note in Memos. Add <code>#tags</code> to organize them.
                                                    </div>
                                                </>
                                            ) : (
                                                <>
                                                    <div className="mn-empty-title">No notes match</div>
                                                    <div className="mn-empty-text">
                                                        {tagFilter ? `Nothing tagged #${tagFilter}` : "Nothing matches your search"}
                                                        {query ? ` for “${query}”` : ""}.
                                                    </div>
                                                    <button
                                                        type="button"
                                                        className="mn-btn mn-btn-ghost"
                                                        onClick={() => { setQuery(""); setTagFilter(null); }}
                                                    >
                                                        Clear filters
                                                    </button>
                                                </>
                                            )}
                                        </div>
                                    ) : filtering ? (
                                        <section className="mn-section" aria-label="Filtered notes">
                                            {visible.flatMap((note, i) => {
                                                const day = dayKey(note.createdAt);
                                                const prevDay = i > 0 ? dayKey(visible[i - 1].createdAt) : null;
                                                const row = [renderBubble(note, isGroupStart(i > 0 ? visible[i - 1] : undefined, note), true)];
                                                if (day !== prevDay) {
                                                    row.unshift(
                                                        <div key={`divider-${day}`} className="mn-date-divider" role="separator">
                                                            <span className="mn-date-divider-label">{formatDateDivider(note.createdAt)}</span>
                                                        </div>,
                                                    );
                                                }
                                                return row;
                                            })}
                                        </section>
                                    ) : (
                                        <>
                                            {pinnedFlowNotes.length > 0 && (
                                                <section className="mn-section" aria-label="Pinned notes">
                                                    <div className="mn-section-label">Pinned</div>
                                                    {pinnedFlowNotes.map((note, i) => renderBubble(note, isGroupStart(pinnedFlowNotes[i - 1], note)))}
                                                </section>
                                            )}
                                            {timelineNotes.length > 0 && (
                                                <section className="mn-section" aria-label="Notes">
                                                    {pinnedFlowNotes.length > 0 && <div className="mn-section-label">Conversation</div>}
                                                    {timelineNotes.flatMap((note, i) => {
                                                        const day = dayKey(note.createdAt);
                                                        const prevDay = i > 0 ? dayKey(timelineNotes[i - 1].createdAt) : null;
                                                        const row = [renderBubble(note, isGroupStart(i > 0 ? timelineNotes[i - 1] : undefined, note))];
                                                        if (day !== prevDay) {
                                                            row.unshift(
                                                                <div key={`divider-${day}`} className="mn-date-divider" role="separator">
                                                                    <span className="mn-date-divider-label">{formatDateDivider(note.createdAt)}</span>
                                                                </div>,
                                                            );
                                                        }
                                                        return row;
                                                    })}
                                                </section>
                                            )}
                                            {floatingNotes.length > 0 && (
                                                <div className="mn-float-notes" aria-label="Detached notes">
                                                    {floatingNotes.map(note => renderBubble(note))}
                                                </div>
                                            )}
                                        </>
                                    )}
                                    </div>
                                </div>

                                <footer className="mn-composer-wrap" ref={pickerWrapRef}>
                                    {(recordingSeconds !== null || mediaSending || pendingUploads.length > 0) && (
                                        <div className="mn-pending" aria-label="Attachments to send">
                                            {recordingSeconds !== null && (
                                                <div className="mn-recording" role="status" aria-label="Recording audio">
                                                    <span className="mn-recording-dot" aria-hidden="true" />
                                                    <span className="mn-recording-label">Recording {formatRecordingTime(recordingSeconds)}</span>
                                                    <button
                                                        type="button"
                                                        className="mn-btn mn-btn-primary mn-recording-stop"
                                                        onClick={() => void handleStopRecording()}
                                                    >
                                                        Stop
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="mn-btn mn-btn-ghost"
                                                        onClick={handleCancelRecording}
                                                    >
                                                        Cancel
                                                    </button>
                                                </div>
                                            )}
                                            {mediaSending && (
                                                <div className="mn-pending-chip mn-pending-uploading" role="status">
                                                    <span className="mn-att-spinner" aria-hidden="true" />
                                                    <span className="mn-pending-name">Sending {mediaSending.label}</span>
                                                    <span className="mn-pending-meta">{Math.round(mediaSending.progress * 100)}%</span>
                                                    <span
                                                        className="mn-pending-progress"
                                                        style={{ width: `${Math.round(mediaSending.progress * 100)}%` }}
                                                        aria-hidden="true"
                                                    />
                                                </div>
                                            )}
                                            {pendingUploads.map(p => {
                                                const pct = Math.round((p.progress || 0) * 100);
                                                return (
                                                    <div
                                                        key={p.key}
                                                        className={`mn-pending-chip mn-pending-${p.status}`}
                                                        data-status={p.status}
                                                        role={p.status === "error" ? "alert" : "status"}
                                                        title={p.error || p.filename}
                                                    >
                                                        {p.status === "uploading"
                                                            ? <span className="mn-att-spinner" aria-hidden="true" />
                                                            : (
                                                                <span className="mn-pending-icon" aria-hidden="true">
                                                                    {p.status === "error" ? <AlertIcon size={14} /> : <FileIcon size={14} />}
                                                                </span>
                                                            )}
                                                        <span className="mn-pending-name">{p.filename}</span>
                                                        <span className="mn-pending-meta">
                                                            {p.status === "uploading"
                                                                ? `${pct}%`
                                                                : p.status === "error"
                                                                    ? (p.error || "Upload failed")
                                                                    : formatBytes(p.size)}
                                                        </span>
                                                        {p.status === "error" && p.file && (
                                                            <button
                                                                type="button"
                                                                className="mn-link-btn mn-pending-retry"
                                                                onClick={() => retryPending(p.key)}
                                                            >
                                                                Retry
                                                            </button>
                                                        )}
                                                        <button
                                                            type="button"
                                                            className="mn-pending-remove"
                                                            aria-label={`Remove ${p.filename}`}
                                                            onClick={() => removePending(p.key)}
                                                        >
                                                            <XIcon size={12} />
                                                        </button>
                                                        {p.status === "uploading" && (
                                                            <span
                                                                className="mn-pending-progress"
                                                                style={{ width: `${pct}%` }}
                                                                aria-hidden="true"
                                                            />
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                    {composerError && <div className="mn-composer-error" role="alert">{composerError}</div>}
                                    <div className="mn-composer">
                                        <Tooltip text="Attach files">
                                            {tp => (
                                                <button
                                                    {...tp}
                                                    type="button"
                                                    className="mn-composer-btn"
                                                    aria-label="Attach files"
                                                    onClick={() => fileInputRef.current?.click()}
                                                >
                                                    <AttachIcon size={20} />
                                                </button>
                                            )}
                                        </Tooltip>
                                        <input
                                            ref={fileInputRef}
                                            type="file"
                                            multiple
                                            className="mn-hidden-input"
                                            aria-label="Choose files to attach"
                                            tabIndex={-1}
                                            onChange={e => {
                                                const input = e.currentTarget;
                                                handleFilesPicked(input.files ? Array.from(input.files) : []);
                                                input.value = "";
                                            }}
                                        />
                                        <textarea
                                            ref={composerRef}
                                            className="mn-composer-input"
                                            aria-label="New note"
                                            placeholder="Message @Memos Notes"
                                            value={draft}
                                            rows={1}
                                            spellCheck={false}
                                            onChange={e => handleDraftChange(e.target.value, e.currentTarget)}
                                            onKeyDown={handleComposerKeyDown}
                                            onPaste={handleComposerPaste}
                                        />
                                        <div className="mn-composer-side">
                                            {draft.length > 1800 && (
                                                <span className={`mn-counter${draft.length > 2000 ? " mn-counter-over" : ""}`}>
                                                    {draft.length}/2000
                                                </span>
                                            )}
                                            <Tooltip text="Send a gift">
                                                {tp => (
                                                    <button
                                                        {...tp}
                                                        type="button"
                                                        className="mn-composer-btn"
                                                        aria-label="Send a gift"
                                                        onClick={() => nativeUnavailable("Gifts")}
                                                    >
                                                        <GiftIcon size={20} />
                                                    </button>
                                                )}
                                            </Tooltip>
                                            <Tooltip text="Open GIF picker">
                                                {tp => (
                                                    <button
                                                        {...tp}
                                                        type="button"
                                                        className={`mn-composer-btn${picker === "gif" ? " mn-composer-btn-active" : ""}`}
                                                        aria-label="Open GIF picker"
                                                        aria-haspopup="dialog"
                                                        aria-expanded={picker === "gif"}
                                                        onClick={() => togglePicker("gif")}
                                                    >
                                                        <GifIcon size={20} />
                                                    </button>
                                                )}
                                            </Tooltip>
                                            <Tooltip text="Open sticker picker">
                                                {tp => (
                                                    <button
                                                        {...tp}
                                                        type="button"
                                                        className={`mn-composer-btn${picker === "sticker" ? " mn-composer-btn-active" : ""}`}
                                                        aria-label="Open sticker picker"
                                                        aria-haspopup="dialog"
                                                        aria-expanded={picker === "sticker"}
                                                        onClick={() => togglePicker("sticker")}
                                                    >
                                                        <StickerIcon size={20} />
                                                    </button>
                                                )}
                                            </Tooltip>
                                            <Tooltip text="Add Emoji">
                                                {tp => (
                                                    <button
                                                        {...tp}
                                                        type="button"
                                                        className={`mn-composer-btn${picker === "emoji" ? " mn-composer-btn-active" : ""}`}
                                                        aria-label="Add Emoji"
                                                        aria-haspopup="dialog"
                                                        aria-expanded={picker === "emoji"}
                                                        onClick={() => togglePicker("emoji")}
                                                    >
                                                        <SmileIcon size={20} />
                                                    </button>
                                                )}
                                            </Tooltip>
                                            <Tooltip text="Draw a note (markup)">
                                                {tp => (
                                                    <button
                                                        {...tp}
                                                        type="button"
                                                        className="mn-composer-btn"
                                                        aria-label="Open drawing editor"
                                                        onClick={() => {
                                                            setPicker(null);
                                                            setMarkupImage(null);
                                                            setShowMarkup(true);
                                                        }}
                                                    >
                                                        <BrushIcon size={20} />
                                                    </button>
                                                )}
                                            </Tooltip>
                                            <Tooltip text="Record audio">
                                                {tp => (
                                                    <button
                                                        {...tp}
                                                        type="button"
                                                        className={`mn-composer-btn${recordingSeconds !== null ? " mn-composer-btn-recording" : ""}`}
                                                        aria-label="Record audio"
                                                        aria-pressed={recordingSeconds !== null}
                                                        disabled={recordingSeconds !== null}
                                                        onClick={() => void handleRecordAudio()}
                                                    >
                                                        <MicIcon size={20} />
                                                    </button>
                                                )}
                                            </Tooltip>
                                            <Tooltip text="Send (Enter)">
                                                {tp => (
                                                    <button
                                                        {...tp}
                                                        type="button"
                                                        className="mn-send"
                                                        aria-label="Send note"
                                                        disabled={
                                                            sending ||
                                                            !!mediaSending ||
                                                            recordingSeconds !== null ||
                                                            pendingUploads.some(p => p.status === "uploading") ||
                                                            (draft.trim().length === 0 && !pendingUploads.some(p => p.status === "done"))
                                                        }
                                                        onClick={() => void handleSend()}
                                                    >
                                                        <ArrowUpIcon size={20} />
                                                    </button>
                                                )}
                                            </Tooltip>
                                        </div>
                                    </div>
                                    {picker === "gif" && (
                                        <GifPicker onPick={handlePickGif} onClose={() => setPicker(null)} />
                                    )}
                                    {picker === "emoji" && (
                                        <EmojiPicker onPick={handlePickEmoji} onClose={() => setPicker(null)} />
                                    )}
                                    {picker === "sticker" && (
                                        <StickerPicker onPick={handlePickSticker} onClose={() => setPicker(null)} />
                                    )}
                                </footer>
                            </div>

                            {showMembers && (
                                <aside className="mn-members" aria-label="Members">
                                    <h2 className="mn-members-title">
                                        Members<span className="mn-members-count">—{2}</span>
                                    </h2>
                                    <div className="mn-member" title={me.name}>
                                        <div className="mn-member-inner">
                                            <div className="mn-member-avatar" aria-hidden="true">
                                                {me.avatarUrl
                                                    ? <Avatar src={me.avatarUrl} size="SIZE_32" />
                                                    : <NotesIcon size={18} />}
                                            </div>
                                            <div className="mn-member-name">{me.name}</div>
                                        </div>
                                    </div>
                                    <div className="mn-member" title="Memos Notes">
                                        <div className="mn-member-inner">
                                            <div className="mn-member-avatar mn-member-avatar-notes" aria-hidden="true">
                                                <NotesIcon size={18} />
                                            </div>
                                            <div className="mn-member-name">Memos Notes</div>
                                        </div>
                                    </div>
                                </aside>
                            )}
                        </div>

                        {showSettings && settings && (
                            <div className="mn-settings-overlay">
                                <SettingsPanel
                                    client={client}
                                    settings={settings}
                                    status={status}
                                    onSaved={handleSettingsSaved}
                                    onClose={() => setShowSettings(false)}
                                    onBackupDone={() => void refresh()}
                                />
                            </div>
                        )}
                        {showMarkup && (
                            <MarkupModal
                                onAttach={handleMarkupAttach}
                                onClose={closeMarkup}
                                initialImage={markupImage}
                            />
                        )}
                        {lightbox && (
                            <MediaLightbox
                                url={lightbox.url}
                                filename={lightbox.filename}
                                onClose={() => setLightbox(null)}
                                onEditImage={handleEditLightboxImage}
                            />
                        )}
                    </>
                )}
            </div>
            {dragOver && (
                <div className="mn-drop-overlay" aria-hidden="true">
                    <div className="mn-drop-card">Drop files to attach</div>
                </div>
            )}
        </div>
    );
}
