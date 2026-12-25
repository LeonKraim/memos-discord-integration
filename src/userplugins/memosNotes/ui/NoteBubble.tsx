import { Avatar, ContextMenuApi, Menu, Tooltip, useEffect, useMemo, useRef, useState } from "@webpack/common";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import type { CoreClient } from "../client";
import { getDiscordIdentity } from "../discordUser";
import { ArrowUpIcon, CopyIcon, NotesIcon, PencilIcon, PinIcon, RetryIcon, TagIcon, TrashIcon } from "../icons";
import type { Note, NotePosition } from "../types";
import { useBubbleDrag } from "../useBubbleDrag";
import { DEFAULT_PHYSICS } from "../physics";
import { formatCompactTime, formatDiscordTimestamp, parseTagsInput, tagInputTokens, validateNoteText, wasEdited } from "../util";
import AttachmentList, { type LightboxImage } from "./AttachmentView";
import { LinkEmbeds, LinkifiedText } from "./LinkText";

/** Notes can be dragged across the whole conversation, so use a long 1:1 range. */
const DRAG_PHYSICS = { ...DEFAULT_PHYSICS, maxDrag: 4000, overshoot: 120 };

export interface NoteBubbleProps {
    note: Note;
    now: Date;
    /** False when this note continues the previous author's message group. */
    groupStart?: boolean;
    collapseAfterSeconds: number;
    editing: boolean;
    editText: string;
    editError: string;
    tagging: boolean;
    tagText: string;
    tagError: string;
    /** Every tag already used by any note, offered as one-click toggles while tagging. */
    existingTags: string[];
    confirmingDelete: boolean;
    onEditStart: (note: Note) => void;
    onEditChange: (value: string) => void;
    onEditSave: () => void;
    onEditCancel: () => void;
    onTagStart: (note: Note) => void;
    onTagChange: (value: string) => void;
    onTagSave: () => void;
    onTagCancel: () => void;
    onTagToggle: (tag: string) => void;
    onDeleteAsk: (note: Note) => void;
    onDeleteConfirm: (note: Note) => void;
    onDeleteCancel: () => void;
    onTogglePin: (note: Note) => void;
    onCopy: (note: Note) => void;
    onTagClick: (tag: string) => void;
    onRetry: () => void;
    /** Core client used to fetch attachment bytes for inline previews. */
    client?: CoreClient;
    /** Open an image attachment in the full-screen lightbox. */
    onOpenImage?: (media: LightboxImage) => void;
    /** When set, the note is detached from the timeline and pinned at this spot. */
    floatPos?: NotePosition;
    /** Briefly flashes the row after jumping to it from Pinned Messages. */
    highlighted?: boolean;
    /**
     * Visual-only displacement while another note is dragged over this one.
     * Not persisted: the actual position only changes when the drag is dropped.
     */
    previewDelta?: { dx: number; dy: number };
    /** Detach this note back into the normal conversation flow. */
    onReleasePosition?: (note: Note) => void;
    /** Return true when the drop moved the note (bubble glides into its new spot). */
    onDrop?: (clientX: number, clientY: number, offset?: { x: number; y: number }) => boolean | void;
    /** Live drag offset while the pointer moves (used to push neighbouring notes away). */
    onDragMove?: (offset: { x: number; y: number }) => void;
    /** Clamp the drag target offset so the visual bubble stays on screen. */
    constrainDrag?: (offset: { x: number; y: number }) => { x: number; y: number };
    onDragEnd?: () => void;
}

const LONG_CHARS = 320;
const LONG_LINES = 7;

export function isLongContent(text: string): boolean {
    if (text.length > LONG_CHARS) return true;
    let lines = 1;
    for (const ch of text) {
        if (ch === "\n") {
            lines++;
            if (lines >= LONG_LINES) return true;
        }
    }
    return false;
}

