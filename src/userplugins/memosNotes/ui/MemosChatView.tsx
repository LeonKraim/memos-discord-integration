import { Avatar, showToast, Tooltip, useCallback, useEffect, useMemo, useRef, useState } from "@webpack/common";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { CoreClient } from "../client";
import { getDiscordIdentity } from "../discordUser";
import { syncNotesActivity } from "../dmOrder";
import {
    AlertIcon,
    ArrowUpIcon,
    AttachIcon,
    GiftIcon,
    GifIcon,
    InviteIcon,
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
import type { CoreStatus, Note, NotePosition, NotePositions, PublicSettings } from "../types";
import { NOTE_GAP, resolveOverlaps, type LayoutRect } from "../layout";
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
    toggleTagInText,
    toggleTagInput,
    validateNoteText,
} from "../util";
import NoteBubble from "./NoteBubble";
import SettingsPanel from "./SettingsPanel";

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

/** Visual-only displacement of neighbours while a drag is in progress. */
interface DragPreview {
    id: string;
    deltas: Record<string, { dx: number; dy: number }>;
}

function samePreview(a: DragPreview | null, id: string, deltas: Record<string, { dx: number; dy: number }>): boolean {
    if (!a || a.id !== id) return false;
    const aKeys = Object.keys(a.deltas);
    const bKeys = Object.keys(deltas);
    if (aKeys.length !== bKeys.length) return false;
    return bKeys.every(k => a.deltas[k] && a.deltas[k].dx === deltas[k].dx && a.deltas[k].dy === deltas[k].dy);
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
    const [addTagMenuOpen, setAddTagMenuOpen] = useState(false);
    const [confirmId, setConfirmId] = useState<string | null>(null);
    const [banner, setBanner] = useState<Banner | null>(null);
    const [showSettings, setShowSettings] = useState(false);
    const [retrying, setRetrying] = useState(false);
    const [layoutTick, setLayoutTick] = useState(0);
    const [dragPreview, setDragPreview] = useState<DragPreview | null>(null);
    const [highlightedId, setHighlightedId] = useState<string | null>(null);

    const disposedRef = useRef(false);
    const seqRef = useRef(0);
    const settingsRef = useRef<PublicSettings | null>(null);
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const nearBottomRef = useRef(true);
    const composerRef = useRef<HTMLTextAreaElement | null>(null);
    const addTagRef = useRef<HTMLDivElement | null>(null);
    const pinnedRef = useRef<HTMLDivElement | null>(null);
    const pinnedBtnRef = useRef<HTMLButtonElement | null>(null);
    const innerRef = useRef<HTMLDivElement | null>(null);
    const panelRef = useRef<HTMLDivElement | null>(null);
    const lastVisibleCountRef = useRef(0);
    const positionsRef = useRef<NotePositions>({});
    const positionsLoadedRef = useRef(false);
    const dragBaseRef = useRef<Record<string, NotePosition | undefined>>({});
    const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pendingJumpRef = useRef<string | null>(null);
    const me = getDiscordIdentity();

    const setDraft = useCallback((value: string) => {
        savedDraft = value;
        setDraftState(value);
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

    // Re-check collisions whenever Discord's window changes size.
    useEffect(() => {
        if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
        const onResize = () => setLayoutTick(t => t + 1);
        window.addEventListener("resize", onResize);
        return () => window.removeEventListener("resize", onResize);
    }, []);

    // Keep the DM-list row sorted by the newest note, like a normal conversation.
    useEffect(() => {
        if (loaded) syncNotesActivity(notes);
    }, [notes, loaded]);

    const sorted = useMemo(() => sortNotes(notes), [notes]);
    const tags = useMemo(() => collectTags(notes), [notes]);
    const draftTags = useMemo(() => new Set(extractTags(draft)), [draft]);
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

    const tagMenuOpen = addTagMenuOpen && tags.length > 0;

    // Clicking anywhere outside the tag menu closes it.
    useEffect(() => {
        if (!tagMenuOpen || typeof document === "undefined") return;
        const onDown = (e: MouseEvent) => {
            if (addTagRef.current && !addTagRef.current.contains(e.target as Node)) setAddTagMenuOpen(false);
        };
        document.addEventListener("mousedown", onDown);
        return () => document.removeEventListener("mousedown", onDown);
    }, [tagMenuOpen]);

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

    // Notes in the vertical conversation flow (new sends, un-dragged notes,
    // notes returned from floating) must never be covered by floating notes.
    // Slide any floating note they land on out of the way. New notes always
    // join the vertical flow, wherever older notes were dragged.
    useEffect(() => {
        if (!loaded) return;
        const inner = innerRef.current;
        if (!inner) return;
        const bounds = layoutBounds();
        const timelineRects: LayoutRect[] = [];
        const floating: Array<{ id: string; rect: LayoutRect }> = [];
        for (const rowEl of inner.querySelectorAll<HTMLElement>(".mn-bubble-row")) {
            const id = rowEl.getAttribute("data-note-id");
            if (!id) continue;
            const rect = rectOfRow(rowEl, id);
            if (!rect) continue;
            if (rowEl.classList.contains("mn-bubble-row-floating")) floating.push({ id, rect });
            else timelineRects.push(rect);
        }
        if (floating.length === 0) return;
        // Keep every floating note inside the visible conversation area with
        // padding after layout changes (resize, member list toggle, etc.).
        const moved: Record<string, NotePosition> = {};
        for (const f of floating) {
            const clamped = clampNotePosition({ x: f.rect.x, y: f.rect.y }, positionBounds(f.rect.w, f.rect.h));
            if (clamped.x !== f.rect.x || clamped.y !== f.rect.y) {
                moved[f.id] = clamped;
                f.rect.x = clamped.x;
                f.rect.y = clamped.y;
            }
        }
        if (timelineRects.length > 0) {
            const remaining = floating.map(f => ({ id: f.id, rect: { ...f.rect } }));
            for (const tr of timelineRects) {
                const res = resolveOverlaps(tr, remaining, bounds, NOTE_GAP).moved;
                for (const [id, pos] of Object.entries(res)) {
                    moved[id] = pos;
                    const r = remaining.find(x => x.id === id);
                    if (r) {
                        r.rect.x = pos.x;
                        r.rect.y = pos.y;
                    }
                }
            }
        }
        if (applyMovedPositions(moved)) void persistPositions(positionsRef.current);
    }, [visible, positions, loaded, layoutTick]);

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

    async function handleSend() {
        if (sending) return;
        setAddTagMenuOpen(false);
        setComposerError("");
        const checked = validateNoteText(draft);
        if (!checked.ok) {
            setComposerError(checked.error);
            return;
        }
        if (conn === "offline") {
            setComposerError("The Memos Notes core isn't reachable right now. Your draft is kept.");
            return;
        }
        const clientId = randomNoteId();
        const nowIso = new Date().toISOString();
        const optimistic: Note = {
            id: clientId,
            content: checked.value,
            tags: extractTags(checked.value),
            pinned: false,
            createdAt: nowIso,
            updatedAt: nowIso,
            syncState: "pending",
            attachments: [],
        };
        setSending(true);
        setDraft("");
        replaceNote(optimistic);
        const res = await client.createNote({ content: checked.value, clientId });
        if (disposedRef.current) return;
        setSending(false);
        if (res.ok) {
            replaceNote(res.value.note);
            void refresh();
            return;
        }
        // Not persisted: drop the optimistic bubble and give the text back.
        removeNote(clientId);
        setDraft(checked.value);
        markOfflineIfTransport(res.error.code, res.error.message);
        setComposerError(res.error.message);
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
        setAddTagMenuOpen(false);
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
     * Clamp a live drag offset so the visual bubble stays inside the visible
     * conversation area with padding while the pointer keeps moving.
     */
    function constrainDragOffset(note: Note, offset: { x: number; y: number }): { x: number; y: number } {
        const rowEl = findRowEl(note.id);
        if (!rowEl) return offset;
        const existing = positionsRef.current[note.id];
        const base = existing ?? dragBaseRef.current[note.id] ?? { x: rowEl.offsetLeft, y: rowEl.offsetTop };
        const rowW = existing ? rowEl.offsetWidth : measureRowWidth(rowEl);
        const rowH = rowEl.offsetHeight;
        if (rowW <= 0 || rowH <= 0) return offset;
        const clamped = clampNotePosition({ x: base.x + offset.x, y: base.y + offset.y }, positionBounds(rowW, rowH));
        return { x: clamped.x - base.x, y: clamped.y - base.y };
    }

    /** Current content-relative rect of a note row (floating or in the timeline flow). */
    function rectOfRow(rowEl: HTMLElement, id: string): LayoutRect | null {
        const floating = rowEl.classList.contains("mn-bubble-row-floating");
        const pos = positionsRef.current[id];
        const x = floating && pos ? pos.x : rowEl.offsetLeft;
        const y = floating && pos ? pos.y : rowEl.offsetTop;
        const w = floating ? rowEl.offsetWidth : measureRowWidth(rowEl);
        const h = rowEl.offsetHeight;
        if (w <= 0 || h <= 0) return null;
        return { x, y, w, h };
    }

    /**
     * Push every other note out of the way of `moving`. Notes that were in the
     * vertical flow get detached to a floating spot on commit; floating notes
     * slide aside. The push zone is the dragged note's whole rect padded by
     * DRAG_PUSH_PAD. Returns the new positions and the pixel deltas that
     * pre-visualise the push while the pointer is still held down.
     */
    function pushNotesAway(
        moving: LayoutRect,
        movingId: string,
        onlyFloating = false,
        allowRepack = true,
    ): { moved: Record<string, NotePosition>; deltas: Record<string, { dx: number; dy: number }>; unresolved: string[] } {
        const inner = innerRef.current;
        if (!inner) return { moved: {}, deltas: {}, unresolved: [] };
        const others: Array<{ id: string; rect: LayoutRect }> = [];
        for (const rowEl of inner.querySelectorAll<HTMLElement>(".mn-bubble-row")) {
            const id = rowEl.getAttribute("data-note-id");
            if (!id || id === movingId) continue;
            if (onlyFloating && !rowEl.classList.contains("mn-bubble-row-floating")) continue;
            const rect = rectOfRow(rowEl, id);
            if (rect) others.push({ id, rect });
        }
        if (others.length === 0) return { moved: {}, deltas: {}, unresolved: [] };
        const { moved, unresolved } = resolveOverlaps(moving, others, layoutBounds(), DRAG_PUSH_PAD, 4, { repack: allowRepack });
        const deltas: Record<string, { dx: number; dy: number }> = {};
        for (const [id, pos] of Object.entries(moved)) {
            const origin = others.find(o => o.id === id)?.rect;
            if (!origin) continue;
            deltas[id] = { dx: pos.x - origin.x, dy: pos.y - origin.y };
        }
        return { moved, deltas, unresolved };
    }

    function applyMovedPositions(moved: Record<string, NotePosition>): boolean {
        const keys = Object.keys(moved);
        if (keys.length === 0) return false;
        const next = { ...positionsRef.current };
        let changed = false;
        for (const id of keys) {
            const cur = next[id];
            if (!cur || cur.x !== moved[id].x || cur.y !== moved[id].y) {
                next[id] = moved[id];
                changed = true;
            }
        }
        if (!changed) return false;
        positionsRef.current = next;
        setPositions(next);
        return true;
    }

    // While a note is dragged, neighbours only preview the push: their saved
    // positions stay untouched until the note is actually dropped.
    function handleBubbleDragMove(note: Note, offset: { x: number; y: number }) {
        if (Math.hypot(offset.x, offset.y) < DRAG_DETACH_THRESHOLD) {
            setDragPreview(prev => (prev && prev.id === note.id ? null : prev));
            return;
        }
        const rowEl = findRowEl(note.id);
        const inner = innerRef.current;
        if (!rowEl || !inner) return;
        const existing = positionsRef.current[note.id];
        if (!existing && !dragBaseRef.current[note.id]) {
            dragBaseRef.current[note.id] = { x: rowEl.offsetLeft, y: rowEl.offsetTop };
        }
        const base = existing ?? dragBaseRef.current[note.id]!;
        const rowW = existing ? rowEl.offsetWidth : measureRowWidth(rowEl);
        const rowH = rowEl.offsetHeight;
        if (rowW <= 0 || rowH <= 0) return;
        const moving: LayoutRect = { x: base.x + offset.x, y: base.y + offset.y, w: rowW, h: rowH };
        // Preview only runs fast greedy pushes; the global repack solver runs
        // once when the note is dropped (or when the layout settles).
        const { deltas } = pushNotesAway(moving, note.id, false, false);
        setDragPreview(prev => {
            if (Object.keys(deltas).length === 0) return prev && prev.id === note.id ? null : prev;
            if (samePreview(prev, note.id, deltas)) return prev;
            return { id: note.id, deltas };
        });
    }

    function clearDragPreview(noteId: string) {
        setDragPreview(prev => (prev && prev.id === noteId ? null : prev));
    }

    function handleBubbleDrop(note: Note, _clientX: number, _clientY: number, offset?: { x: number; y: number }): boolean {
        const dx = offset?.x ?? 0;
        const dy = offset?.y ?? 0;
        // Tiny pointer jitter is a click, not a drag: spring back to the same spot.
        if (Math.hypot(dx, dy) < DRAG_DETACH_THRESHOLD) {
            dragBaseRef.current[note.id] = undefined;
            clearDragPreview(note.id);
            return false;
        }
        const rowEl = findRowEl(note.id);
        const inner = innerRef.current;
        if (!rowEl || !inner) return false;
        const existing = positionsRef.current[note.id];
        const base = existing ?? dragBaseRef.current[note.id] ?? { x: rowEl.offsetLeft, y: rowEl.offsetTop };
        const rowW = existing ? rowEl.offsetWidth : measureRowWidth(rowEl);
        const rowH = rowEl.offsetHeight;
        const clamped = clampNotePosition({ x: base.x + dx, y: base.y + dy }, positionBounds(rowW, rowH));
        const { moved, unresolved } = pushNotesAway({ x: clamped.x, y: clamped.y, w: rowW, h: rowH }, note.id);
        dragBaseRef.current[note.id] = undefined;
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
        if (showSettings) {
            e.stopPropagation();
            setShowSettings(false);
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
        if (tagMenuOpen) {
            e.stopPropagation();
            setAddTagMenuOpen(false);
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

    /** With existing tags, open the tag menu; otherwise start a new tag directly. */
    function handleAddTag() {
        if (tags.length > 0) {
            setAddTagMenuOpen(open => !open);
            return;
        }
        setAddTagMenuOpen(false);
        insertDraftText("#");
    }

    /** Toggle an existing tag in the composer draft from the tag menu. */
    function handleDraftTagToggle(tag: string) {
        const next = toggleTagInText(draft, tag);
        setDraft(next);
        setComposerError("");
        const el = composerRef.current;
        if (el) {
            el.focus();
            const caret = next.length;
            const placeCaret = () => {
                try { el.setSelectionRange(caret, caret); } catch { /* ignore */ }
                el.style.height = "auto";
                el.style.height = `${Math.min(180, Math.max(56, el.scrollHeight || 56))}px`;
            };
            if (typeof requestAnimationFrame === "function") requestAnimationFrame(placeCaret);
            else placeCaret();
        }
    }

    function handleNewDraftTag() {
        setAddTagMenuOpen(false);
        insertDraftText("#");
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
                highlighted={highlightedId === note.id}
                floatPos={floatPos}
                previewDelta={dragPreview && dragPreview.id !== note.id ? dragPreview.deltas[note.id] : undefined}
                onReleasePosition={handleReleasePosition}
                onDragMove={offset => handleBubbleDragMove(note, offset)}
                constrainDrag={offset => constrainDragOffset(note, offset)}
                onDragEnd={() => {
                    dragBaseRef.current[note.id] = undefined;
                    clearDragPreview(note.id);
                }}
                onDrop={(clientX, clientY, offset) => handleBubbleDrop(note, clientX, clientY, offset)}
            />
        );
    };

    return (
        <div
            className="mn-root"
            role="dialog"
            aria-label="Memos Notes"
            tabIndex={-1}
            onKeyDown={handleRootKeyDown}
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
                                                    setLayoutTick(t => t + 1);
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
                                    <div className="mn-tag-add-wrap" ref={addTagRef}>
                                        <button
                                            type="button"
                                            className="mn-chip mn-tag-add"
                                            aria-label="Add tag"
                                            aria-haspopup={tags.length > 0 ? "menu" : undefined}
                                            aria-expanded={tags.length > 0 ? tagMenuOpen : undefined}
                                            title="Add a #tag to your note"
                                            onClick={handleAddTag}
                                        >
                                            # Add tag
                                        </button>
                                        {tagMenuOpen && (
                                            <div className="mn-tag-menu" role="menu" aria-label="Add tags to your note">
                                                <div className="mn-tag-menu-title">Add tags to your note</div>
                                                <div className="mn-tag-menu-list">
                                                    {tags.map(tag => {
                                                        const checked = draftTags.has(tag);
                                                        return (
                                                            <button
                                                                key={tag}
                                                                type="button"
                                                                role="menuitemcheckbox"
                                                                aria-checked={checked}
                                                                className={`mn-tag-menu-item${checked ? " mn-tag-menu-item-active" : ""}`}
                                                                onClick={() => handleDraftTagToggle(tag)}
                                                            >
                                                                <span className="mn-tag-menu-check" aria-hidden="true">{checked ? "✓" : ""}</span>
                                                                <span>#{tag}</span>
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                                <button
                                                    type="button"
                                                    role="menuitem"
                                                    aria-label="New tag…"
                                                    className="mn-tag-menu-item mn-tag-menu-new"
                                                    onClick={handleNewDraftTag}
                                                >
                                                    # New tag…
                                                </button>
                                            </div>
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

                                <footer className="mn-composer-wrap">
                                    {composerError && <div className="mn-composer-error" role="alert">{composerError}</div>}
                                    <div className="mn-composer">
                                        <Tooltip text="Attach files">
                                            {tp => (
                                                <button
                                                    {...tp}
                                                    type="button"
                                                    className="mn-composer-btn"
                                                    aria-label="Attach files"
                                                    onClick={() => nativeUnavailable("Attachments")}
                                                >
                                                    <AttachIcon size={20} />
                                                </button>
                                            )}
                                        </Tooltip>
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
                                                        className="mn-composer-btn"
                                                        aria-label="Open GIF picker"
                                                        onClick={() => nativeUnavailable("GIFs")}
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
                                                        className="mn-composer-btn"
                                                        aria-label="Open sticker picker"
                                                        onClick={() => nativeUnavailable("Stickers")}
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
                                                        className="mn-composer-btn"
                                                        aria-label="Add Emoji"
                                                        onClick={() => nativeUnavailable("Emoji")}
                                                    >
                                                        <SmileIcon size={20} />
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
                                                        disabled={sending || draft.trim().length === 0}
                                                        onClick={() => void handleSend()}
                                                    >
                                                        <ArrowUpIcon size={20} />
                                                    </button>
                                                )}
                                            </Tooltip>
                                        </div>
                                    </div>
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
                    </>
                )}
            </div>
        </div>
    );
}
