import { useMemo, useState } from "@webpack/common";

export interface EmojiEntry {
    char: string;
    name: string;
    keywords?: string;
}

export interface EmojiCategory {
    id: string;
    label: string;
    icon: string;
    emojis: EmojiEntry[];
}

export const EMOJI_CATEGORIES: EmojiCategory[] = [
    {
        id: "smileys",
        label: "Smileys & People",
        icon: "😀",
        emojis: [
            { char: "😀", name: "grinning face", keywords: "smile happy" },
            { char: "😃", name: "grinning face with big eyes", keywords: "smile happy" },
            { char: "😄", name: "grinning face with smiling eyes", keywords: "smile happy" },
            { char: "😁", name: "beaming face", keywords: "grin smile" },
            { char: "😂", name: "face with tears of joy", keywords: "laugh lol funny" },
            { char: "🤣", name: "rolling on the floor laughing", keywords: "lol rofl" },
            { char: "😊", name: "smiling face with smiling eyes", keywords: "blush happy" },
            { char: "😇", name: "smiling face with halo", keywords: "angel innocent" },
            { char: "🙂", name: "slightly smiling face", keywords: "smile" },
            { char: "😉", name: "winking face", keywords: "wink" },
            { char: "😍", name: "smiling face with heart-eyes", keywords: "love crush" },
            { char: "🥰", name: "smiling face with hearts", keywords: "love adore" },
            { char: "😘", name: "face blowing a kiss", keywords: "kiss love" },
            { char: "😋", name: "face savoring food", keywords: "yum tasty" },
            { char: "😜", name: "winking face with tongue", keywords: "silly joke" },
            { char: "🤔", name: "thinking face", keywords: "hmm think" },
            { char: "🤨", name: "face with raised eyebrow", keywords: "suspicious" },
            { char: "😐", name: "neutral face", keywords: "meh" },
            { char: "😴", name: "sleeping face", keywords: "sleep tired" },
            { char: "😎", name: "smiling face with sunglasses", keywords: "cool" },
            { char: "🥳", name: "partying face", keywords: "party celebrate" },
            { char: "😢", name: "crying face", keywords: "sad tear" },
            { char: "😭", name: "loudly crying face", keywords: "sad sob" },
            { char: "😡", name: "pouting face", keywords: "angry mad" },
            { char: "😱", name: "face screaming in fear", keywords: "shock scared" },
            { char: "🤯", name: "exploding head", keywords: "mind blown" },
            { char: "😅", name: "grinning face with sweat", keywords: "phew nervous" },
            { char: "🙃", name: "upside-down face", keywords: "silly irony" },
        ],
    },
    {
        id: "gestures",
        label: "Gestures",
        icon: "👍",
        emojis: [
            { char: "👍", name: "thumbs up", keywords: "yes ok approve like" },
            { char: "👎", name: "thumbs down", keywords: "no dislike" },
            { char: "👌", name: "OK hand", keywords: "ok perfect" },
            { char: "✌️", name: "victory hand", keywords: "peace" },
            { char: "🤞", name: "crossed fingers", keywords: "luck hope" },
            { char: "🤝", name: "handshake", keywords: "deal agree" },
            { char: "👏", name: "clapping hands", keywords: "applause bravo" },
            { char: "🙌", name: "raising hands", keywords: "hooray celebrate" },
            { char: "🙏", name: "folded hands", keywords: "please thanks pray" },
            { char: "💪", name: "flexed biceps", keywords: "strong muscle" },
            { char: "👋", name: "waving hand", keywords: "hello hi bye" },
            { char: "🤙", name: "call me hand", keywords: "shaka" },
        ],
    },
    {
        id: "hearts",
        label: "Hearts & Symbols",
        icon: "❤️",
        emojis: [
            { char: "❤️", name: "red heart", keywords: "love" },
            { char: "🧡", name: "orange heart", keywords: "love" },
            { char: "💛", name: "yellow heart", keywords: "love" },
            { char: "💚", name: "green heart", keywords: "love" },
            { char: "💙", name: "blue heart", keywords: "love" },
            { char: "💜", name: "purple heart", keywords: "love" },
            { char: "🖤", name: "black heart", keywords: "love dark" },
            { char: "💔", name: "broken heart", keywords: "sad breakup" },
            { char: "💯", name: "hundred points", keywords: "100 perfect score" },
            { char: "✨", name: "sparkles", keywords: "shine magic" },
            { char: "🔥", name: "fire", keywords: "hot lit" },
            { char: "⭐", name: "star", keywords: "favorite" },
            { char: "🎉", name: "party popper", keywords: "celebrate tada" },
            { char: "✅", name: "check mark button", keywords: "done yes" },
            { char: "❌", name: "cross mark", keywords: "no wrong" },
            { char: "⚠️", name: "warning", keywords: "caution alert" },
            { char: "❓", name: "question mark", keywords: "question" },
            { char: "❗", name: "exclamation mark", keywords: "important" },
        ],
    },
    {
        id: "animals",
        label: "Animals & Nature",
        icon: "🐻",
        emojis: [
            { char: "🐶", name: "dog face", keywords: "puppy pet" },
            { char: "🐱", name: "cat face", keywords: "kitten pet" },
            { char: "🐭", name: "mouse face", keywords: "animal" },
            { char: "🐹", name: "hamster", keywords: "pet" },
            { char: "🐰", name: "rabbit face", keywords: "bunny" },
            { char: "🦊", name: "fox", keywords: "animal" },
            { char: "🐻", name: "bear", keywords: "animal" },
            { char: "🐼", name: "panda", keywords: "animal" },
            { char: "🦁", name: "lion", keywords: "king animal" },
            { char: "🐸", name: "frog", keywords: "animal" },
            { char: "🐵", name: "monkey face", keywords: "animal" },
            { char: "🐔", name: "chicken", keywords: "bird" },
            { char: "🦄", name: "unicorn", keywords: "magic" },
            { char: "🐙", name: "octopus", keywords: "sea" },
            { char: "🌸", name: "cherry blossom", keywords: "flower spring" },
            { char: "🌻", name: "sunflower", keywords: "flower" },
            { char: "🌈", name: "rainbow", keywords: "pride weather" },
            { char: "🌙", name: "crescent moon", keywords: "night" },
        ],
    },
    {
        id: "food",
        label: "Food & Drink",
        icon: "🍕",
        emojis: [
            { char: "🍕", name: "pizza", keywords: "food slice" },
            { char: "🍔", name: "hamburger", keywords: "burger food" },
            { char: "🍟", name: "french fries", keywords: "food" },
            { char: "🌮", name: "taco", keywords: "food" },
            { char: "🍣", name: "sushi", keywords: "food" },
            { char: "🍜", name: "steaming bowl", keywords: "ramen noodles" },
            { char: "🍩", name: "doughnut", keywords: "donut sweet" },
            { char: "🍪", name: "cookie", keywords: "sweet" },
            { char: "🎂", name: "birthday cake", keywords: "party" },
            { char: "☕", name: "hot beverage", keywords: "coffee tea" },
            { char: "🍺", name: "beer mug", keywords: "drink" },
            { char: "🍷", name: "wine glass", keywords: "drink" },
            { char: "🍎", name: "red apple", keywords: "fruit" },
            { char: "🍋", name: "lemon", keywords: "fruit" },
            { char: "🍉", name: "watermelon", keywords: "fruit" },
            { char: "🍓", name: "strawberry", keywords: "fruit" },
        ],
    },
    {
        id: "activities",
        label: "Activities & Travel",
        icon: "⚽",
        emojis: [
            { char: "⚽", name: "soccer ball", keywords: "football sport" },
            { char: "🏀", name: "basketball", keywords: "sport" },
            { char: "🎮", name: "video game", keywords: "gaming controller" },
            { char: "🎲", name: "game die", keywords: "dice" },
            { char: "🎵", name: "musical note", keywords: "music" },
            { char: "🎨", name: "artist palette", keywords: "art paint" },
            { char: "📷", name: "camera", keywords: "photo" },
            { char: "🚀", name: "rocket", keywords: "launch space" },
            { char: "✈️", name: "airplane", keywords: "travel flight" },
            { char: "🚗", name: "automobile", keywords: "car" },
            { char: "🏠", name: "house", keywords: "home" },
            { char: "🏆", name: "trophy", keywords: "win award" },
            { char: "🎯", name: "direct hit", keywords: "target bullseye" },
            { char: "💡", name: "light bulb", keywords: "idea" },
            { char: "📌", name: "pushpin", keywords: "pin" },
            { char: "📎", name: "paperclip", keywords: "attach" },
        ],
    },
];