export default function NoteBubble(props: NoteBubbleProps) {
    const {
        note, now, groupStart = true, collapseAfterSeconds, editing, editText, editError,
        tagging, tagText, tagError, existingTags, confirmingDelete,
        onEditStart, onEditChange, onEditSave, onEditCancel,
        onTagStart, onTagChange, onTagSave, onTagCancel, onTagToggle,
        onDeleteAsk, onDeleteConfirm,
        onDeleteCancel, onTogglePin, onCopy, onTagClick, onRetry,
        client, onOpenImage,
        floatPos, highlighted, previewDelta, onReleasePosition, onDrop, onDragMove, constrainDrag, onDragEnd,
    } = props;

    const { ref, dragging, onPointerDown } = useBubbleDrag(DRAG_PHYSICS, {
        onDrop,
        onDragEnd,
        onDragMove: onDragMove ? (_cx, _cy, offset) => { if (offset) onDragMove(offset); } : undefined,
        constrain: constrainDrag,
    });
    const long = useMemo(() => isLongContent(note.content), [note.content]);
    const [autoExpired, setAutoExpired] = useState(false);
    const [manualToggle, setManualToggle] = useState<boolean | null>(null);
    const lastContentRef = useRef(note.content);
    const me = getDiscordIdentity();

    useEffect(() => {
        if (lastContentRef.current !== note.content) {
            lastContentRef.current = note.content;
            setManualToggle(null);
        }
    }, [note.content]);

    useEffect(() => {
        if (!long || editing || tagging) return;
        const updated = Date.parse(note.updatedAt);
        if (!Number.isFinite(updated)) {
            setAutoExpired(true);
            return;
        }
        const remaining = updated + Math.max(0, collapseAfterSeconds) * 1000 - Date.now();
        if (remaining <= 0) {
            setAutoExpired(true);
            return;
        }
        setAutoExpired(false);
        const timer = setTimeout(() => setAutoExpired(true), Math.min(remaining, 2_147_000_000));
        return () => clearTimeout(timer);
    }, [long, editing, tagging, note.updatedAt, collapseAfterSeconds]);

    const canCollapse = long && !editing && !tagging;
    const expanded = !canCollapse || (manualToggle !== null ? manualToggle : !autoExpired);
    const showClamped = canCollapse && !expanded;

    const handleEditKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
        if (e.key === "Enter" && !e.shiftKey && !(e.nativeEvent as unknown as { isComposing?: boolean }).isComposing) {
            e.preventDefault();
            onEditSave();
        } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onEditCancel();
        }
    };

    const handleTagKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter" && !(e.nativeEvent as unknown as { isComposing?: boolean }).isComposing) {
            e.preventDefault();
            onTagSave();
        } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onTagCancel();
        }
    };

    const edited = wasEdited(note);
    // Consecutive notes from the same author collapse into Discord's compact
    // message style; notes with their own status/controls keep a full header.
    const compact = !groupStart && !editing && !tagging && !edited && !note.pinned && note.syncState === "synced" && !floatPos;
    const tagPreview = tagging ? parseTagsInput(tagText) : null;
    const selectedTags = useMemo(() => new Set(tagging ? tagInputTokens(tagText) : []), [tagging, tagText]);

    function handleContextMenu(e: ReactMouseEvent<HTMLDivElement>) {
        if (editing || tagging) return;
        if ((e.target as HTMLElement | null)?.closest?.("button")) return;
        e.preventDefault();
        e.stopPropagation();
        const target = note;
        ContextMenuApi.openContextMenu(e, () => (
            <Menu.Menu
                navId="memos-notes-note-context"
                onClose={() => ContextMenuApi.closeContextMenu()}
            >
                <Menu.MenuItem
                    id="memos-notes-edit"
                    label="Edit Note"
                    action={() => onEditStart(target)}
                />
                <Menu.MenuItem
                    id="memos-notes-tag"
                    label="Tag Note"
                    action={() => onTagStart(target)}
                />
                <Menu.MenuItem
                    id="memos-notes-pin"
                    label={target.pinned ? "Unpin Note" : "Pin Note"}
                    action={() => onTogglePin(target)}
                />
                <Menu.MenuItem
                    id="memos-notes-copy"
                    label="Copy Note Text"
                    action={() => onCopy(target)}
                />
                {floatPos && onReleasePosition && (
                    <Menu.MenuItem
                        id="memos-notes-release"
                        label="Put Back in Conversation"
                        action={() => onReleasePosition(target)}
                    />
                )}
                <Menu.MenuItem
                    id="memos-notes-delete"
                    label="Delete Note"
                    color="danger"
                    action={() => onDeleteAsk(target)}
                />
            </Menu.Menu>
        ));
    }

    return (
        <div
            ref={ref}
            onPointerDown={editing || tagging ? undefined : onPointerDown}
            className={
                `mn-bubble-row${note.pinned ? " mn-bubble-row-pinned" : ""}` +
                `${compact ? " mn-bubble-row-compact" : ""}` +
                `${dragging ? " mn-bubble-row-dragging" : ""}` +
                `${floatPos ? " mn-bubble-row-floating" : ""}` +
                `${highlighted ? " mn-bubble-row-highlight" : ""}`
            }
            data-note-id={note.id}
            data-sync={note.syncState}
            data-pinned={note.pinned ? "true" : "false"}
            data-floating={floatPos ? "true" : "false"}
            data-grouped={compact ? "true" : "false"}
            data-preview-pushed={previewDelta && (previewDelta.dx !== 0 || previewDelta.dy !== 0) ? "true" : "false"}
            data-highlighted={highlighted ? "true" : "false"}
            style={{
                ...(floatPos ? { left: `${floatPos.x}px`, top: `${floatPos.y}px` } : null),
                ...(previewDelta && (previewDelta.dx !== 0 || previewDelta.dy !== 0)
                    ? { transform: `translate3d(${previewDelta.dx}px, ${previewDelta.dy}px, 0)` }
                    : null),
            }}
            onContextMenu={handleContextMenu}
        >
            {compact && (
                <span className="mn-msg-compact-time" aria-hidden="true">[{formatCompactTime(note.createdAt)}]</span>
            )}
            <div className="mn-msg-avatar" aria-hidden="true">
                {me.avatarUrl
                    ? <Avatar src={me.avatarUrl} size="SIZE_40" />
                    : <NotesIcon size={20} />}
            </div>

            <div className="mn-msg-body">
                <div className="mn-msg-head">
                    <span className="mn-msg-author">{me.name}</span>
                    <span className="mn-time" title={new Date(note.createdAt).toLocaleString()}>
                        {` — ${formatDiscordTimestamp(note.createdAt)}`}
                    </span>
                    {edited && <span className="mn-edited">edited</span>}
                    {note.pinned && (
                        <span className="mn-pin-badge" title="Pinned" aria-label="Pinned">
                            <PinIcon size={11} />
                        </span>
                    )}
                    {note.syncState === "pending" && (
                        <span className="mn-sync mn-sync-pending" title="Saving to Memos…">Saving…</span>
                    )}
                </div>

                <div className="mn-bubble-line">
                    <div
                        className={
                            "mn-bubble" +
                            (dragging ? " mn-bubble-dragging" : "") +
                            (editing ? " mn-bubble-editing" : "") +
                            (tagging ? " mn-bubble-tagging" : "") +
                            (showClamped ? " mn-bubble-clamped" : "") +
                            ` mn-bubble-${note.syncState}`
                        }
                        role="article"
                        aria-label="Note"
                    >
                        {editing ? (
                            <div className="mn-edit" data-no-drag>
                                <textarea
                                    className="mn-edit-input"
                                    aria-label="Edit note text"
                                    value={editText}
                                    onChange={e => onEditChange(e.target.value)}
                                    onKeyDown={handleEditKeyDown}
                                    rows={Math.min(8, Math.max(2, editText.split("\n").length))}
                                    autoFocus
                                    spellCheck={false}
                                />
                                {editError && <div className="mn-inline-error" role="alert">{editError}</div>}
                                <div className="mn-edit-actions">
                                    <button type="button" className="mn-btn mn-btn-ghost" onClick={onEditCancel}>Cancel</button>
                                    <button
                                        type="button"
                                        className="mn-btn mn-btn-primary"
                                        onClick={onEditSave}
                                        disabled={!validateNoteText(editText).ok}
                                    >
                                        Save
                                    </button>
                                </div>
                            </div>
                        ) : tagging ? (
                            <div className="mn-edit mn-tag-edit" data-no-drag>
                                <input
                                    type="text"
                                    className="mn-edit-input mn-tag-input"
                                    aria-label="Note tags"
                                    placeholder="Add tags, e.g. work ideas"
                                    value={tagText}
                                    onChange={e => onTagChange(e.target.value)}
                                    onKeyDown={handleTagKeyDown}
                                    autoFocus
                                    spellCheck={false}
                                />
                                <div className="mn-tag-edit-hint">
                                    Separate tags with spaces or commas. Remove a tag to delete it from the note.
                                </div>
                                {existingTags.length > 0 && (
                                    <div className="mn-tag-existing">
                                        <div className="mn-tag-existing-label">Existing tags — click to add or remove</div>
                                        <div className="mn-tags mn-tag-options" role="group" aria-label="Existing tags">
                                            {existingTags.map(tag => {
                                                const selected = selectedTags.has(tag);
                                                return (
                                                    <button
                                                        key={tag}
                                                        type="button"
                                                        className={`mn-tag mn-tag-option${selected ? " mn-tag-option-active" : ""}`}
                                                        aria-pressed={selected}
                                                        aria-label={`${selected ? "Remove" : "Add"} tag #${tag}`}
                                                        onClick={() => onTagToggle(tag)}
                                                    >
                                                        #{tag}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>
                                )}
                                {tagPreview?.ok && tagPreview.tags.length > 0 && (
                                    <div className="mn-tags mn-tag-edit-preview" aria-hidden="true">
                                        {tagPreview.tags.map(tag => <span key={tag} className="mn-tag mn-tag-static">#{tag}</span>)}
                                    </div>
                                )}
                                {tagError && <div className="mn-inline-error" role="alert">{tagError}</div>}
                                <div className="mn-edit-actions">
                                    <button type="button" className="mn-btn mn-btn-ghost" onClick={onTagCancel}>Cancel</button>
                                    <button type="button" className="mn-btn mn-btn-primary" onClick={onTagSave}>Save</button>
                                </div>
                            </div>
                        ) : (
                            <>
                                <div className="mn-bubble-text"><LinkifiedText text={note.content} /></div>
                                <LinkEmbeds text={note.content} onOpenImage={onOpenImage} />
                                {note.attachments && note.attachments.length > 0 && (
                                    <AttachmentList attachments={note.attachments} client={client} onOpenImage={onOpenImage} />
                                )}
                                {showClamped && <div className="mn-bubble-fade" aria-hidden="true" />}
                                {note.tags.length > 0 && (
                                    <div className="mn-tags">
                                        {note.tags.map(tag => (
                                            <button
                                                key={tag}
                                                type="button"
                                                className="mn-tag"
                                                title={`Filter by #${tag}`}
                                                onClick={e => {
                                                    e.stopPropagation();
                                                    onTagClick(tag);
                                                }}
                                            >
                                                #{tag}
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </>
                        )}
                    </div>
                </div>

                <div className="mn-meta">
                    {canCollapse && (
                        <button
                            type="button"
                            className="mn-link-btn"
                            aria-expanded={expanded}
                            onClick={() => setManualToggle(!expanded)}
                        >
                            {expanded ? "Show less" : "Show more"}
                        </button>
                    )}
                    {note.syncState === "error" && (
                        <span className="mn-sync mn-sync-error" title={note.error || "Could not save to Memos"}>
                            <span>Not saved{note.error ? `: ${note.error}` : ""}</span>
                            <button type="button" className="mn-link-btn" onClick={onRetry}>
                                <RetryIcon size={11} /> Retry
                            </button>
                        </span>
                    )}
                </div>

                {confirmingDelete && (
                    <div className="mn-confirm" role="alertdialog" aria-label="Confirm delete note">
                        <span className="mn-confirm-text">Delete this note?</span>
                        <button type="button" className="mn-btn mn-btn-danger" onClick={() => onDeleteConfirm(note)}>
                            Delete
                        </button>
                        <button type="button" className="mn-btn mn-btn-ghost" onClick={onDeleteCancel}>
                            Cancel
                        </button>
                    </div>
                )}
            </div>

            {!editing && !tagging && (
                <div className="mn-bubble-tools">
                    {floatPos && onReleasePosition && (
                        <Tooltip text="Put back in conversation">
                            {tp => (
                                <button
                                    {...tp}
                                    type="button"
                                    className="mn-icon-btn"
                                    aria-label="Put back in conversation"
                                    onClick={() => onReleasePosition(note)}
                                >
                                    <ArrowUpIcon size={16} />
                                </button>
                            )}
                        </Tooltip>
                    )}
                    <Tooltip text="Edit Note">
                        {tp => (
                            <button
                                {...tp}
                                type="button"
                                className="mn-icon-btn"
                                aria-label="Edit note"
                                onClick={() => onEditStart(note)}
                            >
                                <PencilIcon size={16} />
                            </button>
                        )}
                    </Tooltip>
                    <Tooltip text="Tag Note">
                        {tp => (
                            <button
                                {...tp}
                                type="button"
                                className="mn-icon-btn"
                                aria-label="Tag note"
                                onClick={() => onTagStart(note)}
                            >
                                <TagIcon size={16} />
                            </button>
                        )}
                    </Tooltip>
                    <Tooltip text={note.pinned ? "Unpin Note" : "Pin Note"}>
                        {tp => (
                            <button
                                {...tp}
                                type="button"
                                className={`mn-icon-btn${note.pinned ? " mn-icon-btn-active" : ""}`}
                                aria-label={note.pinned ? "Unpin note" : "Pin note"}
                                aria-pressed={note.pinned}
                                onClick={() => onTogglePin(note)}
                            >
                                <PinIcon size={16} />
                            </button>
                        )}
                    </Tooltip>
                    <Tooltip text="Copy Note Text">
                        {tp => (
                            <button
                                {...tp}
                                type="button"
                                className="mn-icon-btn"
                                aria-label="Copy note text"
                                onClick={() => onCopy(note)}
                            >
                                <CopyIcon size={16} />
                            </button>
                        )}
                    </Tooltip>
                    <Tooltip text="Delete Note">
                        {tp => (
                            <button
                                {...tp}
                                type="button"
                                className="mn-icon-btn mn-icon-btn-danger"
                                aria-label="Delete note"
                                onClick={() => onDeleteAsk(note)}
                            >
                                <TrashIcon size={16} />
                            </button>
                        )}
                    </Tooltip>
                </div>
            )}
        </div>
    );
}
