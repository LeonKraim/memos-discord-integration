/**
 * Collision helpers for freely-positioned notes. Coordinates are relative to
 * the conversation scroll content (the same space as saved note positions).
 */

export interface LayoutRect {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** Breathing room kept between two notes so they never touch or overlap. */
export const NOTE_GAP = 10;

/**
 * Spawn point for a newly typed note when the conversation has floating
 * notes: directly below the lowest rendered note (with the standard gap),
 * aligned with the left conversation padding. That is the highest point
 * that clears every existing message, so the new bubble neither overlaps
 * anything nor lands far below the conversation.
 */
export function nextSpawnPosition(rows: LayoutRect[], left = 16, gap = NOTE_GAP): { x: number; y: number } {
    let lowestBottom: number | null = null;
    for (const row of rows) {
        if (!Number.isFinite(row.y) || !Number.isFinite(row.h)) continue;
        const bottom = row.y + Math.max(0, row.h);
        if (lowestBottom === null || bottom > lowestBottom) lowestBottom = bottom;
    }
    return {
        x: Math.round(left),
        y: lowestBottom === null ? Math.max(0, Math.ceil(gap)) : Math.ceil(lowestBottom + gap),
    };
}

export function rectsOverlap(a: LayoutRect, b: LayoutRect, gap = 0): boolean {
    if (a.w <= 0 || a.h <= 0 || b.w <= 0 || b.h <= 0) return false;
    return (
        a.x < b.x + b.w + gap &&
        a.x + a.w + gap > b.x &&
        a.y < b.y + b.h + gap &&
        a.y + a.h + gap > b.y
    );
}

/**
 * Smallest translation that moves `other` just clear of `moving` (including
 * `gap` breathing room), pushing it radially away from `moving`'s centre.
 * Works in every direction: directly up/down/left/right when the centres line
 * up on an axis, and diagonally (up-right, down-left, …) when they don't.
 * Components are rounded away from zero so the pushed rect always clears the
 * padded overlap; exact dead-centre ties use the cheaper axis (vertical for
 * conversation rows), falling back to downward when both are equal.
 */
export function pushOut(moving: LayoutRect, other: LayoutRect, gap = NOTE_GAP): { x: number; y: number } {
    if (!rectsOverlap(moving, other, gap)) return { x: 0, y: 0 };
    const movingCx = moving.x + moving.w / 2;
    const movingCy = moving.y + moving.h / 2;
    const otherCx = other.x + other.w / 2;
    const otherCy = other.y + other.h / 2;

    const vx = otherCx - movingCx;
    const vy = otherCy - movingCy;
    const sx = vx > 0 ? 1 : vx < 0 ? -1 : 0;
    const sy = vy > 0 ? 1 : vy < 0 ? -1 : 0;

    // Positive exit distances needed along each axis (positive direction).
    const exitXPos = moving.x + moving.w + gap - other.x;
    const exitXNeg = other.x + other.w + gap - moving.x;
    const exitYPos = moving.y + moving.h + gap - other.y;
    const exitYNeg = other.y + other.h + gap - moving.y;
    const exitX = sx > 0 ? exitXPos : sx < 0 ? exitXNeg : 0;
    const exitY = sy > 0 ? exitYPos : sy < 0 ? exitYNeg : 0;

    const ceilOut = (v: number) => (v > 0 ? Math.ceil(v - 1e-9) : v < 0 ? -Math.ceil(-v - 1e-9) : 0);

    if (sx === 0 && sy === 0) {
        // Dead centre: no radial preference.
        if (exitYPos <= exitXPos) return { x: 0, y: Math.ceil(exitYPos) };
        return { x: Math.ceil(exitXPos), y: 0 };
    }
    if (sx === 0) return { x: 0, y: sy * Math.ceil(exitY) };
    if (sy === 0) return { x: sx * Math.ceil(exitX), y: 0 };

    // Diagonal: travel along the centre-to-centre direction until the first
    // axis clears the padded overlap, so near-horizontal pushes stay mostly
    // sideways and near-vertical ones stay mostly vertical.
    const len = Math.hypot(vx, vy);
    const ux = Math.abs(vx) / len;
    const uy = Math.abs(vy) / len;
    const t = Math.min(exitX / ux, exitY / uy);
    return { x: ceilOut(sx * ux * t), y: ceilOut(sy * uy * t) };
}

/**
 * Clamp a rect's top-left inside content bounds, keeping it on screen.
 * `top` is the top of the visible viewport in content coordinates (0 when
 * the whole content area is visible), so a rect never lands in the scrolled
 * off region or clips past the visible bottom edge.
 */
export function clampRectOrigin(rect: LayoutRect, contentW: number, contentH: number, pad = 8, top = 0): { x: number; y: number } {
    let x = rect.x;
    let y = rect.y;
    if (contentW > 0) {
        const maxX = Math.max(pad, contentW - Math.max(0, rect.w) - pad);
        x = Math.max(pad, Math.min(maxX, x));
    }
    if (contentH > 0) {
        const minY = Math.max(0, top) + pad;
        const maxY = Math.max(minY, contentH - Math.max(0, rect.h) - pad);
        y = Math.max(minY, Math.min(maxY, y));
    }
    return { x, y };
}

export interface PushResult {
    /** New top-left coordinates for notes that moved, keyed by id. */
    moved: Record<string, { x: number; y: number }>;
    /** Ids that could not be separated inside the bounds (only when no packing exists). */
    unresolved: string[];
}

interface Bounds { w: number; h: number; pad: number; top: number }

function clampCandidate(rect: LayoutRect, x: number, y: number, b: Bounds): { x: number; y: number } {
    const next = clampRectOrigin({ x: Math.round(x), y: Math.round(y), w: rect.w, h: rect.h }, b.w, b.h, b.pad, b.top);
    return { x: Math.round(next.x), y: Math.round(next.y) };
}

function overlapsAny(rect: LayoutRect, obstacles: LayoutRect[], gap: number): boolean {
    return obstacles.some(o => rectsOverlap(o, rect, gap));
}

function dist2(ax: number, ay: number, bx: number, by: number): number {
    const dx = ax - bx;
    const dy = ay - by;
    return dx * dx + dy * dy;
}

/**
 * Alternative positions that clear one obstacle when the preferred radial
 * push is blocked by the viewport edge (e.g. a note near the left edge can't
 * be pushed further left, so it slides up/down/right instead).
 */
function alternativeClear(
    hit: LayoutRect,
    cur: LayoutRect,
    obstacles: LayoutRect[],
    b: Bounds,
    gap: number,
): { x: number; y: number } | null {
    const raw = [
        { x: hit.x + hit.w + gap, y: cur.y },
        { x: hit.x - cur.w - gap, y: cur.y },
        { x: cur.x, y: hit.y + hit.h + gap },
        { x: cur.x, y: hit.y - cur.h - gap },
    ];
    const candidates: Array<{ x: number; y: number; clearAll: boolean }> = [];
    for (const c of raw) {
        const pos = clampCandidate(cur, c.x, c.y, b);
        if (pos.x === cur.x && pos.y === cur.y) continue;
        const rect = { ...cur, x: pos.x, y: pos.y };
        if (rectsOverlap(hit, rect, gap)) continue;
        candidates.push({ ...pos, clearAll: !overlapsAny(rect, obstacles, gap) });
    }
    if (candidates.length === 0) return null;
    // Prefer a spot clear of every obstacle, then the nearest one.
    candidates.sort((a, c) => {
        if (a.clearAll !== c.clearAll) return a.clearAll ? -1 : 1;
        return dist2(a.x, a.y, cur.x, cur.y) - dist2(c.x, c.y, cur.x, cur.y);
    });
    return { x: candidates[0].x, y: candidates[0].y };
}

/** Nearest free top-left for `cur` inside bounds, scanning obstacle edges. */
function findFreeSlot(
    cur: LayoutRect,
    obstacles: LayoutRect[],
    b: Bounds,
    gap: number,
): { x: number; y: number } | null {
    if (b.w <= 0 || b.h <= 0) return null;
    const xs = new Set<number>([cur.x, b.pad, b.w - cur.w - b.pad]);
    const ys = new Set<number>([cur.y, b.top + b.pad, b.h - cur.h - b.pad]);
    for (const o of obstacles) {
        xs.add(o.x - cur.w - gap);
        xs.add(o.x + o.w + gap);
        xs.add(o.x);
        ys.add(o.y - cur.h - gap);
        ys.add(o.y + o.h + gap);
        ys.add(o.y);
    }
    let best: { x: number; y: number; d: number } | null = null;
    for (const rawX of xs) {
        for (const rawY of ys) {
            const pos = clampCandidate(cur, rawX, rawY, b);
            const rect = { ...cur, x: pos.x, y: pos.y };
            if (overlapsAny(rect, obstacles, gap)) continue;
            const d = dist2(pos.x, pos.y, cur.x, cur.y);
            if (!best || d < best.d || (d === best.d && (pos.y < best.y || (pos.y === best.y && pos.x < best.x)))) {
                best = { x: pos.x, y: pos.y, d };
            }
        }
    }
    return best ? { x: best.x, y: best.y } : null;
}

/**
 * Slide one note clear of every obstacle (viewport bounds respected).
 * Tries radial pushes first, then axis alternatives when an edge blocks the
 * radial push, and finally the nearest free slot as a guaranteed fallback.
 */
function settleNote(rect: LayoutRect, obstacles: LayoutRect[], b: Bounds, gap: number): { x: number; y: number } {
    const start = { x: Math.round(rect.x), y: Math.round(rect.y) };
    let cur: LayoutRect = { ...rect, x: start.x, y: start.y };
    if (!overlapsAny(cur, obstacles, gap)) return start;

    for (let attempt = 0; attempt < 16; attempt++) {
        const hit = obstacles.find(o => rectsOverlap(o, cur, gap));
        if (!hit) return { x: cur.x, y: cur.y };
        const push = pushOut(hit, cur, gap);
        const next = clampCandidate(cur, cur.x + push.x, cur.y + push.y, b);
        const nextRect = { ...cur, x: next.x, y: next.y };
        if ((next.x !== cur.x || next.y !== cur.y) && !rectsOverlap(hit, nextRect, gap)) {
            cur = nextRect;
            continue;
        }
        // Radial push hit the viewport edge or could not clear the hit:
        // slide along an alternate axis that does clear it.
        const alt = alternativeClear(hit, cur, obstacles, b, gap);
        if (!alt) break;
        cur = { ...cur, x: alt.x, y: alt.y };
    }
    if (!overlapsAny(cur, obstacles, gap)) return { x: cur.x, y: cur.y };
    const free = findFreeSlot(cur, obstacles, b, gap);
    if (free) return free;
    return { x: cur.x, y: cur.y };
}

function allClear(moving: LayoutRect, notes: LayoutRect[], gap: number): boolean {
    for (const r of notes) if (rectsOverlap(moving, r, gap)) return false;
    for (let i = 0; i < notes.length; i++) {
        for (let j = i + 1; j < notes.length; j++) {
            if (rectsOverlap(notes[i], notes[j], gap)) return false;
        }
    }
    return true;
}

interface FreeRect { x: number; y: number; w: number; h: number }

function rectsIntersect(a: LayoutRect, b: LayoutRect): boolean {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function containsRect(outer: LayoutRect, inner: LayoutRect): boolean {
    return outer.x <= inner.x && outer.y <= inner.y
        && outer.x + outer.w >= inner.x + inner.w && outer.y + outer.h >= inner.y + inner.h;
}

function pruneFreeRects(rects: FreeRect[]): FreeRect[] {
    const out: FreeRect[] = [];
    for (let i = 0; i < rects.length; i++) {
        const r = rects[i];
        if (r.w <= 0 || r.h <= 0) continue;
        let contained = false;
        for (let j = 0; j < rects.length; j++) {
            if (i === j) continue;
            const o = rects[j];
            if (o.w <= 0 || o.h <= 0) continue;
            if (containsRect(o, r) && (o.x !== r.x || o.y !== r.y || o.w !== r.w || o.h !== r.h || j < i)) {
                contained = true;
                break;
            }
        }
        if (!contained) out.push(r);
    }
    return out;
}

/** Split maximal free rectangles around a newly occupied box. */
function splitFreeRects(free: FreeRect[], used: FreeRect): FreeRect[] {
    const out: FreeRect[] = [];
    for (const f of free) {
        if (!rectsIntersect(f, used)) {
            out.push(f);
            continue;
        }
        if (used.x > f.x) out.push({ x: f.x, y: f.y, w: used.x - f.x, h: f.h });
        if (used.x + used.w < f.x + f.w) {
            out.push({ x: used.x + used.w, y: f.y, w: f.x + f.w - (used.x + used.w), h: f.h });
        }
        if (used.y > f.y) out.push({ x: f.x, y: f.y, w: f.w, h: used.y - f.y });
        if (used.y + used.h < f.y + f.h) {
            out.push({ x: f.x, y: used.y + used.h, w: f.w, h: f.y + f.h - (used.y + used.h) });
        }
    }
    return pruneFreeRects(out);
}

type PackMode = "near" | "short" | "area" | "topLeft";

interface PackCandidate {
    x: number;
    y: number;
    used: FreeRect;
    score: number[];
}

function betterPack(a: PackCandidate, b: PackCandidate): boolean {
    for (let i = 0; i < Math.min(a.score.length, b.score.length); i++) {
        if (a.score[i] !== b.score[i]) return a.score[i] < b.score[i];
    }
    return a.y < b.y || (a.y === b.y && a.x < b.x);
}

function clampPref(value: number, lo: number, hi: number): number {
    return Math.max(lo, Math.min(Math.max(lo, hi), value));
}

/**
 * Fast MaxRects-style packer: place expanded note boxes (size + gap) into the
 * bounds (expanded by gap on the right/bottom) around the immovable moving
 * note. Every candidate is a corner of a maximal free rectangle so placements
 * are valid by construction.
 */
function tryMaxRects(
    moving: LayoutRect,
    originals: LayoutRect[],
    order: number[],
    mode: PackMode,
    initialFree: FreeRect[],
    b: Bounds,
    gap: number,
): Array<{ x: number; y: number }> | null {
    const left = b.pad;
    const right = b.w - b.pad;
    const top = b.top + b.pad;
    const bottom = b.h - b.pad;
    let free = initialFree.map(r => ({ ...r }));
    const placed = new Array<{ x: number; y: number }>(originals.length);
    for (const idx of order) {
        const r = originals[idx];
        const bw = r.w + gap;
        const bh = r.h + gap;
        const prefX = clampPref(Math.round(r.x), left, right - r.w);
        const prefY = clampPref(Math.round(r.y), top, bottom - r.h);
        let best: PackCandidate | null = null;
        for (const f of free) {
            if (f.w < bw || f.h < bh) continue;
            const xs = f.w === bw ? [f.x] : [f.x, f.x + f.w - bw];
            const ys = f.h === bh ? [f.y] : [f.y, f.y + f.h - bh];
            for (const x of xs) {
                for (const y of ys) {
                    const used = { x, y, w: bw, h: bh };
                    const d2 = dist2(x, y, prefX, prefY);
                    let score: number[];
                    if (mode === "short") {
                        const shortSide = Math.min(f.w - bw, f.h - bh);
                        const longSide = Math.max(f.w - bw, f.h - bh);
                        score = [shortSide, longSide, d2, y, x];
                    } else if (mode === "area") {
                        score = [f.w * f.h - bw * bh, Math.min(f.w - bw, f.h - bh), d2, y, x];
                    } else if (mode === "topLeft") {
                        score = [y, x, d2];
                    } else {
                        score = [d2, y, x];
                    }
                    const cand: PackCandidate = { x, y, used, score };
                    if (!best || betterPack(cand, best)) best = cand;
                }
            }
        }
        if (!best) return null;
        placed[idx] = { x: best.x, y: best.y };
        free = splitFreeRects(free, best.used);
    }
    return placed;
}

/** Contact-corner backtracking fallback when greedy MaxRects misses a packing. */
function tryBacktrackPacking(
    moving: LayoutRect,
    originals: LayoutRect[],
    b: Bounds,
    gap: number,
    nodeLimit = 30_000,
): Array<{ x: number; y: number }> | null {
    const n = originals.length;
    const left = b.pad;
    const right = b.w - b.pad;
    const top = b.top + b.pad;
    const bottom = b.h - b.pad;
    const order = originals.map((_, i) => i).sort((i, j) => {
        const a = originals[i];
        const c = originals[j];
        return (c.w * c.h) - (a.w * a.h) || c.w - a.w || c.h - a.h || i - j;
    });
    const placed: LayoutRect[] = [{ ...moving }];
    const chosen = new Array<{ x: number; y: number }>(n);
    let nodes = 0;

    const dfs = (depth: number): boolean => {
        if (depth === n) return true;
        if (++nodes > nodeLimit) return false;
        const idx = order[depth];
        const r = originals[idx];
        if (r.w > right - left || r.h > bottom - top) return false;
        const prefX = clampPref(Math.round(r.x), left, right - r.w);
        const prefY = clampPref(Math.round(r.y), top, bottom - r.h);
        const xs = new Set<number>([left, Math.round(right - r.w)]);
        const ys = new Set<number>([top, Math.round(bottom - r.h)]);
        for (const p of placed) {
            xs.add(Math.round(p.x + p.w + gap));
            xs.add(Math.round(p.x - r.w - gap));
            xs.add(Math.round(p.x + p.w - r.w));
            xs.add(Math.round(p.x));
            ys.add(Math.round(p.y + p.h + gap));
            ys.add(Math.round(p.y - r.h - gap));
            ys.add(Math.round(p.y + p.h - r.h));
            ys.add(Math.round(p.y));
        }
        const cands: Array<{ x: number; y: number; d: number }> = [];
        for (const rawX of xs) {
            const x = Math.round(rawX);
            if (x < left || x + r.w > right) continue;
            for (const rawY of ys) {
                const y = Math.round(rawY);
                if (y < top || y + r.h > bottom) continue;
                const rect = { x, y, w: r.w, h: r.h };
                if (overlapsAny(rect, placed, gap)) continue;
                cands.push({ x, y, d: dist2(x, y, prefX, prefY) });
            }
        }
        cands.sort((a, c) => a.d - c.d || a.y - c.y || a.x - c.x);
        for (const pos of cands) {
            placed.push({ x: pos.x, y: pos.y, w: r.w, h: r.h });
            chosen[idx] = { x: pos.x, y: pos.y };
            if (dfs(depth + 1)) return true;
            placed.pop();
        }
        return false;
    };
    return dfs(0) ? chosen : null;
}

/**
 * Global fallback solver: pack every other note (not only those overlapping
 * the dragged one) inside bounds without overlaps. Tries fast MaxRects-style
 * packings in several orders/scoring modes, then contact-corner backtracking.
 * Returns null only when no placement is found inside the budget.
 */
function solvePacking(
    moving: LayoutRect,
    originals: LayoutRect[],
    b: Bounds,
    gap: number,
): Array<{ x: number; y: number }> | null {
    const n = originals.length;
    if (b.w <= 0 || b.h <= 0 || n === 0) return null;
    const left = b.pad;
    const right = b.w - b.pad;
    const top = b.top + b.pad;
    const bottom = b.h - b.pad;
    const binW = right - left;
    const binH = bottom - top;
    if (binW <= 0 || binH <= 0) return null;
    for (const r of originals) {
        if (r.w <= 0 || r.h <= 0 || r.w > binW || r.h > binH) return null;
    }

    // Expanded boxes: every note reserves gap space on its right/bottom so
    // non-overlapping expanded boxes imply a full gap on every side.
    const expandedBin: FreeRect = { x: left, y: top, w: binW + gap, h: binH + gap };
    const obstacle: FreeRect = { x: moving.x, y: moving.y, w: moving.w + gap, h: moving.h + gap };
    const initialFree = splitFreeRects([expandedBin], obstacle);

    const base = originals.map((_, i) => i);
    const orders: number[][] = [];
    const addOrder = (fn: (a: number, c: number) => number) => {
        const order = [...base].sort(fn);
        if (!orders.some(o => o.every((v, i) => v === order[i]))) orders.push(order);
    };
    addOrder((i, j) => originals[j].w * originals[j].h - originals[i].w * originals[i].h
        || originals[j].w - originals[i].w || originals[j].h - originals[i].h || i - j);
    addOrder((i, j) => originals[j].h - originals[i].h || originals[j].w - originals[i].w || i - j);
    addOrder((i, j) => originals[j].w - originals[i].w || originals[j].h - originals[i].h || i - j);
    addOrder((i, j) => Math.max(originals[j].w, originals[j].h) - Math.max(originals[i].w, originals[i].h)
        || originals[j].w * originals[j].h - originals[i].w * originals[i].h || i - j);
    addOrder((i, j) => originals[j].x - originals[i].x || originals[j].y - originals[i].y || i - j);
    addOrder((i, j) => i - j);

    const modes: PackMode[] = ["near", "short", "area", "topLeft"];
    for (const mode of modes) {
        for (const order of orders) {
            const packed = tryMaxRects(moving, originals, order, mode, initialFree, b, gap);
            if (packed) return packed;
        }
    }
    return tryBacktrackPacking(moving, originals, b, gap);
}

/**
 * Push every rect in `others` that overlaps `moving` clear of it, and keep
 * each pushed note clear of notes already placed earlier in the same pass.
 * Works in all directions (radial pushes, diagonal included); if an edge
 * blocks a push, notes slide along another axis or to the nearest free slot.
 * If the greedy pass cannot clear every overlap, a global backtracking solver
 * repacks all notes (moving the minimum-ish set) so dense layouts still end
 * up overlap-free whenever a packing exists.
 */
export interface ResolveOverlapsOptions {
    /** Allow the global repack solver when greedy pushes cannot clear everything. */
    repack?: boolean;
    /**
     * Only move notes that overlap the moving rect; existing overlaps between
     * other notes are left alone (keeps dragging local and fast even when
     * older saved positions are already stacked/overlapping).
     */
    local?: boolean;
}

export function resolveOverlaps(
    moving: LayoutRect,
    others: Array<{ id: string; rect: LayoutRect }>,
    bounds: { w: number; h: number; pad?: number; top?: number },
    gap = NOTE_GAP,
    passes = 4,
    opts: ResolveOverlapsOptions = {},
): PushResult {
    const original = others.map(o => ({ id: o.id, rect: { ...o.rect } }));
    const current = others.map(o => ({ id: o.id, rect: { ...o.rect } }));
    const b: Bounds = { w: bounds.w, h: bounds.h, pad: bounds.pad ?? 8, top: bounds.top ?? 0 };
    if (opts.local) {
        // Only notes touching the moving rect are pushed. Pre-existing overlaps
        // among other notes (e.g. older saved positions) are ignored so a drag
        // never cascades across the whole screen.
        const active = current.map((_, i) => rectsOverlap(moving, original[i].rect, gap));
        if (!active.some(Boolean)) return { moved: {}, unresolved: [] };
        for (let pass = 0; pass < passes; pass++) {
            let changed = false;
            for (let i = 0; i < current.length; i++) {
                if (!active[i]) continue;
                const item = current[i];
                const obstacles: LayoutRect[] = [moving];
                for (let j = 0; j < current.length; j++) {
                    if (j !== i) obstacles.push(current[j].rect);
                }
                const next = settleNote(item.rect, obstacles, b, gap);
                if (next.x !== Math.round(item.rect.x) || next.y !== Math.round(item.rect.y)) {
                    item.rect.x = next.x;
                    item.rect.y = next.y;
                    changed = true;
                }
            }
            if (!changed) break;
        }
        const unresolved: string[] = [];
        for (let i = 0; i < current.length; i++) {
            if (!active[i]) continue;
            let bad = rectsOverlap(moving, current[i].rect, gap);
            for (let j = 0; !bad && j < current.length; j++) {
                if (j !== i && rectsOverlap(current[i].rect, current[j].rect, gap)) bad = true;
            }
            if (bad) unresolved.push(current[i].id);
        }
        const moved: Record<string, { x: number; y: number }> = {};
        for (let i = 0; i < current.length; i++) {
            if (current[i].rect.x !== original[i].rect.x || current[i].rect.y !== original[i].rect.y) {
                moved[current[i].id] = { x: current[i].rect.x, y: current[i].rect.y };
            }
        }
        return { moved, unresolved };
    }
    for (let pass = 0; pass < passes; pass++) {
        let changed = false;
        for (let i = 0; i < current.length; i++) {
            const item = current[i];
            // The dragged note is immovable; each pushed note is also kept
            // clear of notes already placed earlier in this pass.
            const obstacles: LayoutRect[] = [moving];
            for (let j = 0; j < i; j++) obstacles.push(current[j].rect);
            const next = settleNote(item.rect, obstacles, b, gap);
            if (next.x !== Math.round(item.rect.x) || next.y !== Math.round(item.rect.y)) {
                item.rect.x = next.x;
                item.rect.y = next.y;
                changed = true;
            }
        }
        if (!changed) break;
    }
    if (opts.repack !== false && !allClear(moving, current.map(c => c.rect), gap)) {
        const solved = solvePacking(moving, original.map(o => o.rect), b, gap);
        if (solved) {
            for (let i = 0; i < current.length; i++) {
                current[i].rect.x = solved[i].x;
                current[i].rect.y = solved[i].y;
            }
        }
    }
    const unresolved: string[] = [];
    for (let i = 0; i < current.length; i++) {
        let bad = rectsOverlap(moving, current[i].rect, gap);
        for (let j = 0; !bad && j < current.length; j++) {
            if (i !== j && rectsOverlap(current[i].rect, current[j].rect, gap)) bad = true;
        }
        if (bad) unresolved.push(current[i].id);
    }
    const moved: Record<string, { x: number; y: number }> = {};
    for (let i = 0; i < current.length; i++) {
        if (current[i].rect.x !== original[i].rect.x || current[i].rect.y !== original[i].rect.y) {
            moved[current[i].id] = { x: current[i].rect.x, y: current[i].rect.y };
        }
    }
    return { moved, unresolved };
}
