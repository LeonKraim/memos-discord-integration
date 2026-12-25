/**
 * Small pure helpers for the plugin UI (self-contained: the plugin folder is
 * copied into Vencord without the rest of the repo). Runtime behavior is
 * parity-tested against src/shared/{tags,notes,protocol}.ts.
 */
import { MAX_NOTE_BYTES, MAX_NOTE_CHARS, type Note } from "./types";

import { MEMOS_EMOJI_MAX_UNITS, MEMOS_EMOJI_SEQUENCES, MEMOS_EMOJI_STARTERS } from "./memosEmojiTable";
import { expandTagHierarchy, markdownTagExclusions } from "./tagMarkdown";

export interface NoteLike {
    id: string;
    content: string;
    tags: string[];
    pinned: boolean;
    createdAt: string;
    updatedAt: string;
}

const encoder = new TextEncoder();

export function validateNoteText(raw: string): { ok: true; value: string } | { ok: false; error: string } {
    const value = raw.replace(/\u0000/g, "").trim();
    if (value.length === 0) return { ok: false, error: "Note cannot be empty" };
    if (value.length > MAX_NOTE_CHARS) {
        return { ok: false, error: `Note is too long (${value.length}/${MAX_NOTE_CHARS} characters)` };
    }
    const bytes = encoder.encode(value).length;
    if (bytes > MAX_NOTE_BYTES) {
        return { ok: false, error: `Note is too large (${bytes}/${MAX_NOTE_BYTES} bytes)` };
    }
    return { ok: true, value };
}

