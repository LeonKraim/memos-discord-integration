/**
 * Client-side #tag extraction mirroring Memos 26.11.3's server tag grammar.
 *
 * Memos parses tags server-side with its Unicode 17 XID + fully-qualified
 * emoji parser and returns them in `memo.tags`; that list is authoritative once
 * a note is synced. This helper is used for optimistic/pending notes and for
 * matching what the server will tag (hierarchical `#a/b` tags, emoji tags,
 * long tags, HTML character-reference boundaries).
 */

import { MEMOS_EMOJI_MAX_UNITS, MEMOS_EMOJI_SEQUENCES, MEMOS_EMOJI_STARTERS } from "./memosEmojiTable.ts";
import { expandTagHierarchy, markdownTagExclusions } from "./tagMarkdown.ts";

// JS's \p{ID_Continue} is Unicode 17 ID_Continue, which differs from Memos'
// Unicode 17 XID_Continue table on these 19 compatibility characters.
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
export function maskNonTagRegions(content: string): string {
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

export function formatTag(tag: string): string {
    return `#${tag}`;
}
