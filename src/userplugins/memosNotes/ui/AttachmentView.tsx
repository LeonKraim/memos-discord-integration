import { useEffect, useState } from "@webpack/common";
import type { CoreClient } from "../client";
import { BrushIcon, DownloadIcon, FileIcon } from "../icons";
import type { NoteAttachment } from "../types";
import { attachmentKind, base64ToBytes, formatBytes, guessMimeFromName } from "./attachmentUtils";

interface CachedMedia {
    url: string;
    revoke: boolean;
}

const CACHE_LIMIT = 64;
const mediaCache = new Map<string, CachedMedia>();
const mediaListeners = new Set<(name: string) => void>();

function revokeEntry(entry: CachedMedia): void {
    if (!entry.revoke) return;
    try {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(entry.url);
    } catch { /* ignore */ }
}

/** Drop every cached attachment URL (tests only). */
export function clearAttachmentCacheForTests(): void {
    for (const entry of mediaCache.values()) revokeEntry(entry);
    mediaCache.clear();
}

/**
 * Forget cached bytes for one attachment (or all when omitted) after an
 * in-place replacement and make every mounted attachment preview refetch.
 */
export function invalidateAttachmentMedia(name?: string): void {
    if (name) dropMedia(name);
    else {
        for (const entry of mediaCache.values()) revokeEntry(entry);
        mediaCache.clear();
    }
    for (const listener of Array.from(mediaListeners)) {
        try { listener(name ?? ""); } catch { /* ignore */ }
    }
}

function rememberMedia(name: string, url: string, revoke: boolean): void {
    const existing = mediaCache.get(name);
    if (existing) {
        if (existing.url !== url) revokeEntry(existing);
        mediaCache.delete(name);
    }
    while (mediaCache.size >= CACHE_LIMIT) {
        const oldest = mediaCache.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        const entry = mediaCache.get(oldest);
        if (entry) revokeEntry(entry);
        mediaCache.delete(oldest);
    }
    mediaCache.set(name, { url, revoke });
}

function dropMedia(name: string): void {
    const entry = mediaCache.get(name);
    if (entry) revokeEntry(entry);
    mediaCache.delete(name);
}

function dataUrl(type: string, content: string): string {
    return `data:${type};base64,${content}`;
}

type MediaState =
    | { status: "loading" }
    | { status: "ready"; url: string }
    | { status: "error"; message: string };

function useAttachmentMedia(name: string, type: string, client?: CoreClient) {
    const [attempt, setAttempt] = useState(0);
    const cached = mediaCache.get(name);
    const [state, setState] = useState<MediaState>(() =>
        cached
            ? { status: "ready", url: cached.url }
            : client
                ? { status: "loading" }
                : { status: "error", message: "Attachment preview is unavailable" },
    );

    useEffect(() => {
        if (!client) return;
        const hit = mediaCache.get(name);
        if (hit) {
            setState(prev => (prev.status === "ready" && prev.url === hit.url ? prev : { status: "ready", url: hit.url }));
            return;
        }
        let cancelled = false;
        setState({ status: "loading" });
        client.getAttachment(name).then(res => {
            if (cancelled) return;
            if (!res.ok) {
                setState({ status: "error", message: res.error.message });
                return;
            }
            const data = res.value.attachment;
            const mime = data.type || type || guessMimeFromName(data.filename || name);
            let url: string;
            let revoke = false;
            try {
                if (
                    typeof Blob !== "undefined" &&
                    typeof URL !== "undefined" &&
                    typeof URL.createObjectURL === "function" &&
                    typeof atob === "function"
                ) {
                    const bytes = base64ToBytes(data.content || "");
                    const blob = new Blob([bytes as unknown as BlobPart], { type: mime });
                    url = URL.createObjectURL(blob);
                    revoke = true;
                } else {
                    url = dataUrl(mime, data.content || "");
                }
            } catch {
                url = dataUrl(mime, data.content || "");
            }
            rememberMedia(name, url, revoke);
            setState({ status: "ready", url });
        }).catch(e => {
            if (cancelled) return;
            setState({ status: "error", message: e instanceof Error ? e.message : String(e) });
        });
        return () => {
            cancelled = true;
        };
    }, [name, type, client, attempt]);

    useEffect(() => {
        const onInvalidate = (changed: string) => {
            if (changed && changed !== name) return;
            setAttempt(a => a + 1);
        };
        mediaListeners.add(onInvalidate);
        return () => {
            mediaListeners.delete(onInvalidate);
        };
    }, [name]);

    function reload() {
        dropMedia(name);
        setAttempt(a => a + 1);
    }

    return { state, reload };
}

export interface LightboxImage {
    url: string;
    filename: string;
    /** Memos attachment name when the image is a note attachment (lets markup load the original bytes). */
    attachmentName?: string;
}

export interface AttachmentListProps {
    attachments: NoteAttachment[];
    client?: CoreClient;
    onOpenImage?: (media: LightboxImage) => void;
}

