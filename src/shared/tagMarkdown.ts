/**
 * Markdown region analysis mirroring Memos 26.11.3's tag extraction pipeline.
 *
 * Memos extracts tags from goldmark AST literal Text nodes only. Code spans,
 * fenced/indented code, math, raw HTML, links/images, autolinks and reference
 * definitions are not literal text (or contain Link ancestors), so tags inside
 * them never reach Memos' tag parser. This module returns the source ranges
 * that must be ignored so client-side extraction and rewriting agree with the
 * server's `memo.tags` (including `/`-hierarchy parent tags).
 */

export interface TagExclusion {
    start: number;
    end: number;
}

/** Expand `a/b/c` into Memos' hierarchy tags: a, a/b, a/b/c (order preserved, deduped). */
export function expandTagHierarchy(tags: readonly string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const tag of tags) {
        let offset = 0;
        while (true) {
            const sep = tag.indexOf("/", offset);
            if (sep < 0) break;
            const parent = tag.slice(0, sep);
            if (!seen.has(parent)) {
                seen.add(parent);
                out.push(parent);
            }
            offset = sep + 1;
        }
        if (!seen.has(tag)) {
            seen.add(tag);
            out.push(tag);
        }
    }
    return out;
}

interface Line {
    text: string;
    idx: number[];
    rawStart: number;
    rawEnd: number;
    endNoNl: number;
}

interface Definition {
    label: string;
}

