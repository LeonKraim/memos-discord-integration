import { useMemo, useState } from "@webpack/common";
import type { LightboxImage } from "./AttachmentView";

/** Auto-link http(s) URLs inside note text and show Discord-like media embeds. */

const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/gi;
const MAX_EMBEDS = 5;

export type LinkSegment =
    | { type: "text"; text: string }
    | { type: "link"; url: string; display: string };

export interface ExtractedLink {
    url: string;
    display: string;
    start: number;
    end: number;
}

export type LinkEmbed =
    | { kind: "image"; url: string; filename: string }
    | { kind: "video"; url: string; filename: string }
    | { kind: "audio"; url: string; filename: string }
    | { kind: "youtube"; url: string; videoId: string };

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "apng", "svg"]);
const VIDEO_EXTENSIONS = new Set(["mp4", "m4v", "webm", "mov", "ogv"]);
const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "ogg", "oga", "m4a", "flac", "aac", "opus", "weba"]);

function countChar(text: string, ch: string): number {
    let n = 0;
    for (let i = 0; i < text.length; i++) if (text[i] === ch) n++;
    return n;
}

/** Strip sentence punctuation and unbalanced closing brackets from a URL match. */
function trimTrailingUrl(raw: string): string {
    let url = raw;
    while (url.length > 0) {
        const last = url[url.length - 1];
        if (".,;:!?".includes(last)) {
            url = url.slice(0, -1);
            continue;
        }
        if (last === ")" && countChar(url, "(") < countChar(url, ")")) {
            url = url.slice(0, -1);
            continue;
        }
        if (last === "]" && countChar(url, "[") < countChar(url, "]")) {
            url = url.slice(0, -1);
            continue;
        }
        if (last === "}" && countChar(url, "{") < countChar(url, "}")) {
            url = url.slice(0, -1);
            continue;
        }
        break;
    }
    return url;
}

function validHttpUrl(raw: string): URL | null {
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
        if (!parsed.hostname) return null;
        return parsed;
    } catch {
        return null;
    }
}

export function extractLinks(text: string): ExtractedLink[] {
    const links: ExtractedLink[] = [];
    if (!text) return links;
    URL_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = URL_PATTERN.exec(text)) !== null) {
        const raw = match[0];
        const trimmed = trimTrailingUrl(raw);
        if (!trimmed || !validHttpUrl(trimmed)) continue;
        links.push({
            url: trimmed,
            display: trimmed,
            start: match.index,
            end: match.index + trimmed.length,
        });
        // Continue scanning after the whole raw match so stripped punctuation
        // stays as plain text.
        URL_PATTERN.lastIndex = match.index + raw.length;
    }
    return links;
}

export function linkifySegments(text: string): LinkSegment[] {
    const links = extractLinks(text);
    if (links.length === 0) return [{ type: "text", text }];
    const segments: LinkSegment[] = [];
    let cursor = 0;
    for (const link of links) {
        if (link.start > cursor) segments.push({ type: "text", text: text.slice(cursor, link.start) });
        segments.push({ type: "link", url: link.url, display: link.display });
        cursor = link.end;
    }
    if (cursor < text.length) segments.push({ type: "text", text: text.slice(cursor) });
    return segments;
}