/** Oldest first, id tiebreak. */
export function sortNotes<T extends NoteLike>(notes: readonly T[]): T[] {
    return [...notes].sort((a, b) => {
        const ta = Date.parse(a.createdAt) || 0;
        const tb = Date.parse(b.createdAt) || 0;
        if (ta !== tb) return ta - tb;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
}

export function filterNotes<T extends NoteLike>(notes: readonly T[], opts: { query?: string; tag?: string }): T[] {
    const q = (opts.query ?? "").trim().toLowerCase();
    const tag = (opts.tag ?? "").trim().toLowerCase();
    return notes.filter(n => {
        if (tag && !n.tags.some(t => t.toLowerCase() === tag)) return false;
        if (q && !n.content.toLowerCase().includes(q)) return false;
        return true;
    });
}

export function collectTags(notes: readonly NoteLike[]): string[] {
    const set = new Set<string>();
    for (const n of notes) for (const t of n.tags) set.add(t);
    return [...set].sort((a, b) => a.localeCompare(b));
}

const MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
];

/** Discord-style message timestamp: "Today at 9:05 PM", "Yesterday at …", or "12/31/2025 11:59 PM". */
export function formatTime(iso: string, now: Date = new Date()): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const h24 = d.getHours();
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    const mm = String(d.getMinutes()).padStart(2, "0");
    const time = `${h12}:${mm} ${h24 < 12 ? "AM" : "PM"}`;
    const dayStart = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const days = Math.round((dayStart(now) - dayStart(d)) / 86_400_000);
    if (days === 0) return `Today at ${time}`;
    if (days === 1) return `Yesterday at ${time}`;
    return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()} ${time}`;
}

/** Discord's message header timestamp (visible text): "24/12/2026 20:44". */
export function formatDiscordTimestamp(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const p = (n: number) => String(n).padStart(2, "0");
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Discord's compact hover timestamp for grouped messages: "20:44". */
export function formatCompactTime(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const p = (n: number) => String(n).padStart(2, "0");
    return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Discord-style date divider label: "24 December 2026". */
export function formatDateDivider(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** True when the note has been edited after creation (tolerance for clock jitter). */
export function wasEdited(note: Pick<Note, "createdAt" | "updatedAt">): boolean {
    const c = Date.parse(note.createdAt);
    const u = Date.parse(note.updatedAt);
    return Number.isFinite(c) && Number.isFinite(u) && u - c > 1500;
}

export function randomNoteId(random: () => number = Math.random): string {
    const hex = "0123456789abcdef";
    let out = "";
    for (let i = 0; i < 36; i++) {
        if (i === 8 || i === 13 || i === 18 || i === 23) { out += "-"; continue; }
        if (i === 14) { out += "4"; continue; }
        if (i === 19) { out += hex[8 + Math.floor(random() * 4)]; continue; }
        out += hex[Math.floor(random() * 16)];
    }
    return out;
}

// --- #tag extraction (mirrors src/shared/tags.ts and Memos 26.11.3) ---

const NON_XID_CONTINUE = new Set([
    0x037a, 0x309b, 0x309c,
    0xfc5e, 0xfc5f, 0xfc60, 0xfc61, 0xfc62, 0xfc63,
    0xfdfa, 0xfdfb, 0xfe70, 0xfe72, 0xfe74, 0xfe76, 0xfe78, 0xfe7a, 0xfe7c, 0xfe7e,
]);

// JS's \p{M} includes these enclosing marks that Memos' combining-mark table
// (Unicode 17, generated from Mn/Mc) does not treat as combining marks.
const NON_COMBINING_MARKS = new Set([
    0x0488, 0x0489, 0x1abe,
    0x20dd, 0x20de, 0x20df, 0x20e0, 0x20e2, 0x20e3, 0x20e4,
    0xa670, 0xa671, 0xa672,
]);

const ID_CONTINUE = /^\p{ID_Continue}$/u;
const COMBINING_MARK = /^\p{M}$/u;
const DEFAULT_IGNORABLE = /^\p{Default_Ignorable_Code_Point}$/u;

function isXidContinue(cp: string): boolean {
    const code = cp.codePointAt(0)!;
    return !NON_XID_CONTINUE.has(code) && ID_CONTINUE.test(cp);
}

function isCombiningMark(cp: string): boolean {
    const code = cp.codePointAt(0)!;
    return !NON_COMBINING_MARKS.has(code) && COMBINING_MARK.test(cp);
}

function isDefaultIgnorable(cp: string): boolean {
    return DEFAULT_IGNORABLE.test(cp);
}

// Fully-qualified emoji sequences as recognized by Memos' emoji 17 table
// (the exact 3,944-entry table in ./memosEmojiTable.ts). Longest-prefix
// match, mirroring Go's matchFullyQualifiedEmoji; bare text-presentation
// symbols, non-VS16 keycaps and mismatched-modifier ZWJ chains are
// intentionally not emoji.
function matchEmojiAt(src: string, pos: number): number {
    if (pos >= src.length) return 0;
    if (!MEMOS_EMOJI_STARTERS.has(src.codePointAt(pos)!)) return 0;
    let end = pos;
    let match = 0;
    while (end < src.length && end - pos < MEMOS_EMOJI_MAX_UNITS) {
        const cp = src.codePointAt(end)!;
        end += cp > 0xffff ? 2 : 1;
        if (MEMOS_EMOJI_SEQUENCES.has(src.slice(pos, end))) match = end - pos;
    }
    return match;
}

// Common HTML5 named character references. Memos stops a tag where a valid
// character reference starts; an unknown `&name;` stays part of the tag.
const NAMED_ENTITIES = new Set([
    "amp", "lt", "gt", "quot", "apos", "nbsp", "ensp", "emsp", "thinsp",
    "copy", "reg", "trade", "hellip", "mdash", "ndash", "lsquo", "rsquo",
    "ldquo", "rdquo", "laquo", "raquo", "lsaquo", "rsaquo", "sbquo", "bdquo",
    "times", "divide", "plusmn", "minus", "deg", "micro", "para", "sect",
    "middot", "bull", "dagger", "Dagger", "permil", "prime", "Prime",
    "larr", "rarr", "uarr", "darr", "harr", "crarr", "lArr", "rArr", "uArr",
    "dArr", "hArr", "forall", "part", "exist", "empty", "nabla", "isin",
    "notin", "ni", "prod", "sum", "lowast", "radic", "prop", "infin", "ang",
    "and", "or", "cap", "cup", "int", "there4", "sim", "cong", "asymp", "ne",
    "equiv", "le", "ge", "sub", "sup", "nsub", "sube", "supe", "oplus",
    "otimes", "perp", "sdot", "lceil", "rceil", "lfloor", "rfloor", "loz",
    "spades", "clubs", "hearts", "diams", "zwnj", "zwj", "lrm", "rlm",
    "cent", "pound", "curren", "yen", "brvbar", "uml", "ordf", "ordm",
    "not", "shy", "macr", "acute", "cedil", "sup1", "sup2", "sup3", "frac14",
    "frac12", "frac34", "iquest", "iexcl", "Agrave", "Aacute", "Acirc",
    "Atilde", "Auml", "Aring", "AElig", "Ccedil", "Egrave", "Eacute", "Ecirc",
    "Euml", "Igrave", "Iacute", "Icirc", "Iuml", "ETH", "Ntilde", "Ograve",
    "Oacute", "Ocirc", "Otilde", "Ouml", "Oslash", "Ugrave", "Uacute", "Ucirc",
    "Uuml", "Yacute", "THORN", "szlig", "agrave", "aacute", "acirc", "atilde",
    "auml", "aring", "aelig", "ccedil", "egrave", "eacute", "ecirc", "euml",
    "igrave", "iacute", "icirc", "iuml", "eth", "ntilde", "ograve", "oacute",
    "ocirc", "otilde", "ouml", "oslash", "ugrave", "uacute", "ucirc", "uuml",
    "yacute", "thorn", "yuml", "alpha", "beta", "gamma", "delta", "epsilon",
    "zeta", "eta", "theta", "iota", "kappa", "lambda", "mu", "nu", "xi",
    "omicron", "pi", "rho", "sigma", "sigmaf", "tau", "upsilon", "phi", "chi",
    "psi", "omega", "Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta",
    "Eta", "Theta", "Iota", "Kappa", "Lambda", "Mu", "Nu", "Xi", "Omicron",
    "Pi", "Rho", "Sigma", "Tau", "Upsilon", "Phi", "Chi", "Psi", "Omega",
]);

const ASCII_PUNCT = /[!-/:-@[-`{-~]/;

