import { RestAPI, useEffect, useRef, useState } from "@webpack/common";

export interface GifItem {
    id: string;
    title: string;
    /** Full-resolution GIF URL (downloaded and stored as a note attachment). */
    src: string;
    preview: string;
    width?: number;
    height?: number;
}

const SEARCH_DEBOUNCE_MS = 300;

function normalizeGif(raw: unknown, index: number): GifItem | null {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Record<string, unknown>;
    const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
    const media = r.media_formats && typeof r.media_formats === "object"
        ? (r.media_formats as Record<string, unknown>)
        : null;
    const mediaUrl = (key: string): string => {
        if (!media) return "";
        const entry = media[key];
        if (entry && typeof entry === "object" && typeof (entry as { url?: unknown }).url === "string") {
            return ((entry as { url: string }).url || "").trim();
        }
        return "";
    };
    const src = str(r.src) || str(r.gif_src) || mediaUrl("gif") || mediaUrl("mediumgif") || str(r.url);
    if (!src) return null;
    const preview = str(r.preview) || mediaUrl("tinygif") || mediaUrl("nanogif") || src;
    const title = str(r.title) || str(r.alt) || "GIF";
    const id = r.id !== undefined && r.id !== null && String(r.id) ? String(r.id) : `${index}-${src}`;
    const num = (v: unknown): number | undefined => {
        const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
        return Number.isFinite(n) && n > 0 ? n : undefined;
    };
    const width = num(r.width) ?? num(mediaUrl("gif") ? (media?.gif as { dims?: unknown[] } | undefined)?.dims?.[0] : undefined);
    const height = num(r.height) ?? num(mediaUrl("gif") ? (media?.gif as { dims?: unknown[] } | undefined)?.dims?.[1] : undefined);
    return { id, title, src, preview, width, height };
}

export interface GifCategory {
    name: string;
    src: string;
}

export interface GifTrendingResult {
    gifs: GifItem[];
    categories: GifCategory[];
}

function parseGifItems(raw: unknown[]): GifItem[] {
    const out: GifItem[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < raw.length; i++) {
        const item = normalizeGif(raw[i], i);
        if (!item || seen.has(item.id)) continue;
        seen.add(item.id);
        out.push(item);
    }
    return out;
}

function gifBodyItems(body: any): unknown[] {
    return Array.isArray(body?.gifs)
        ? body.gifs
        : Array.isArray(body)
            ? body
            : Array.isArray(body?.results)
                ? body.results
                : [];
}

function parseGifCategories(body: any): GifCategory[] {
    const raw = Array.isArray(body?.categories) ? body.categories : [];
    const out: GifCategory[] = [];
    const seen = new Set<string>();
    for (const entry of raw) {
        if (!entry || typeof entry !== "object") continue;
        const name = typeof entry.name === "string" ? entry.name.trim() : "";
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const src = typeof entry.src === "string" ? entry.src.trim() : "";
        out.push({ name, src });
    }
    return out;
}

/** Fetch Discord's trending GIFs plus the category chips shown in its picker. */
export async function fetchGifTrending(): Promise<GifTrendingResult> {
    const res = await RestAPI.get({ url: "/gifs/trending", query: { locale: "en-US", media_format: "gif" } });
    if (!res || (typeof res.status === "number" && (res.status < 200 || res.status >= 300))) {
        throw new Error(`GIF service returned HTTP ${res?.status ?? "error"}`);
    }
    const body: any = res.body ?? {};
    return { gifs: parseGifItems(gifBodyItems(body)), categories: parseGifCategories(body) };
}

/** Search KLIPY through Discord's REST proxy (empty query returns trending GIFs). */
export async function fetchGifs(query: string): Promise<GifItem[]> {
    const q = query.trim();
    if (!q) return (await fetchGifTrending()).gifs;
    const res = await RestAPI.get({
        url: "/gifs/search",
        query: { q, locale: "en-US", media_format: "gif" },
    });
    if (!res || (typeof res.status === "number" && (res.status < 200 || res.status >= 300))) {
        throw new Error(`GIF service returned HTTP ${res?.status ?? "error"}`);
    }
    return parseGifItems(gifBodyItems(res.body ?? {}));
}