export interface EmojiPickerProps {
    onPick: (emoji: string) => void;
    onClose: () => void;
}

export default function EmojiPicker({ onPick, onClose }: EmojiPickerProps) {
    const [query, setQuery] = useState("");
    const [categoryId, setCategoryId] = useState(EMOJI_CATEGORIES[0].id);
    const search = query.trim().toLowerCase();

    const results = useMemo(() => {
        if (!search) return null;
        const out: EmojiEntry[] = [];
        const seen = new Set<string>();
        for (const cat of EMOJI_CATEGORIES) {
            for (const e of cat.emojis) {
                const hay = `${e.name} ${e.keywords ?? ""} ${e.char}`.toLowerCase();
                if (hay.includes(search) && !seen.has(e.char)) {
                    seen.add(e.char);
                    out.push(e);
                }
            }
        }
        return out;
    }, [search]);

    const activeCategory = EMOJI_CATEGORIES.find(c => c.id === categoryId) ?? EMOJI_CATEGORIES[0];
    const shown = results ?? activeCategory.emojis;

    return (
        <div className="mn-picker-panel mn-emoji-picker" role="dialog" aria-label="Emoji picker">
            <div className="mn-picker-head">
                <input
                    className="mn-picker-search"
                    type="search"
                    aria-label="Search emoji"
                    placeholder="Search emoji"
                    value={query}
                    autoFocus
                    onChange={e => setQuery(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === "Escape") {
                            e.preventDefault();
                            e.stopPropagation();
                            onClose();
                        }
                    }}
                />
            </div>
            <div className="mn-emoji-tabs" role="tablist" aria-label="Emoji categories">
                {EMOJI_CATEGORIES.map(cat => (
                    <button
                        key={cat.id}
                        type="button"
                        role="tab"
                        aria-selected={!search && cat.id === activeCategory.id}
                        aria-label={cat.label}
                        title={cat.label}
                        className={`mn-emoji-tab${!search && cat.id === activeCategory.id ? " mn-emoji-tab-active" : ""}`}
                        onClick={() => {
                            setQuery("");
                            setCategoryId(cat.id);
                        }}
                    >
                        {cat.icon}
                    </button>
                ))}
            </div>
            <div className="mn-picker-body">
                {shown.length === 0 ? (
                    <div className="mn-picker-state">No emoji found</div>
                ) : (
                    <div className="mn-emoji-grid" role="group" aria-label={search ? "Emoji results" : activeCategory.label}>
                        {shown.map(e => (
                            <button
                                key={`${e.char}-${e.name}`}
                                type="button"
                                className="mn-emoji-btn"
                                aria-label={e.name}
                                title={e.name}
                                onClick={() => onPick(e.char)}
                            >
                                {e.char}
                            </button>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