export default function AttachmentList({ attachments, client, onOpenImage }: AttachmentListProps) {
    if (!attachments || attachments.length === 0) return null;
    const onlyOne = attachments.length === 1;
    return (
        <div
            className={`mn-attachments${onlyOne ? " mn-attachments-single" : ""}`}
            aria-label={`${attachments.length} attachment${attachments.length === 1 ? "" : "s"}`}
            data-no-drag
        >
            {attachments.map(att => (
                <AttachmentItem key={att.name} attachment={att} client={client} onOpenImage={onOpenImage} />
            ))}
        </div>
    );
}

function AttachmentItem({
    attachment,
    client,
    onOpenImage,
}: {
    attachment: NoteAttachment;
    client?: CoreClient;
    onOpenImage?: (media: LightboxImage) => void;
}) {
    const filename = attachment.filename || "attachment";
    const { state, reload } = useAttachmentMedia(attachment.name, attachment.type, client);
    const kind = attachmentKind(attachment.type, filename);

    if (state.status === "loading") {
        return (
            <div className="mn-att mn-att-loading" data-no-drag role="status" aria-label={`Loading ${filename}`}>
                <span className="mn-att-spinner" aria-hidden="true" />
                <span className="mn-att-name">{filename}</span>
            </div>
        );
    }

    if (state.status === "error") {
        return (
            <div className="mn-att mn-att-error" data-no-drag role="alert">
                <span className="mn-att-name" title={filename}>{filename}</span>
                <span className="mn-att-error-text">Couldn't load attachment</span>
                <button type="button" className="mn-link-btn" onClick={reload}>Retry</button>
            </div>
        );
    }

    const { url } = state;

    if (kind === "image") {
        const img = (
            <img
                className="mn-att-img"
                src={url}
                alt={filename}
                title={filename}
                draggable={false}
            />
        );
        if (onOpenImage) {
            return (
                <div className="mn-att mn-att-image" data-no-drag>
                    <button
                        type="button"
                        className="mn-att-image-btn"
                        aria-label={`Open image ${filename}`}
                        onClick={e => {
                            e.stopPropagation();
                            onOpenImage({ url, filename, attachmentName: attachment.name });
                        }}
                    >
                        {img}
                    </button>
                </div>
            );
        }
        return <div className="mn-att mn-att-image" data-no-drag>{img}</div>;
    }

    if (kind === "video") {
        return (
            <div className="mn-att mn-att-video-wrap" data-no-drag>
                <video
                    className="mn-att-video"
                    src={url}
                    controls
                    preload="metadata"
                    aria-label={`Video ${filename}`}
                    draggable={false}
                />
                <div className="mn-att-caption">{filename}</div>
            </div>
        );
    }

    if (kind === "audio") {
        return (
            <div className="mn-att mn-att-audio" data-no-drag>
                <audio className="mn-att-audio-el" src={url} controls preload="metadata" aria-label={`Audio ${filename}`} />
                <div className="mn-att-caption">
                    <span className="mn-att-name">{filename}</span>
                    {attachment.size > 0 && <span className="mn-att-size">{formatBytes(attachment.size)}</span>}
                </div>
            </div>
        );
    }

    return (
        <a
            className="mn-att mn-att-file"
            href={url}
            download={filename}
            data-no-drag
            aria-label={`Download ${filename}`}
            onClick={e => e.stopPropagation()}
        >
            <span className="mn-att-file-icon" aria-hidden="true"><FileIcon size={22} /></span>
            <span className="mn-att-file-meta">
                <span className="mn-att-name" title={filename}>{filename}</span>
                {attachment.size > 0 && <span className="mn-att-size">{formatBytes(attachment.size)}</span>}
            </span>
            <span className="mn-att-file-download" aria-hidden="true"><DownloadIcon size={18} /></span>
        </a>
    );
}

/** Full-screen image preview opened from a note image. */
export function MediaLightbox({ url, filename, onClose, onEditImage }: {
    url: string;
    filename: string;
    onClose: () => void;
    /** Open this image in the markup editor (background for drawing/annotation). */
    onEditImage?: () => void | Promise<void>;
}) {
    const [editing, setEditing] = useState(false);
    useEffect(() => {
        if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onClose();
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [onClose]);

    async function startEditing() {
        if (editing || !onEditImage) return;
        setEditing(true);
        try {
            await onEditImage();
        } catch {
            /* the host reports failures and keeps the lightbox open */
        } finally {
            setEditing(false);
        }
    }

    return (
        <div
            className="mn-lightbox"
            role="dialog"
            aria-modal="true"
            aria-label={`Image preview: ${filename}`}
            onClick={e => {
                if (e.target === e.currentTarget) onClose();
            }}
        >
            <button type="button" className="mn-lightbox-close" aria-label="Close image preview" onClick={onClose}>
                ×
            </button>
            {onEditImage && (
                <button
                    type="button"
                    className="mn-lightbox-edit"
                    aria-label="Edit image with markup"
                    disabled={editing}
                    onClick={e => {
                        e.stopPropagation();
                        void startEditing();
                    }}
                >
                    <BrushIcon size={15} />
                    <span>{editing ? "Opening markup…" : "Edit with markup"}</span>
                </button>
            )}
            <img className="mn-lightbox-img" src={url} alt={filename} onClick={e => e.stopPropagation()} />
            <div className="mn-lightbox-caption">{filename}</div>
        </div>
    );
}