const ASCII_PUNCT = /^[!-/:-@[-`{-~]$/;
const SPACE_RE = /^[ \t]*$/;
const BLOCK_TAGS = new Set([
    "address", "article", "aside", "base", "basefont", "blockquote", "body", "caption", "center", "col", "colgroup",
    "dd", "details", "dialog", "dir", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form", "frame",
    "frameset", "h1", "h2", "h3", "h4", "h5", "h6", "head", "header", "hr", "html", "iframe", "legend", "li", "link",
    "main", "menu", "menuitem", "meta", "nav", "noframes", "ol", "optgroup", "option", "p", "param", "search", "section",
    "summary", "table", "tbody", "td", "tfoot", "th", "thead", "title", "tr", "track", "ul",
]);

function isAsciiPunct(ch: string): boolean {
    return ASCII_PUNCT.test(ch);
}

function isBlank(text: string): boolean {
    return SPACE_RE.test(text);
}

function unicodeSpace(cp: number): boolean {
    if (cp === 0x09 || cp === 0x0a || cp === 0x0b || cp === 0x0c || cp === 0x0d || cp === 0x20 || cp === 0xa0) return true;
    return /\p{Z}/u.test(String.fromCodePoint(cp));
}

function isUnicodeSpaceChar(ch: string, pos: number): boolean {
    const cp = ch.codePointAt(pos);
    return cp !== undefined && unicodeSpace(cp);
}

function indentWidth(text: string): { width: number; pos: number } {
    let width = 0;
    let i = 0;
    while (i < text.length) {
        const c = text[i];
        if (c === " ") {
            width++;
            i++;
        } else if (c === "\t") {
            width += 4 - (width % 4);
            i++;
        } else break;
    }
    return { width, pos: i };
}

function spaceWidth(text: string): number {
    let width = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === " ") width++;
        else if (c === "\t") width += 4 - (width % 4);
        else break;
    }
    return width;
}

function consumeColumns(text: string, columns: number): number {
    let width = 0;
    let i = 0;
    while (i < text.length && width < columns) {
        const c = text[i];
        if (c === " ") {
            width++;
            i++;
        } else if (c === "\t") {
            width += 4 - (width % 4);
            i++;
        } else break;
    }
    return i;
}

function sliceLine(line: Line, from: number, to = line.text.length): Line {
    return {
        text: line.text.slice(from, to),
        idx: line.idx.slice(from, to),
        rawStart: line.rawStart,
        rawEnd: line.rawEnd,
        endNoNl: line.endNoNl,
    };
}

function blockquoteStart(line: Line): number | null {
    const { width, pos } = indentWidth(line.text);
    if (width > 3 || line.text[pos] !== ">") return null;
    let p = pos + 1;
    if (p < line.text.length && (line.text[p] === " " || line.text[p] === "\t")) p++;
    return p;
}

interface ListMarker {
    markerEnd: number;
    contentStart: number;
    w: number;
    ordered: boolean;
    start: number;
    blankItem: boolean;
}

function parseListMarker(text: string): ListMarker | null {
    let i = 0;
    while (i < text.length && text[i] === " ") i++;
    if (i > 3 || i >= text.length) return null;
    let ordered = false;
    let start = 0;
    if (text[i] === "-" || text[i] === "+" || text[i] === "*") {
        i++;
    } else {
        const digitsStart = i;
        while (i < text.length && text[i] >= "0" && text[i] <= "9" && i - digitsStart < 9) i++;
        if (i === digitsStart) return null;
        if (i >= text.length || (text[i] !== "." && text[i] !== ")")) return null;
        start = Number(text.slice(digitsStart, i));
        i++;
        ordered = true;
    }
    const markerEnd = i;
    if (i < text.length && text[i] !== " " && text[i] !== "\t") return null;
    const rest = text.slice(markerEnd);
    const blankItem = isBlank(rest);
    let spaces = 0;
    let contentStart: number;
    let offset: number;
    if (blankItem) {
        offset = 1;
        contentStart = text.length;
    } else {
        spaces = spaceWidth(rest);
        let count = 0;
        let width = 0;
        while (count < rest.length && width < spaces) {
            if (rest[count] === " ") { width++; count++; }
            else if (rest[count] === "\t") { width += 4 - (width % 4); count++; }
            else break;
        }
        offset = spaces > 4 ? 1 : spaces;
        contentStart = markerEnd + (spaces > 4 ? 1 : count);
    }
    return { markerEnd, contentStart, w: markerEnd + offset, ordered, start, blankItem };
}

function atxHeadingMatch(text: string): boolean {
    const { width, pos } = indentWidth(text);
    if (width > 3) return false;
    let p = pos;
    let count = 0;
    while (p < text.length && text[p] === "#" && count < 7) { p++; count++; }
    if (count < 1 || count > 6) return false;
    return p >= text.length || text[p] === " " || text[p] === "\t";
}

function fenceMatch(text: string): { char: string; length: number; info: string } | null {
    const { width, pos } = indentWidth(text);
    if (width > 3 || pos >= text.length) return null;
    const ch = text[pos];
    if (ch !== "`" && ch !== "~") return null;
    let p = pos;
    while (p < text.length && text[p] === ch) p++;
    const length = p - pos;
    if (length < 3) return null;
    const info = text.slice(p);
    if (ch === "`" && info.includes("`")) return null;
    return { char: ch, length, info };
}

function mathFenceMatch(text: string): { length: number } | null {
    const { width, pos } = indentWidth(text);
    if (width > 3 || pos >= text.length || text[pos] !== "$") return null;
    let p = pos;
    while (p < text.length && text[p] === "$") p++;
    const length = p - pos;
    if (length < 2) return null;
    if (text.slice(p).includes("$")) return null;
    return { length };
}

function thematicBreak(text: string): boolean {
    const { width, pos } = indentWidth(text);
    if (width > 3 || pos >= text.length) return false;
    const ch = text[pos];
    if (ch !== "*" && ch !== "-" && ch !== "_") return false;
    let count = 0;
    for (let i = pos; i < text.length; i++) {
        const c = text[i];
        if (c === ch) count++;
        else if (c !== " " && c !== "\t") return false;
    }
    return count >= 3;
}

function setextUnderline(text: string): boolean {
    const { width, pos } = indentWidth(text);
    if (width > 3 || pos >= text.length) return false;
    const ch = text[pos];
    if (ch !== "=" && ch !== "-") return false;
    let p = pos;
    while (p < text.length && text[p] === ch) p++;
    return isBlank(text.slice(p));
}

const TYPE1_OPEN = /^[ ]{0,3}<(script|pre|style|textarea)(?:\s.*|>.*|\/>.*|)$/i;
const TYPE1_CLOSE = /<\/(?:script|pre|style|textarea)>/i;
const TYPE2_OPEN = /^[ ]{0,3}<!--/;
const TYPE3_OPEN = /^[ ]{0,3}<\?/;
const TYPE4_OPEN = /^[ ]{0,3}<![A-Z]+.*$/;
const TYPE5_OPEN = /^[ ]{0,3}<!\[CDATA\[/;
const TYPE6_LOOSE = /^[ ]{0,3}<(?:\/[ ]*)?([a-zA-Z]+[a-zA-Z0-9-]*)(?:[ ].*|>.*|\/>.*|)$/;
const TYPE7_TAG = /^[ ]{0,3}<(\/)?[ ]*([a-zA-Z]+[a-zA-Z0-9-]*)((?:[\r\n \t]+[a-zA-Z_:][a-zA-Z0-9:._-]*(?:[\r\n \t]*=[\r\n \t]*(?:[^"'=<>`\x00-\x20]+|'[^']*'|"[^"]*"))?)*)[ ]*(?:>|\/>)[ ]*$/;

function htmlBlockKind(text: string, paragraphOpen: boolean): number {
    if (TYPE1_OPEN.test(text)) return 1;
    if (TYPE2_OPEN.test(text)) return 2;
    if (TYPE3_OPEN.test(text)) return 3;
    if (TYPE4_OPEN.test(text)) return 4;
    if (TYPE5_OPEN.test(text)) return 5;
    const t7 = TYPE7_TAG.exec(text);
    if (t7) {
        const closeTag = !!t7[1];
        const tagName = t7[2].toLowerCase();
        const hasAttr = t7[3].length > 0;
        if (BLOCK_TAGS.has(tagName)) return 6;
        if (tagName !== "script" && tagName !== "style" && tagName !== "pre" && !paragraphOpen && !(closeTag && hasAttr)) return 7;
    }
    const m = TYPE6_LOOSE.exec(text);
    if (m && BLOCK_TAGS.has(m[1].toLowerCase())) return 6;
    return 0;
}

function isItemBlockStart(text: string): boolean {
    if (isBlank(text)) return false;
    if (indentWidth(text).width >= 4) return true;
    return blockquoteStart({ text, idx: [], rawStart: 0, rawEnd: 0, endNoNl: 0 }) !== null
        || atxHeadingMatch(text) || fenceMatch(text) !== null || mathFenceMatch(text) !== null
        || thematicBreak(text) || htmlBlockKind(text, false) > 0 || parseListMarker(text) !== null;
}

function isSpaceAll(ch: string): boolean {
    return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\v" || ch === "\f";
}

function normalizeLabel(label: string): string {
    return tagTrim(label).replace(/[ \t\n\r\v\f]+/g, " ").toLocaleLowerCase();
}

function tagTrim(s: string): string {
    return s.replace(/^[ \t\n\r\v\f]+|[ \t\n\r\v\f]+$/g, "");
}

function findUnescaped(text: string, start: number, target: string, stopAtNewline: boolean): number {
    for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (c === "\\" && i + 1 < text.length && isAsciiPunct(text[i + 1])) {
            i++;
            continue;
        }
        if (stopAtNewline && c === "\n") return -1;
        if (c === target) return i;
    }
    return -1;
}

function findLabelClosure(text: string, start: number): number {
    for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (c === "\\" && i + 1 < text.length && isAsciiPunct(text[i + 1])) {
            i++;
            continue;
        }
        if (c === "[") return -1;
        if (c === "]") return i;
    }
    return -1;
}

function hasUnclosedParenthesis(destination: string): boolean {
    let depth = 0;
    for (let i = 0; i < destination.length; i++) {
        const c = destination[i];
        if (c === "\\" && i + 1 < destination.length && isAsciiPunct(destination[i + 1])) {
            i++;
        } else if (c === "(") depth++;
        else if (c === ")") depth--;
    }
    return depth > 0;
}

function findClosureParen(text: string, start: number, opener: string, closer: string): number {
    let depth = 0;
    for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (c === "\\" && i + 1 < text.length && isAsciiPunct(text[i + 1])) {
            i++;
            continue;
        }
        if (c === closer && depth === 0) return i;
        if (c === opener) depth++;
    }
    return -1;
}

function parseInlineDestination(text: string, start: number): { end: number } | null {
    let pos = start;
    while (pos < text.length && (text[pos] === " " || text[pos] === "\t" || text[pos] === "\n" || text[pos] === "\r")) pos++;
    if (pos >= text.length) return null;
    if (text[pos] === "<") {
        let i = pos + 1;
        while (i < text.length) {
            const c = text[i];
            if (c === "\\" && i + 1 < text.length && isAsciiPunct(text[i + 1])) { i += 2; continue; }
            if (c === ">") return { end: i + 1 };
            if (c === "\n" || c === "\r") return null;
            i++;
        }
        return null;
    }
    let opened = 0;
    let i = pos;
    while (i < text.length) {
        const c = text[i];
        if (c === "\\" && i + 1 < text.length && isAsciiPunct(text[i + 1])) { i += 2; continue; }
        if (c === "(") opened++;
        else if (c === ")") {
            opened--;
            if (opened < 0) break;
        } else if (isSpaceAll(c)) break;
        i++;
    }
    if (i === pos) return null;
    return { end: i };
}

function parseInlineTitle(text: string, start: number): { end: number } | null {
    let pos = start;
    while (pos < text.length && isSpaceAll(text[pos])) pos++;
    if (pos >= text.length) return null;
    const opener = text[pos];
    if (opener !== '"' && opener !== "'" && opener !== "(") return null;
    const closer = opener === "(" ? ")" : opener;
    const close = findClosureParen(text, pos + 1, opener, closer);
    if (close < 0) return null;
    return { end: close + 1 };
}

function skipSpacesAll(text: string, start: number): { pos: number; skipped: number } {
    let pos = start;
    while (pos < text.length && isSpaceAll(text[pos])) pos++;
    return { pos, skipped: pos - start };
}

function isPunctRune(ch: string): boolean {
    return /[\p{P}\p{S}]/u.test(ch);
}

function isSpaceRune(ch: string): boolean {
    const cp = ch.codePointAt(0);
    if (cp === undefined) return false;
    if (cp <= 0x100 && (cp === 0x09 || cp === 0x0a || cp === 0x0b || cp === 0x0c || cp === 0x0d || cp === 0x20 || cp === 0x85 || cp === 0xa0)) return true;
    return /\p{Zs}/u.test(ch) || cp === 0x2028 || cp === 0x2029;
}

class MarkdownAnalyzer {
    private readonly src: string;
    private readonly exclusions: TagExclusion[] = [];
    private readonly defs = new Map<string, Definition>();
    private readonly inlineBlocks: Array<{ text: string; map: number[] }> = [];

    constructor(src: string) {
        this.src = src;
    }

    run(): void {
        const lines = this.splitLines();
        this.parseBlocks(lines);
        for (const block of this.inlineBlocks) this.scanInline(block.text, block.map);
        this.mergeExclusions();
    }

    result(): TagExclusion[] {
        return this.exclusions;
    }

    private splitLines(): Line[] {
        const src = this.src;
        const lines: Line[] = [];
        let i = 0;
        while (i < src.length) {
            const nl = src.indexOf("\n", i);
            const rawEnd = nl < 0 ? src.length : nl + 1;
            let endNoNl = nl < 0 ? src.length : nl;
            if (endNoNl > i && src[endNoNl - 1] === "\r") endNoNl--;
            const text = src.slice(i, endNoNl);
            const idx: number[] = new Array(text.length);
            for (let j = 0; j < text.length; j++) idx[j] = i + j;
            lines.push({ text, idx, rawStart: i, rawEnd, endNoNl });
            i = rawEnd;
        }
        return lines;
    }

    private exclude(start: number, end: number): void {
        if (end > start) this.exclusions.push({ start, end });
    }

    private excludeVirtual(map: number[], start: number, end: number): void {
        if (end <= start || map.length === 0) return;
        const s = map[start];
        const e = map[end - 1] + 1;
        if (s !== undefined && e > s) this.exclude(s, e);
    }

    private mergeExclusions(): void {
        if (this.exclusions.length <= 1) return;
        this.exclusions.sort((a, b) => a.start - b.start || a.end - b.end);
        const merged: TagExclusion[] = [];
        for (const r of this.exclusions) {
            const last = merged[merged.length - 1];
            if (last && r.start <= last.end) {
                if (r.end > last.end) last.end = r.end;
            } else merged.push({ ...r });
        }
        this.exclusions.length = 0;
        this.exclusions.push(...merged);
    }

    private makeInlineBlock(lines: Line[]): void {
        if (lines.length === 0) return;
        let text = "";
        const map: number[] = [];
        for (let li = 0; li < lines.length; li++) {
            const line = lines[li];
            if (li > 0) {
                text += "\n";
                map.push(lines[li - 1].endNoNl);
            }
            text += line.text;
            for (let j = 0; j < line.idx.length; j++) map.push(line.idx[j]);
        }
        this.inlineBlocks.push({ text, map });
    }

    private parseBlocks(lines: Line[]): void {
        let i = 0;
        while (i < lines.length) {
            const line = lines[i];
            if (isBlank(line.text)) { i++; continue; }

            const bq = blockquoteStart(line);
            if (bq !== null) {
                const group: Line[] = [];
                let j = i;
                while (j < lines.length) {
                    const l = lines[j];
                    const cut = blockquoteStart(l);
                    if (cut === null) break;
                    group.push(sliceLine(l, cut));
                    j++;
                }
                this.parseBlocks(group);
                i = j;
                continue;
            }

            const fence = fenceMatch(line.text);
            if (fence) {
                let j = i + 1;
                let closed = -1;
                while (j < lines.length) {
                    const l = lines[j];
                    const ind = indentWidth(l.text);
                    if (ind.width <= 3) {
                        const p = ind.pos;
                        let q = p;
                        while (q < l.text.length && l.text[q] === fence.char) q++;
                        const len = q - p;
                        if (len >= fence.length && isBlank(l.text.slice(q))) {
                            closed = j;
                            break;
                        }
                    }
                    j++;
                }
                const endIdx = closed >= 0 ? closed : lines.length - 1;
                this.exclude(line.rawStart, lines[endIdx].rawEnd);
                i = closed >= 0 ? closed + 1 : lines.length;
                continue;
            }

            const mathFence = mathFenceMatch(line.text);
            if (mathFence) {
                let j = i + 1;
                let closed = -1;
                while (j < lines.length) {
                    const l = lines[j];
                    const ind = indentWidth(l.text);
                    if (ind.width <= 3) {
                        let q = ind.pos;
                        while (q < l.text.length && l.text[q] === "$") q++;
                        const len = q - ind.pos;
                        if (len >= mathFence.length && isBlank(l.text.slice(q))) {
                            closed = j;
                            break;
                        }
                    }
                    j++;
                }
                const endIdx = closed >= 0 ? closed : lines.length - 1;
                this.exclude(line.rawStart, lines[endIdx].rawEnd);
                i = closed >= 0 ? closed + 1 : lines.length;
                continue;
            }

            if (thematicBreak(line.text)) { i++; continue; }

            const listMarker = parseListMarker(line.text);
            if (listMarker) {
                const itemLines: Line[] = [sliceLine(line, listMarker.contentStart)];
                let canLazy = !isItemBlockStart(itemLines[0].text);
                let j = i + 1;
                while (j < lines.length) {
                    const l = lines[j];
                    if (isBlank(l.text)) {
                        let k = j;
                        while (k < lines.length && isBlank(lines[k].text)) k++;
                        if (k >= lines.length) break;
                        const ni = indentWidth(lines[k].text);
                        if (ni.width >= listMarker.w) {
                            for (; j < k; j++) itemLines.push(sliceLine(lines[j], lines[j].text.length));
                            continue;
                        }
                        break;
                    }
                    const ind = indentWidth(l.text);
                    if (ind.width >= listMarker.w) {
                        const stripped = sliceLine(l, consumeColumns(l.text, listMarker.w));
                        if (!isBlank(stripped.text)) canLazy = !isItemBlockStart(stripped.text);
                        itemLines.push(stripped);
                        j++;
                        continue;
                    }
                    if (parseListMarker(l.text)) break;
                    if (this.interruptsParagraph(l, false)) break;
                    if (!canLazy) break;
                    itemLines.push(sliceLine(l, 0));
                    j++;
                }
                this.parseBlocks(itemLines);
                i = j;
                continue;
            }

            if (atxHeadingMatch(line.text)) {
                this.makeInlineBlock([line]);
                i++;
                continue;
            }

            const htmlKind = htmlBlockKind(line.text, false);
            if (htmlKind > 0) {
                const end = this.consumeHtmlBlock(lines, i, htmlKind);
                this.exclude(line.rawStart, lines[end].rawEnd);
                i = end + 1;
                continue;
            }

            if (indentWidth(line.text).width >= 4) {
                let j = i;
                let lastNonBlank = i;
                while (j < lines.length) {
                    if (isBlank(lines[j].text)) { j++; continue; }
                    if (indentWidth(lines[j].text).width >= 4) { lastNonBlank = j; j++; continue; }
                    break;
                }
                this.exclude(line.rawStart, lines[lastNonBlank].rawEnd);
                i = lastNonBlank + 1;
                continue;
            }

            // Paragraph (possibly starting with link reference definitions).
            const paraLines: Line[] = [line];
            let j = i + 1;
            let setextAt = -1;
            while (j < lines.length) {
                const l = lines[j];
                if (isBlank(l.text)) break;
                if (setextUnderline(l.text)) { setextAt = j; break; }
                if (this.interruptsParagraph(l, true)) break;
                paraLines.push(l);
                j++;
            }
            let start = 0;
            while (start < paraLines.length) {
                const consumed = this.tryDefinition(paraLines, start);
                if (consumed <= 0) break;
                for (let k = start; k < start + consumed; k++) {
                    this.exclude(paraLines[k].rawStart, paraLines[k].rawEnd);
                }
                start += consumed;
            }
            if (start < paraLines.length) this.makeInlineBlock(paraLines.slice(start));
            i = setextAt >= 0 ? setextAt + 1 : j;
        }
    }

    private interruptsParagraph(line: Line, paragraphOpen: boolean): boolean {
        if (blockquoteStart(line) !== null) return true;
        if (atxHeadingMatch(line.text)) return true;
        if (fenceMatch(line.text)) return true;
        if (mathFenceMatch(line.text)) return true;
        if (thematicBreak(line.text)) return true;
        const htmlKind = htmlBlockKind(line.text, paragraphOpen);
        if (htmlKind > 0 && !(paragraphOpen && htmlKind === 7)) return true;
        const lm = parseListMarker(line.text);
        if (lm && !lm.blankItem && (!lm.ordered || lm.start === 1)) return true;
        return false;
    }

    private consumeHtmlBlock(lines: Line[], start: number, kind: number): number {
        const first = lines[start].text;
        if (kind === 1) {
            if (TYPE1_CLOSE.test(first)) return start;
            for (let j = start + 1; j < lines.length; j++) {
                if (TYPE1_CLOSE.test(lines[j].text)) return j;
            }
            return lines.length - 1;
        }
        if (kind >= 2 && kind <= 5) {
            const closer = kind === 2 ? "-->" : kind === 3 ? "?>" : kind === 4 ? ">" : "]]>";
            if (first.includes(closer)) return start;
            for (let j = start + 1; j < lines.length; j++) {
                if (lines[j].text.includes(closer)) return j;
            }
            return lines.length - 1;
        }
        for (let j = start + 1; j < lines.length; j++) {
            if (isBlank(lines[j].text)) return j - 1;
        }
        return lines.length - 1;
    }

    private tryDefinition(paraLines: Line[], startLine: number): number {
        const sub = paraLines.slice(startLine);
        if (sub.length === 0) return 0;
        const lines = sub.map(l => l.text);
        const vtext = lines.join("\n");
        let pos = 0;
        while (pos < vtext.length && (vtext[pos] === " " || vtext[pos] === "\t")) pos++;
        if (pos > 3) return 0;
        if (vtext[pos] !== "[") return 0;
        const labelStart = pos + 1;
        const close = findLabelClosure(vtext, labelStart);
        if (close < 0) return 0;
        const rawLabel = vtext.slice(labelStart, close);
        if (tagTrim(rawLabel).length === 0) return 0;
        pos = close + 1;
        if (vtext[pos] !== ":") return 0;
        pos++;
        pos = skipSpacesAll(vtext, pos).pos;
        if (pos >= vtext.length) return 0;

        const destStart = skipSpacesAll(vtext, pos).pos;
        const dest = parseInlineDestination(vtext, pos);
        if (!dest) return 0;
        if (vtext[destStart] !== "<" && hasUnclosedParenthesis(vtext.slice(destStart, dest.end))) return 0;
        pos = dest.end;
        let lineEnd = vtext.indexOf("\n", pos);
        if (lineEnd < 0) lineEnd = vtext.length;
        const isNewLine = isBlank(vtext.slice(pos, lineEnd));
        const destLine = this.lineNumberAt(vtext, pos);
        let endPos = pos;
        const afterDestSpaces = skipSpacesAll(vtext, pos);
        const nextPos = afterDestSpaces.pos;
        const opener = nextPos < vtext.length ? vtext[nextPos] : "";
        if (opener !== '"' && opener !== "'" && opener !== "(") {
            if (!isNewLine) return 0;
            const consumed = destLine + 1;
            const label = normalizeLabel(rawLabel);
            this.defs.set(label, { label });
            return Math.min(consumed, lines.length);
        }
        if (afterDestSpaces.skipped === 0) return 0;
        const closer = opener === "(" ? ")" : opener;
        const closeTitle = findClosureParen(vtext, nextPos + 1, opener, closer);
        if (closeTitle < 0) {
            if (!isNewLine) return 0;
            const consumed = destLine + 1;
            this.defs.set(normalizeLabel(rawLabel), { label: rawLabel });
            return Math.min(consumed, lines.length);
        }
        endPos = closeTitle + 1;
        const titleLineEnd = vtext.indexOf("\n", endPos) < 0 ? vtext.length : vtext.indexOf("\n", endPos);
        const titleLine = this.lineNumberAt(vtext, endPos);
        if (!isBlank(vtext.slice(endPos, titleLineEnd))) {
            if (!isNewLine) return 0;
            this.defs.set(normalizeLabel(rawLabel), { label: rawLabel });
            return Math.min(destLine, lines.length);
        }
        const consumed = titleLine + 1;
        this.defs.set(normalizeLabel(rawLabel), { label: rawLabel });
        return Math.min(consumed, lines.length);
    }

    private lineNumberAt(text: string, pos: number): number {
        let line = 0;
        for (let i = 0; i < pos && i < text.length; i++) if (text[i] === "\n") line++;
        return line;
    }

    // ------------------------------------------------------------------ inline

    private scanInline(text: string, map: number[]): void {
        const add = (start: number, end: number) => this.excludeVirtual(map, start, end);
        interface Bracket { pos: number; isImage: boolean; containsLink: boolean; labelStart: number; }
        interface Delim { pos: number; len: number; orig: number; canOpen: boolean; canClose: boolean; active: boolean; matched: boolean; }
        const brackets: Bracket[] = [];
        const delims: Delim[] = [];
        const definitions = this.defs;
        let i = 0;
        let prevInline = false;
        while (i < text.length) {
            const ch = text[i];

            if (ch === "\\" && i + 1 < text.length && isAsciiPunct(text[i + 1])) {
                i += 2;
                prevInline = false;
                continue;
            }

            if (ch === "`") {
                let opener = 0;
                while (i + opener < text.length && text[i + opener] === "`") opener++;
                let pos = i + opener;
                let closeEnd = -1;
                while (pos < text.length) {
                    if (text[pos] === "`") {
                        let run = 0;
                        while (pos + run < text.length && text[pos + run] === "`") run++;
                        if (run === opener) { closeEnd = pos + run; break; }
                        pos += run;
                    } else pos++;
                }
                if (closeEnd < 0) { i += opener; prevInline = true; continue; }
                add(i, closeEnd);
                i = closeEnd;
                prevInline = true;
                continue;
            }

            if (ch === "$") {
                let opener = 0;
                while (i + opener < text.length && text[i + opener] === "$") opener++;
                let blocked = false;
                if (i > 0 && text[i - 1] === "$") {
                    let backslashes = 0;
                    for (let p = i - 2; p >= 0 && text[p] === "\\"; p--) backslashes++;
                    if (backslashes % 2 === 0) blocked = true;
                }
                if (!blocked && opener === 1 && (i + 1 >= text.length || isUnicodeSpaceChar(text, i + 1))) blocked = true;
                if (blocked) { i += opener; prevInline = false; continue; }
                const source = i + opener;
                let pos = source;
                let closeEnd = -1;
                let failed = false;
                while (pos < text.length) {
                    if (text[pos] !== "$") { pos++; continue; }
                    let closing = 0;
                    while (pos + closing < text.length && text[pos + closing] === "$") closing++;
                    if (closing === opener) {
                        if (opener === 1) {
                            const preceding = text[pos - 1];
                            let valid = pos > 0 && preceding !== undefined && !unicodeSpace(preceding.codePointAt(0)!);
                            if (valid) {
                                const after = pos + 1;
                                if (after < text.length) {
                                    const c = text.charCodeAt(after);
                                    if (c >= 0x30 && c <= 0x39) valid = false;
                                }
                            }
                            if (!valid) { failed = true; break; }
                        }
                        closeEnd = pos + closing;
                        break;
                    }
                    pos += closing;
                }
                if (failed || closeEnd < 0) { i += opener; prevInline = false; continue; }
                add(i, closeEnd);
                i = closeEnd;
                prevInline = true;
                continue;
            }

            if (ch === "<") {
                const auto = this.matchAngleAutolink(text, i);
                if (auto > 0) { add(i, auto); i = auto; prevInline = true; continue; }
                const htmlEnd = this.matchInlineHtml(text, i);
                if (htmlEnd > 0) { add(i, htmlEnd); i = htmlEnd; prevInline = true; continue; }
                i++;
                prevInline = false;
                continue;
            }

            if (ch === "!" && text[i + 1] === "[") {
                brackets.push({ pos: i, isImage: true, containsLink: false, labelStart: i + 2 });
                i += 2;
                prevInline = true;
                continue;
            }
            if (ch === "[") {
                brackets.push({ pos: i, isImage: false, containsLink: false, labelStart: i + 1 });
                i++;
                prevInline = true;
                continue;
            }

            if (ch === "]") {
                if (brackets.length === 0) { i++; prevInline = false; continue; }
                const b = brackets[brackets.length - 1];
                brackets.pop();
                if (i - b.labelStart > 998) { i++; prevInline = false; continue; }
                if (!b.isImage && b.containsLink) { i++; prevInline = false; continue; }
                let endPos = -1;
                let isRealLink = false;

                if (text[i + 1] === "(") {
                    const parsed = this.parseInlineLink(text, i + 1);
                    if (parsed >= 0) { endPos = parsed; isRealLink = true; }
                }
                if (endPos < 0 && text[i + 1] === "[") {
                    const refClose = findLabelClosure(text, i + 2);
                    if (refClose >= 0) {
                        let refLabel = text.slice(i + 2, refClose);
                        if (refLabel.trim().length === 0) refLabel = text.slice(b.labelStart, i);
                        const key = normalizeLabel(refLabel);
                        if (key.length > 0 && definitions.has(key)) {
                            endPos = refClose + 1;
                            isRealLink = true;
                        }
                    }
                }
                if (endPos < 0) {
                    const shortcut = text.slice(b.labelStart, i);
                    const key = normalizeLabel(shortcut);
                    if (key.length > 0 && definitions.has(key)) {
                        endPos = i + 1;
                        isRealLink = true;
                    }
                }
                if (endPos < 0) { i++; prevInline = false; continue; }
                add(b.pos, endPos);
                for (const d of delims) if (d.pos >= b.labelStart) d.active = false;
                if (isRealLink && !b.isImage) {
                    for (const open of brackets) open.containsLink = true;
                }
                i = endPos;
                prevInline = true;
                continue;
            }

            if (ch === "_") {
                let run = 0;
                while (i + run < text.length && text[i + run] === "_") run++;
                let before = " ";
                if (i > 0) {
                    const cpBefore = text.codePointAt(i - 1)!;
                    if (cpBefore >= 0xdc00 && cpBefore <= 0xdfff && i >= 2) {
                        before = String.fromCodePoint(text.codePointAt(i - 2)!);
                    } else before = String.fromCodePoint(cpBefore);
                }
                let after = " ";
                if (i + run < text.length) after = String.fromCodePoint(text.codePointAt(i + run)!);
                const beforePunct = isPunctRune(before);
                const beforeSpace = isSpaceRune(before);
                const afterPunct = isPunctRune(after);
                const afterSpace = isSpaceRune(after);
                const isLeft = !afterSpace && (!afterPunct || beforeSpace || beforePunct);
                const isRight = !beforeSpace && (!beforePunct || afterSpace || afterPunct);
                const canOpen = isLeft && (!isRight || beforePunct);
                const canClose = isRight && (!isLeft || afterPunct);
                delims.push({ pos: i, len: run, orig: run, canOpen, canClose, active: true, matched: false });
                i += run;
                prevInline = true;
                continue;
            }

            if (ch === "*" || ch === "~") {
                let run = 0;
                while (i + run < text.length && text[i + run] === ch) run++;
                i += run;
                prevInline = true;
                continue;
            }

            // GFM bare URL autolinks (http(s):// and www.) with written boundary.
            const urlStart = ch === "h" || ch === "w";
            if (urlStart) {
                const prev = i === 0 ? null : text[i - 1];
                const boundary = i === 0 || prev === null || prev === " " || prev === "\t" || prev === "\n" || prev === "\r"
                    || prev === "\v" || prev === "\f" || prev === "*" || prev === "_" || prev === "~" || prev === "("
                    || (prevInline && brackets.length === 0);
                if (boundary) {
                    const lineStart = i === 0 || prev === "\n";
                    const trigger = lineStart || prev === " " || prev === "*" || prev === "_" || prev === "~" || prev === "(";
                    const inlineMode = brackets.length === 0 && (trigger || prevInline);
                    const end = this.matchGfmUrl(text, i, inlineMode);
                    if (end > i) { add(i, end); i = end; prevInline = true; continue; }
                }
            }

            i++;
            prevInline = false;
        }

        // Resolve underscore emphasis delimiters (goldmark ProcessDelimiters).
        let closerIdx = 0;
        while (true) {
            while (closerIdx < delims.length && (!delims[closerIdx].active || !delims[closerIdx].canClose)) closerIdx++;
            if (closerIdx >= delims.length) break;
            const closer = delims[closerIdx];
            let found = false;
            let maybeOpener = false;
            let openerIdx = -1;
            let consume = 0;
            for (let oi = closerIdx - 1; oi >= 0; oi--) {
                const op = delims[oi];
                if (!op.active || !op.canOpen) continue;
                maybeOpener = true;
                if ((op.canClose || closer.canOpen) && (op.orig + closer.orig) % 3 === 0 && closer.orig % 3 !== 0) {
                    consume = 0;
                } else if (op.len >= 2 && closer.len >= 2) {
                    consume = 2;
                } else {
                    consume = 1;
                }
                if (consume > 0) { found = true; openerIdx = oi; break; }
            }
            if (!found) {
                if (!maybeOpener && !closer.canOpen) closer.active = false;
                closerIdx++;
                continue;
            }
            const opener = delims[openerIdx];
            opener.matched = true;
            closer.matched = true;
            opener.len -= consume;
            closer.len -= consume;
            for (let k = openerIdx + 1; k < closerIdx; k++) delims[k].active = false;
            if (opener.len === 0) opener.active = false;
            if (closer.len === 0) {
                closer.active = false;
                closerIdx++;
            }
        }
        // Matched delimiter runs bound Emphasis nodes; goldmark renders their
        // consumed characters as markers and any leftovers as separate text
        // segments outside the emphasis, so they never continue a literal tag.
        for (const d of delims) {
            if (d.matched) add(d.pos, d.pos + d.orig);
        }
    }

    private matchAngleAutolink(text: string, start: number): number {
        const lineEnd = (() => { const nl = text.indexOf("\n", start); return nl < 0 ? text.length : nl; })();
        const rest = text.slice(start + 1, lineEnd);
        // URL autolink: scheme ":" then URL characters up to ">".
        const urlMatch = /^[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*/.exec(rest);
        let stop = -1;
        if (urlMatch) stop = urlMatch[0].length;
        if (stop < 0) {
            const email = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*/.exec(rest);
            if (email && email[0].length <= 320) stop = email[0].length;
        }
        if (stop <= 0) return -1;
        if (start + 1 + stop >= text.length || text[start + 1 + stop] !== ">") return -1;
        return start + 1 + stop + 1;
    }

    private matchInlineHtml(text: string, start: number): number {
        const rest = text.slice(start);
        if (rest.startsWith("<!--")) {
            if (rest.startsWith("<!-->")) return start + 5;
            if (rest.startsWith("<!--->")) return start + 6;
            const close = rest.indexOf("-->", 4);
            if (close < 0) return -1;
            return start + close + 3;
        }
        if (rest.startsWith("<?")) {
            const close = rest.indexOf("?>", 2);
            return close < 0 ? -1 : start + close + 2;
        }
        if (/^<![A-Z]/.test(rest)) {
            const close = rest.indexOf(">", 2);
            return close < 0 ? -1 : start + close + 1;
        }
        if (rest.startsWith("<![CDATA[")) {
            const close = rest.indexOf("]]>", 9);
            return close < 0 ? -1 : start + close + 3;
        }
        const open = /^<[A-Za-z][A-Za-z0-9-]*(?:[\r\n \t]+[A-Za-z_:][A-Za-z0-9:._-]*(?:[\r\n \t]*=[\r\n \t]*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*[\r\n \t]*\/?>/.exec(rest);
        if (open) return start + open[0].length;
        const close = /^<\/[A-Za-z][A-Za-z0-9-]*[\r\n \t]*>/.exec(rest);
        if (close) return start + close[0].length;
        return -1;
    }

    private parseInlineLink(text: string, openParen: number): number {
        let pos = openParen + 1;
        pos = skipSpacesAll(text, pos).pos;
        if (text[pos] === ")") return pos + 1;
        const dest = parseInlineDestination(text, pos);
        if (!dest) return -1;
        pos = skipSpacesAll(text, dest.end).pos;
        if (text[pos] === ")") return pos + 1;
        const title = parseInlineTitle(text, pos);
        if (!title) return -1;
        pos = skipSpacesAll(text, title.end).pos;
        if (text[pos] === ")") return pos + 1;
        return -1;
    }

    private resolveLinkAt(text: string, bracketPos: number): number {
        if (text[bracketPos] !== "[") return -1;
        const close = findLabelClosure(text, bracketPos + 1);
        if (close < 0 || close - bracketPos - 1 > 999) return -1;
        if (text[close + 1] === "(") {
            const end = this.parseInlineLink(text, close + 1);
            if (end > 0) return end;
        }
        if (text[close + 1] === "[") {
            const refClose = findLabelClosure(text, close + 2);
            if (refClose >= 0) {
                let refLabel = text.slice(close + 2, refClose);
                if (refLabel.trim().length === 0) refLabel = text.slice(bracketPos + 1, close);
                const key = normalizeLabel(refLabel);
                if (key.length > 0 && this.defs.has(key)) return refClose + 1;
            }
        }
        const shortcut = text.slice(bracketPos + 1, close);
        const key = normalizeLabel(shortcut);
        if (key.length > 0 && this.defs.has(key)) return close + 1;
        return -1;
    }

    // Whether a successful inline node starts at p and therefore splits the
    // literal text node that the post-parse GFM linkifier scans.
    private inlineNodeStartsAt(text: string, p: number): boolean {
        const c = text[p];
        if (c === "`") {
            let opener = 0;
            while (p + opener < text.length && text[p + opener] === "`") opener++;
            let pos = p + opener;
            while (pos < text.length) {
                if (text[pos] === "`") {
                    let run = 0;
                    while (pos + run < text.length && text[pos + run] === "`") run++;
                    if (run === opener) return true;
                    pos += run;
                } else pos++;
            }
            return false;
        }
        if (c === "<") {
            return this.matchAngleAutolink(text, p) > 0 || this.matchInlineHtml(text, p) > 0;
        }
        if (c === "!") return text[p + 1] === "[" && this.resolveLinkAt(text, p + 1) > 0;
        if (c === "[") return this.resolveLinkAt(text, p) > 0;
        return false;
    }

    private matchGfmUrl(text: string, start: number, inlineMode: boolean): number {
        let limit = text.length;
        if (!inlineMode) {
            // Post-parse GFM linkification is limited to a single literal text
            // node; successful inline nodes (links, images, code spans, raw
            // HTML) split it, while failed/literal syntax merges back in.
            for (let p = start + 1; p < limit; p++) {
                if (this.inlineNodeStartsAt(text, p)) {
                    limit = p;
                    break;
                }
            }
        }
        const rest = text.slice(start, limit);
        let match: RegExpExecArray | null;
        if (rest.startsWith("http://") || rest.startsWith("https://")) {
            match = /^https?:\/\/(?:[\p{L}\p{N}_-]+\.)*[\p{L}\p{N}-]+\.[\p{L}\p{N}-]+[^<\x09-\x0d\p{Z}]*/u.exec(rest);
        } else if (rest.startsWith("www.")) {
            match = /^www\.(?:[\p{L}\p{N}_-]+\.)*[\p{L}\p{N}-]+\.[\p{L}\p{N}-]+[^<\x09-\x0d\p{Z}]*/u.exec(rest);
        } else return -1;
        if (!match) return -1;
        const label = match[0];
        if (!hasValidGfmDomain(label)) return -1;
        let end = trimGfmUrlEnd(label);
        if (end <= 0) return -1;
        return start + end;
    }
}

function hasValidGfmDomain(label: string): boolean {
    let domainStart = 0;
    if (label.startsWith("http://")) domainStart = 7;
    else if (label.startsWith("https://")) domainStart = 8;
    else if (label.startsWith("www.")) domainStart = 4;
    else return false;
    let domainEnd = domainStart;
    while (domainEnd < label.length) {
        const cp = label.codePointAt(domainEnd)!;
        const ch = String.fromCodePoint(cp);
        if (!/[\p{L}\p{N}_.-]/u.test(ch)) break;
        domainEnd += ch.length;
    }
    const segments = label.slice(domainStart, domainEnd).split(".");
    if (segments.length < 2) return false;
    const last = segments[segments.length - 1];
    const prev = segments[segments.length - 2];
    return !prev.includes("_") && !last.includes("_");
}

function trimGfmUrlEnd(label: string): number {
    let opening = 0;
    let closing = 0;
    for (let i = 0; i < label.length; i++) {
        if (label[i] === "(") opening++;
        else if (label[i] === ")") closing++;
    }
    let i = label.length;
    while (i > 1) {
        const c = label[i - 1];
        if (c === "?" || c === "!" || c === "." || c === "," || c === ":" || c === "*" || c === "_" || c === "~") {
            i--;
        } else if (c === ")") {
            if (closing <= opening) break;
            closing--;
            i--;
        } else if (c === ";") {
            let j = i - 2;
            while (j > 0 && /[A-Za-z0-9]/.test(label[j])) j--;
            if (j === i - 2 || label[j] !== "&") break;
            i = j;
        } else break;
    }
    return i;
}

export function markdownTagExclusions(src: string): TagExclusion[] {
    const analyzer = new MarkdownAnalyzer(src);
    analyzer.run();
    return analyzer.result();
}