function youtubeVideoId(parsed: URL): string | null {
    const host = parsed.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
    let id = "";
    if (host === "youtu.be") {
        id = parsed.pathname.split("/").filter(Boolean)[0] || "";
    } else if (host === "youtube.com" || host === "youtube-nocookie.com") {
        const parts = parsed.pathname.split("/").filter(Boolean);
        const head = (parts[0] || "").toLowerCase();
        if (head === "watch") id = parsed.searchParams.get("v") || "";
        else if (head === "shorts" || head === "embed" || head === "live" || head === "v") id = parts[1] || "";
    }
    return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

function fileStemInfo(parsed: URL): { ext: string; filename: string } {
    const path = parsed.pathname;
    const base = path.slice(path.lastIndexOf("/") + 1);
    const dot = base.lastIndexOf(".");
    let ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
    if (!ext) ext = (parsed.searchParams.get("format") || "").toLowerCase();
    let filename = base;
    try {
        filename = decodeURIComponent(base);
    } catch { /* keep raw */ }
    if (!filename) filename = `media.${ext || "bin"}`;
    return { ext, filename };
}

function embedForUrl(url: string): LinkEmbed | null {
    const parsed = validHttpUrl(url);
    if (!parsed) return null;
    const videoId = youtubeVideoId(parsed);
    if (videoId) return { kind: "youtube", url, videoId };
    const { ext, filename } = fileStemInfo(parsed);
    if (!ext) return null;
    if (IMAGE_EXTENSIONS.has(ext)) return { kind: "image", url, filename };
    if (VIDEO_EXTENSIONS.has(ext)) return { kind: "video", url, filename };
    if (AUDIO_EXTENSIONS.has(ext)) return { kind: "audio", url, filename };
    return null;
}

export function extractEmbeds(text: string): LinkEmbed[] {
    const embeds: LinkEmbed[] = [];
    const seen = new Set<string>();
    for (const link of extractLinks(text)) {
        if (seen.has(link.url)) continue;
        seen.add(link.url);
        const embed = embedForUrl(link.url);
        if (!embed) continue;
        embeds.push(embed);
        if (embeds.length >= MAX_EMBEDS) break;
    }
    return embeds;
}

/** Note text with every http(s) URL rendered as an external link. */
export function LinkifiedText({ text }: { text: string }) {
    const segments = useMemo(() => linkifySegments(text), [text]);
    if (segments.length === 1 && segments[0].type === "text") return <>{text}</>;
    return (
        <>
            {segments.map((segment, index) => segment.type === "text" ? (
                <span key={index}>{segment.text}</span>
            ) : (
                <a
                    key={index}
                    className="mn-link"
                    href={segment.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-no-drag
                    title={segment.url}
                    onClick={e => e.stopPropagation()}
                >
                    {segment.display}
                </a>
            ))}
        </>
    );
}

export interface LinkEmbedsProps {
    text: string;
    onOpenImage?: (media: LightboxImage) => void;
}

/** Inline media previews for URLs in a note (images, audio, video, YouTube). */
export function LinkEmbeds({ text, onOpenImage }: LinkEmbedsProps) {
    const embeds = useMemo(() => extractEmbeds(text), [text]);
    if (embeds.length === 0) return null;
    return (
        <div className="mn-embeds" data-no-drag>
            {embeds.map(embed => <LinkEmbedView key={embed.url} embed={embed} onOpenImage={onOpenImage} />)}
        </div>
    );
}

function LinkEmbedView({
    embed,
    onOpenImage,
}: {
    embed: LinkEmbed;
    onOpenImage?: (media: LightboxImage) => void;
}) {
    const [failed, setFailed] = useState(false);
    const [playing, setPlaying] = useState(false);
    const [thumbFailed, setThumbFailed] = useState(false);

    if (embed.kind === "image") {
        if (failed) return null;
        const img = (
            <img
                className="mn-embed-img"
                src={embed.url}
                alt={embed.filename}
                title={embed.filename}
                draggable={false}
                loading="lazy"
                onError={() => setFailed(true)}
            />
        );
        if (onOpenImage) {
            return (
                <div className="mn-embed mn-embed-image">
                    <button
                        type="button"
                        className="mn-embed-img-btn"
                        aria-label={`Open image ${embed.filename}`}
                        onClick={e => {
                            e.stopPropagation();
                            onOpenImage({ url: embed.url, filename: embed.filename });
                        }}
                    >
                        {img}
                    </button>
                </div>
            );
        }
        return (
            <div className="mn-embed mn-embed-image">
                <a href={embed.url} target="_blank" rel="noopener noreferrer" data-no-drag onClick={e => e.stopPropagation()}>
                    {img}
                </a>
            </div>
        );
    }

    if (embed.kind === "video") {
        return (
            <div className="mn-embed mn-embed-video-wrap">
                <video
                    className="mn-embed-video"
                    src={embed.url}
                    controls
                    preload="metadata"
                    aria-label={`Video ${embed.filename}`}
                    draggable={false}
                    onError={() => setFailed(true)}
                />
                {!failed && <div className="mn-embed-caption">{embed.filename}</div>}
            </div>
        );
    }

    if (embed.kind === "audio") {
        return (
            <div className="mn-embed mn-embed-audio">
                <audio
                    className="mn-embed-audio-el"
                    src={embed.url}
                    controls
                    preload="metadata"
                    aria-label={`Audio ${embed.filename}`}
                />
                <div className="mn-embed-caption">{embed.filename}</div>
            </div>
        );
    }

    if (playing) {
        return (
            <div className="mn-embed mn-embed-youtube">
                <iframe
                    className="mn-embed-yt-frame"
                    src={`https://www.youtube.com/embed/${embed.videoId}?rel=0`}
                    title={`YouTube video ${embed.videoId}`}
                    allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                    allowFullScreen
                    data-no-drag
                />
            </div>
        );
    }

    return (
        <div className="mn-embed mn-embed-youtube">
            <button
                type="button"
                className="mn-embed-yt-card"
                aria-label={`Play YouTube video ${embed.videoId}`}
                onClick={e => {
                    e.stopPropagation();
                    setPlaying(true);
                }}
            >
                {!thumbFailed && (
                    <img
                        className="mn-embed-yt-thumb"
                        src={`https://i.ytimg.com/vi/${embed.videoId}/hqdefault.jpg`}
                        alt=""
                        draggable={false}
                        loading="lazy"
                        onError={() => setThumbFailed(true)}
                    />
                )}
                <span className="mn-embed-yt-play" aria-hidden="true">▶</span>
                <span className="mn-embed-yt-label">YouTube</span>
            </button>
        </div>
    );
}