function isAsciiAlphaNumeric(char: string): boolean {
    const code = char.charCodeAt(0);
    return (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function characterReferenceLength(src: string, pos: number): number {
    if (pos + 2 >= src.length || src[pos] !== "&") return 0;
    if (src[pos + 1] === "#") {
        let p = pos + 2;
        let maxDigits = 7;
        let hex = false;
        if (p < src.length && (src[p] === "x" || src[p] === "X")) {
            p++;
            maxDigits = 6;
            hex = true;
        }
        const start = p;
        while (p < src.length && p - start < maxDigits) {
            const code = src.charCodeAt(p);
            const digit = code >= 0x30 && code <= 0x39;
            const hexDigit = digit || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);
            if (hex ? !hexDigit : !digit) break;
            p++;
        }
        return p > start && src[p] === ";" ? p + 1 - pos : 0;
    }

    let p = pos + 1;
    while (p < src.length && p - pos <= 32 && isAsciiAlphaNumeric(src[p])) p++;
    if (p === pos + 1 || src[p] !== ";") return 0;
    return NAMED_ENTITIES.has(src.slice(pos + 1, p)) ? p + 1 - pos : 0;
}

function isSegmentStarter(cp: string): boolean {
    return cp === "-" || cp === "+" || cp === "&"
        || (isXidContinue(cp) && !isCombiningMark(cp) && !isDefaultIgnorable(cp));
}

function isSegmentContinuation(cp: string): boolean {
    return cp === "-" || cp === "+" || cp === "&"
        || (isXidContinue(cp) && !isDefaultIgnorable(cp));
}

function isApostropheJoiner(cp: string): boolean {
    return cp === "'" || cp === "’";
}

function startsNonCombiningXidContinuation(src: string, pos: number): boolean {
    if (pos >= src.length || matchEmojiAt(src, pos) > 0) return false;
    const cp = String.fromCodePoint(src.codePointAt(pos)!);
    return isXidContinue(cp) && !isCombiningMark(cp) && !isDefaultIgnorable(cp);
}

/** Scan one slash-separated segment of a tag starting at `start`. */
function scanTagSegment(src: string, start: number): { end: number; value: string } | null {
    let pos = start;
    let value = "";
    let previousWasXidContinuation = false;

    while (pos < src.length) {
        if (src[pos] === "&" && characterReferenceLength(src, pos) > 0) return null;
        const emojiLength = matchEmojiAt(src, pos);
        if (emojiLength > 0) {
            value += src.slice(pos, pos + emojiLength);
            pos += emojiLength;
            previousWasXidContinuation = false;
            break;
        }
        const cp = String.fromCodePoint(src.codePointAt(pos)!);
        if (isDefaultIgnorable(cp)) {
            pos += cp.length;
            continue;
        }
        if (isXidContinue(cp) && isCombiningMark(cp)) {
            pos += cp.length;
            continue;
        }
        if (isSegmentStarter(cp)) {
            value += cp;
            pos += cp.length;
            previousWasXidContinuation = isXidContinue(cp) && !isDefaultIgnorable(cp);
            break;
        }
        return null;
    }

    if (value.length === 0) return null;

    while (pos < src.length) {
        if (src[pos] === "&" && characterReferenceLength(src, pos) > 0) break;
        const emojiLength = matchEmojiAt(src, pos);
        if (emojiLength > 0) {
            value += src.slice(pos, pos + emojiLength);
            pos += emojiLength;
            previousWasXidContinuation = false;
            continue;
        }
        const cp = String.fromCodePoint(src.codePointAt(pos)!);
        if (isDefaultIgnorable(cp)) {
            pos += cp.length;
            previousWasXidContinuation = false;
            continue;
        }
        if (isApostropheJoiner(cp) && previousWasXidContinuation && startsNonCombiningXidContinuation(src, pos + cp.length)) {
            value += cp;
            pos += cp.length;
            previousWasXidContinuation = false;
            continue;
        }
        if (isSegmentContinuation(cp)) {
            value += cp;
            pos += cp.length;
            previousWasXidContinuation = isXidContinue(cp) && !isDefaultIgnorable(cp);
            continue;
        }
        break;
    }

    return { end: pos, value };
}

/** Scan a tag identifier (one or more `/`-joined segments) starting at `start`. */
function scanTagIdentifier(src: string, start: number): { end: number; value: string } | null {
    const first = scanTagSegment(src, start);
    if (!first) return null;
    let end = first.end;
    let value = first.value;
    while (end < src.length && src[end] === "/") {
        const next = scanTagSegment(src, end + 1);
        if (!next) break;
        value += "/" + next.value;
        end = next.end;
    }
    return { end, value };
}

function isEscapedAt(src: string, pos: number): boolean {
    let count = 0;
    for (let i = pos - 1; i >= 0 && src[i] === "\\"; i--) count++;
    return count % 2 === 1;
}

/** Scan one `#tag` starting at `pos`; returns its value and exclusive end offset. */
function scanTagAt(src: string, pos: number): { tag: string; end: number } | null {
    if (src[pos] !== "#" || isEscapedAt(src, pos)) return null;
    // A `#` inside a numeric character reference (e.g. `&#35;`) is not a tag.
    if (pos > 0 && src[pos - 1] === "&" && characterReferenceLength(src, pos - 1) > 0) return null;
    const hit = scanTagIdentifier(src, pos + 1);
    if (!hit) return null;
    return { tag: hit.value, end: hit.end };
}

/** Replace markdown regions Memos never extracts tags from with spaces. */
function maskNonTagRegions(content: string): string {
    const exclusions = markdownTagExclusions(content);
    if (exclusions.length === 0) return content;
    const chars = content.split("");
    for (const range of exclusions) {
        for (let i = range.start; i < range.end && i < chars.length; i++) {
            if (chars[i] !== "\n") chars[i] = " ";
        }
    }
    return chars.join("");
}

export function extractTags(content: string): string[] {
    const src = maskNonTagRegions(content);
    const tags: string[] = [];
    const seen = new Set<string>();
    for (let pos = 0; pos < src.length;) {
        const emojiLength = matchEmojiAt(src, pos);
        if (emojiLength > 0) {
            pos += emojiLength;
            continue;
        }
        const referenceLength = characterReferenceLength(src, pos);
        if (referenceLength > 0) {
            pos += referenceLength;
            continue;
        }
        if (src[pos] === "\\" && pos + 1 < src.length && ASCII_PUNCT.test(src[pos + 1])) {
            pos += 2;
            continue;
        }
        if (src[pos] !== "#") {
            const cp = String.fromCodePoint(src.codePointAt(pos)!);
            pos += cp.length;
            continue;
        }
        const hit = scanTagIdentifier(src, pos + 1);
        if (!hit) {
            pos++;
            continue;
        }
        if (hit.value.length > 0) {
            for (const tag of expandTagHierarchy([hit.value])) {
                if (!seen.has(tag)) {
                    seen.add(tag);
                    tags.push(tag);
                }
            }
        }
        pos = hit.end;
    }
    return tags;
}

interface TextRange { start: number; end: number; }
interface TagToken { start: number; end: number; tag: string; }

function collectTagTokens(content: string, ranges: readonly TextRange[]): TagToken[] {
    const tokens: TagToken[] = [];
    let pos = 0;
    const scan = (from: number, to: number) => {
        for (let i = from; i < to;) {
            if (content[i] === "#") {
                const hit = scanTagAt(content, i);
                if (hit && hit.end <= to) {
                    tokens.push({ start: i, end: hit.end, tag: hit.tag });
                    i = hit.end;
                    continue;
                }
            }
            i++;
        }
    };
    for (const r of ranges) {
        if (r.start > pos) scan(pos, r.start);
        pos = Math.max(pos, r.end);
    }
    if (pos < content.length) scan(pos, content.length);
    return tokens;
}

function longestWantedAncestor(tag: string, wanted: Set<string>): string | null {
    let sep = tag.lastIndexOf("/");
    while (sep > 0) {
        const parent = tag.slice(0, sep);
        if (wanted.has(parent)) return parent;
        sep = tag.lastIndexOf("/", sep - 1);
    }
    return null;
}

/**
 * Rewrite a note's content so its `#tags` match `nextTags`: kept tags stay in
 * place, removed tokens are deleted (or shortened to a kept ancestor tag),
 * and genuinely missing tags are appended. Regions that Memos' markdown
 * parser excludes from tag extraction (code, math, HTML, links, reference
 * definitions, raw URLs) are never touched.
 */
export function rewriteTags(content: string, nextTags: readonly string[]): string {
    // Hierarchical tags always imply their parents on the Memos server.
    const wanted = new Set(expandTagHierarchy(nextTags));
    const ranges = markdownTagExclusions(content);
    const tokens = collectTagTokens(content, ranges);

    const actions = new Map<number, { end: number; replacement: string | null }>();
    const provided = new Set<string>();
    for (const tok of tokens) {
        if (wanted.has(tok.tag)) {
            for (const t of expandTagHierarchy([tok.tag])) provided.add(t);
        }
    }
    for (const tok of tokens) {
        if (wanted.has(tok.tag)) continue;
        const ancestor = longestWantedAncestor(tok.tag, wanted);
        if (ancestor && !provided.has(ancestor)) {
            actions.set(tok.start, { end: tok.end, replacement: `#${ancestor}` });
            for (const t of expandTagHierarchy([ancestor])) provided.add(t);
        } else {
            actions.set(tok.start, { end: tok.end, replacement: null });
        }
    }

    let out = "";
    let pos = 0;
    const applyRange = (from: number, to: number) => {
        for (let i = from; i < to;) {
            const action = actions.get(i);
            if (action) {
                if (action.replacement !== null) {
                    out += action.replacement;
                } else {
                    // Remove the tag token and tidy one adjacent space so
                    // removing a tag never leaves a doubled/trailing space.
                    let next = action.end;
                    const prev = out.length > 0 ? out[out.length - 1] : "";
                    const after = content[next];
                    if (prev === " ") {
                        if (after === " ") next++;
                        else if (after === undefined || after === "\n" || after === "\r") out = out.slice(0, -1);
                    } else if (out.length === 0 && after === " ") {
                        next++;
                    }
                    i = next;
                }
                i = Math.max(i, action.end);
                continue;
            }
            out += content[i];
            i++;
        }
    };
    for (const r of ranges) {
        applyRange(pos, r.start);
        out += content.slice(r.start, r.end);
        pos = r.end;
    }
    applyRange(pos, content.length);

    const present = new Set(extractTags(out));
    for (const tag of nextTags) {
        if (present.has(tag)) continue;
        out = appendTagSafely(out, tag, present);
        for (const t of expandTagHierarchy([tag])) present.add(t);
    }
    return out;
}

/**
 * Append `#tag` where Memos will actually parse it as a tag without changing
 * how existing text parses (e.g. never turn a reference definition line into
 * plain text, and never land inside an unclosed code fence).
 */
function appendTagSafely(content: string, tag: string, before: Set<string>): string {
    const allowed = new Set(before);
    for (const t of expandTagHierarchy([tag])) allowed.add(t);
    const valid = (candidate: string): boolean => {
        const got = extractTags(candidate);
        return got.every(t => allowed.has(t)) && [...allowed].every(t => got.includes(t));
    };
    const trimmed = content.replace(/[ \t]+$/, "");
    const inline = trimmed.length > 0 ? `${trimmed} #${tag}` : `#${tag}`;
    if (valid(inline)) return inline;
    const block = content.length > 0 ? `${content}\n\n#${tag}` : `#${tag}`;
    if (valid(block)) return block;
    const prepended = content.length > 0 ? `#${tag}\n\n${content}` : `#${tag}`;
    return prepended;
}

/** Raw tag tokens from an input such as "#work, ideas" (leading hashes stripped). */
export function tagInputTokens(raw: string): string[] {
    const out: string[] = [];
    for (const token of raw.split(/[\s,]+/)) {
        const cleaned = token.replace(/^#+/, "");
        if (cleaned) out.push(cleaned);
    }
    return out;
}

/** Add a tag to the tag input, or remove it when already present. */
export function toggleTagInput(raw: string, tag: string): string {
    const tokens = raw.split(/[\s,]+/).filter(Boolean);
    const has = tokens.some(token => token.replace(/^#+/, "") === tag);
    if (has) return tokens.filter(token => token.replace(/^#+/, "") !== tag).join(" ");
    const trimmed = raw.replace(/[\s,]+$/, "");
    return trimmed.length > 0 ? `${trimmed} #${tag}` : `#${tag}`;
}

/** Add `#tag` to note/composer text, or remove it (keeping code spans, URLs and other tags). */
export function toggleTagInText(content: string, tag: string): string {
    const tags = extractTags(content);
    if (!tags.includes(tag)) {
        return appendTagSafely(content, tag, new Set(tags));
    }
    // Memos hierarchy tags: removing a parent requires removing descendant
    // tokens too, since `#parent/child` always implies `#parent`.
    const remaining = tags.filter(t => t !== tag && !t.startsWith(tag + "/"));
    return rewriteTags(content, remaining).replace(/^[ \t]+|[ \t]+$/g, "");
}

/** Parse the tag input ("work, ideas" or "#work #ideas") into validated tag names. */
export function parseTagsInput(raw: string): { ok: true; tags: string[] } | { ok: false; error: string } {
    const tags: string[] = [];
    const seen = new Set<string>();
    for (const token of raw.split(/[\s,]+/)) {
        if (!token) continue;
        const cleaned = token.replace(/^#+/, "");
        if (!cleaned) continue;
        const probe = `#${cleaned}`;
        const hit = scanTagAt(probe, 0);
        if (!hit || hit.end !== probe.length || hit.tag !== cleaned) {
            return { ok: false, error: `Invalid tag “${token}”. Use letters, numbers, spaces or commas between tags.` };
        }
        if (!seen.has(cleaned)) {
            seen.add(cleaned);
            tags.push(cleaned);
        }
    }
    return { ok: true, tags };
}

export function applyLocalEdit<T extends Note>(note: T, patch: { content?: string; pinned?: boolean }, now: string): T {
    const content = patch.content !== undefined ? patch.content : note.content;
    return {
        ...note,
        content,
        pinned: patch.pinned !== undefined ? patch.pinned : note.pinned,
        tags: patch.content !== undefined ? extractTags(content) : note.tags,
        updatedAt: now,
        syncState: "pending",
        error: undefined,
    };
}

export function humanMinutes(minutes: number): string {
    if (!Number.isFinite(minutes) || minutes <= 0) return "";
    if (minutes < 60) return `${minutes} min`;
    const h = minutes / 60;
    const rounded = Math.round(h * 10) / 10;
    return `${rounded % 1 === 0 ? rounded.toFixed(0) : rounded} h`;
}
