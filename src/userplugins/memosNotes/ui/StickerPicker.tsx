import { useState } from "@webpack/common";

export interface StickerDef {
    id: string;
    label: string;
    pack: string;
    emoji: string;
    bg: string;
}

export interface StickerPack {
    id: string;
    name: string;
    stickers: StickerDef[];
}

function pack(id: string, name: string, bg: string, items: Array<[string, string, string]>): StickerPack {
    return {
        id,
        name,
        stickers: items.map(([sid, label, emoji]) => ({ id: sid, label, pack: id, emoji, bg })),
    };
}

export const STICKER_PACKS: StickerPack[] = [
    pack("memos", "Memos", "#5865f2", [
        ["note", "Note", "📝"],
        ["pin", "Pinned", "📌"],
        ["done", "Done", "✅"],
        ["sparkle", "Sparkle", "✨"],
        ["tag", "Tagged", "🏷️"],
        ["rocket", "Launch", "🚀"],
    ]),
    pack("reactions", "Reactions", "#eb459e", [
        ["thumbsup", "Thumbs Up", "👍"],
        ["heart", "Heart", "❤️"],
        ["laugh", "Laugh", "😂"],
        ["party", "Party", "🎉"],
        ["fire", "Fire", "🔥"],
        ["eyes", "Eyes", "👀"],
    ]),
    pack("animals", "Animals", "#23a55a", [
        ["bear", "Bear", "🐻"],
        ["cat", "Cat", "🐱"],
        ["dog", "Dog", "🐶"],
        ["fox", "Fox", "🦊"],
        ["panda", "Panda", "🐼"],
        ["unicorn", "Unicorn", "🦄"],
    ]),
];

export function stickerSvg(sticker: Pick<StickerDef, "emoji" | "bg">): string {
    return (
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">` +
        `<rect x="4" y="4" width="112" height="112" rx="28" fill="${sticker.bg}"/>` +
        `<circle cx="36" cy="32" r="17" fill="rgba(255,255,255,0.22)"/>` +
        `<circle cx="90" cy="94" r="21" fill="rgba(0,0,0,0.10)"/>` +
        `<text x="60" y="64" font-size="56" text-anchor="middle" dominant-baseline="middle">${sticker.emoji}</text>` +
        `</svg>`
    );
}

export function stickerDataUrl(sticker: StickerDef): string {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(stickerSvg(sticker))}`;
}

export function stickerFile(sticker: StickerDef): File {
    const svg = stickerSvg(sticker);
    return new File([svg], `sticker-${sticker.id}.svg`, { type: "image/svg+xml" });
}

export interface StickerPickerProps {
    onPick: (sticker: StickerDef) => void;
    onClose: () => void;
}

export default function StickerPicker({ onPick, onClose }: StickerPickerProps) {
    const [packId, setPackId] = useState(STICKER_PACKS[0].id);
    const active = STICKER_PACKS.find(p => p.id === packId) ?? STICKER_PACKS[0];
    return (
        <div
            className="mn-picker-panel mn-sticker-picker"
            role="dialog"
            aria-label="Sticker picker"
            onKeyDown={e => {
                if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    onClose();
                }
            }}
        >
            <div className="mn-picker-head mn-sticker-head">
                <span className="mn-picker-title">Stickers</span>
                <div className="mn-sticker-packs" role="tablist" aria-label="Sticker packs">
                    {STICKER_PACKS.map(p => (
                        <button
                            key={p.id}
                            type="button"
                            role="tab"
                            aria-selected={p.id === active.id}
                            className={`mn-chip${p.id === active.id ? " mn-chip-active" : ""}`}
                            onClick={() => setPackId(p.id)}
                        >
                            {p.name}
                        </button>
                    ))}
                </div>
            </div>
            <div className="mn-picker-body">
                <div className="mn-sticker-grid" role="group" aria-label={`${active.name} stickers`}>
                    {active.stickers.map(sticker => (
                        <button
                            key={sticker.id}
                            type="button"
                            className="mn-sticker-item"
                            aria-label={`Send sticker ${sticker.label}`}
                            title={sticker.label}
                            onClick={() => onPick(sticker)}
                        >
                            <img src={stickerDataUrl(sticker)} alt={sticker.label} draggable={false} />
                        </button>
                    ))}
                </div>
            </div>
        </div>
    );
}