export interface GifPickerProps {
    onPick: (gif: GifItem) => void;
    onClose: () => void;
}

export default function GifPicker({ onPick, onClose }: GifPickerProps) {
    const [query, setQuery] = useState("");
    const [activeQuery, setActiveQuery] = useState("");
    const [attempt, setAttempt] = useState(0);
    const [items, setItems] = useState<GifItem[]>([]);
    const [categories, setCategories] = useState<GifCategory[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const firstRef = useRef(true);

    // Debounce typing into a search; Enter searches immediately.
    useEffect(() => {
        const next = query.trim();
        if (firstRef.current) {
            firstRef.current = false;
            if (next === activeQuery) return;
        }
        if (next === activeQuery) return;
        const timer = setTimeout(() => setActiveQuery(next), SEARCH_DEBOUNCE_MS);
        return () => clearTimeout(timer);
    }, [query, activeQuery]);

    useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setError("");
        const load = activeQuery
            ? fetchGifs(activeQuery).then(list => ({ gifs: list, categories: null as GifCategory[] | null }))
            : fetchGifTrending().then(result => ({ gifs: result.gifs, categories: result.categories }));
        load.then(({ gifs, categories: nextCategories }) => {
            if (cancelled) return;
            setItems(gifs);
            if (nextCategories) setCategories(nextCategories);
            setLoading(false);
        }).catch(e => {
            if (cancelled) return;
            setItems([]);
            setError(e instanceof Error ? e.message : "Couldn't load GIFs");
            setLoading(false);
        });
        return () => {
            cancelled = true;
        };
    }, [activeQuery, attempt]);

    const pickCategory = (name: string) => {
        setQuery(name);
        setActiveQuery(name);
    };

    return (
        <div className="mn-picker-panel mn-gif-picker" role="dialog" aria-label="GIF picker">
            <div className="mn-picker-head">
                <input
                    className="mn-picker-search"
                    type="search"
                    aria-label="Search GIFs"
                    placeholder="Search GIFs"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === "Enter") {
                            e.preventDefault();
                            setActiveQuery(query.trim());
                        } else if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            onClose();
                        }
                    }}
                />
            </div>
            {categories.length > 0 && (
                <div className="mn-gif-cats" role="group" aria-label="GIF categories">
                    {categories.map(cat => (
                        <button
                            key={cat.name}
                            type="button"
                            className={`mn-gif-cat${activeQuery === cat.name ? " mn-gif-cat-active" : ""}`}
                            aria-pressed={activeQuery === cat.name}
                            onClick={() => pickCategory(cat.name)}
                        >
                            {cat.name}
                        </button>
                    ))}
                </div>
            )}
            <div className="mn-picker-body">
                {loading ? (
                    <div className="mn-picker-state" role="status">
                        <span className="mn-att-spinner" aria-hidden="true" />
                        {activeQuery ? "Searching GIFs…" : "Loading GIFs…"}
                    </div>
                ) : error ? (
                    <div className="mn-picker-state mn-picker-error" role="alert">
                        <span>{error}</span>
                        <button type="button" className="mn-btn mn-btn-ghost" onClick={() => setAttempt(a => a + 1)}>
                            Retry
                        </button>
                    </div>
                ) : items.length === 0 ? (
                    <div className="mn-picker-state">
                        {activeQuery ? `No GIFs found for “${activeQuery}”` : "No GIFs available right now"}
                    </div>
                ) : (
                    <div className="mn-gif-grid" role="group" aria-label="GIF results">
                        {items.map(gif => (
                            <button
                                key={gif.id}
                                type="button"
                                className="mn-gif-item"
                                aria-label={`Send GIF ${gif.title}`}
                                title={gif.title}
                                onClick={() => onPick(gif)}
                            >
                                <img src={gif.preview} alt={gif.title} loading="lazy" draggable={false} />
                            </button>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
