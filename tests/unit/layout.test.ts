import { describe, expect, it } from "vitest";
import {
    clampRectOrigin,
    NOTE_GAP,
    pushOut,
    rectsOverlap,
    resolveOverlaps,
    type LayoutRect,
} from "../../src/userplugins/memosNotes/layout.ts";

const rect = (x: number, y: number, w = 100, h = 40): LayoutRect => ({ x, y, w, h });

describe("rectsOverlap", () => {
    it("detects overlapping and separated rects", () => {
        expect(rectsOverlap(rect(0, 0), rect(50, 10))).toBe(true);
        expect(rectsOverlap(rect(0, 0), rect(100, 0))).toBe(false);
        expect(rectsOverlap(rect(0, 0), rect(0, 40))).toBe(false);
    });

    it("treats rects within the gap as overlapping when a gap is requested", () => {
        expect(rectsOverlap(rect(0, 0), rect(100, 0), NOTE_GAP)).toBe(true);
        expect(rectsOverlap(rect(0, 0), rect(100 + NOTE_GAP, 0), NOTE_GAP)).toBe(false);
    });

    it("ignores zero-sized rects (unlaid-out rows)", () => {
        expect(rectsOverlap(rect(0, 0, 0, 0), rect(0, 0))).toBe(false);
        expect(rectsOverlap(rect(0, 0), rect(0, 0, 0, 10))).toBe(false);
    });
});

describe("pushOut", () => {
    it("returns zero when nothing overlaps", () => {
        expect(pushOut(rect(0, 0), rect(500, 500))).toEqual({ x: 0, y: 0 });
    });

    it("pushes down when the moving rect is above the other", () => {
        const moving = rect(0, 0); // centre y 20
        const other = rect(0, 30); // centre y 50, overlaps by 10
        expect(pushOut(moving, other)).toEqual({ x: 0, y: 40 + NOTE_GAP - 30 });
    });

    it("pushes up when the moving rect is below the other", () => {
        const moving = rect(0, 30);
        const other = rect(0, 0);
        expect(pushOut(moving, other)).toEqual({ x: 0, y: -(40 + NOTE_GAP - 30) });
    });

    it("pushes sideways when horizontal separation is cheaper", () => {
        const moving = rect(0, 0, 100, 100);
        const other = rect(95, 0, 100, 100);
        // Same vertical centre: pure horizontal push right/left.
        expect(pushOut(moving, other)).toEqual({ x: 100 + NOTE_GAP - 95, y: 0 });
        expect(pushOut(moving, rect(-95, 0, 100, 100))).toEqual({ x: -(100 + NOTE_GAP - 95), y: 0 });
    });

    it("pushes diagonally away from the moving centre in all four quadrants", () => {
        const moving = rect(0, 0, 100, 100);
        // other is right + slightly below -> down-right
        expect(pushOut(moving, rect(95, 20, 100, 100))).toEqual({ x: 15, y: 4 });
        // right + slightly above -> up-right
        expect(pushOut(moving, rect(95, -20, 100, 100))).toEqual({ x: 15, y: -4 });
        // left + below -> down-left
        expect(pushOut(moving, rect(-95, 20, 100, 100))).toEqual({ x: -15, y: 4 });
        // left + above -> up-left
        expect(pushOut(moving, rect(-95, -20, 100, 100))).toEqual({ x: -15, y: -4 });
    });

    it("pushes upward when the other note is above the moving note", () => {
        const moving = rect(0, 30);
        expect(pushOut(moving, rect(0, 0))).toEqual({ x: 0, y: -(40 + NOTE_GAP - 30) });
        // slight horizontal offset still pushes mostly up, not down
        const diag = pushOut(moving, rect(10, 0));
        expect(diag.y).toBeLessThan(0);
        expect(diag.x).toBeGreaterThan(0);
    });

    it("prefers pushing down on a dead-centre tie", () => {
        expect(pushOut(rect(0, 0), rect(0, 0))).toEqual({ x: 0, y: 40 + NOTE_GAP });
    });
});

describe("clampRectOrigin", () => {
    it("keeps a rect inside content bounds with padding", () => {
        expect(clampRectOrigin(rect(-50, 900, 100, 50), 400, 600)).toEqual({ x: 8, y: 600 - 50 - 8 });
        expect(clampRectOrigin(rect(390, 590, 100, 50), 400, 600)).toEqual({ x: 292, y: 542 });
    });

    it("clamps against the visible viewport top when scrolled", () => {
        // Viewport starts at content y=300 and ends at 600.
        expect(clampRectOrigin(rect(-50, 50, 100, 50), 400, 600, 8, 300)).toEqual({ x: 8, y: 308 });
        expect(clampRectOrigin(rect(10, 900, 100, 50), 400, 600, 8, 300)).toEqual({ x: 10, y: 542 });
    });

    it("leaves coordinates alone when bounds are unknown", () => {
        expect(clampRectOrigin(rect(123, -45, 10, 10), 0, 0)).toEqual({ x: 123, y: -45 });
    });
});

describe("resolveOverlaps", () => {
    it("moves a single overlapping note clear of the moving rect", () => {
        const { moved } = resolveOverlaps(rect(0, 0), [{ id: "b", rect: rect(0, 30) }], { w: 800, h: 900 });
        // x is clamped to the 8px edge padding; y clears the padded overlap.
        expect(moved).toEqual({ b: { x: 8, y: 50 } });
    });

    it("scatters neighbours sideways and diagonally, not only downward", () => {
        const moving = rect(250, 100, 100, 40);
        const others = [
            { id: "right", rect: rect(330, 100, 100, 40) },
            { id: "left", rect: rect(170, 100, 100, 40) },
            { id: "upleft", rect: rect(190, 80, 100, 40) },
            { id: "downright", rect: rect(310, 120, 100, 40) },
        ];
        const { moved } = resolveOverlaps(moving, others, { w: 800, h: 900 });
        expect(moved.right.x).toBeGreaterThan(330); // pushed right
        expect(moved.right.y).toBe(100);
        expect(moved.left.x).toBeLessThan(170); // pushed left
        expect(moved.left.y).toBe(100);
        expect(moved.upleft.x).toBeLessThan(190); // pushed up-left
        expect(moved.upleft.y).toBeLessThan(80);
        expect(moved.downright.x).toBeGreaterThan(310); // pushed down-right
        expect(moved.downright.y).toBeGreaterThan(120);
        // Nothing overlaps after the scatter, and everything stays in bounds.
        const final = others.map(o => ({ id: o.id, rect: { ...o.rect, ...(moved[o.id] ?? {}) } }));
        for (const f of final) {
            expect(rectsOverlap(f.rect, moving, NOTE_GAP)).toBe(false);
            expect(f.rect.x).toBeGreaterThanOrEqual(8);
            expect(f.rect.y).toBeGreaterThanOrEqual(8);
        }
        for (let a = 0; a < final.length; a++) {
            for (let b = a + 1; b < final.length; b++) {
                expect(rectsOverlap(final[a].rect, final[b].rect, NOTE_GAP)).toBe(false);
            }
        }
    });

    it("resolves edge-blocked pushes without leaving overlaps", () => {
        // Moving at the left edge: an overlapping note cannot be pushed further
        // left, so the solver slides it up/down/right instead of leaving it stuck.
        const moving = rect(8, 100, 100, 40);
        const others = [
            { id: "near", rect: rect(8, 100, 100, 40) },
            { id: "below", rect: rect(8, 130, 100, 40) },
        ];
        const { moved } = resolveOverlaps(moving, others, { w: 400, h: 500 });
        const final = others.map(o => ({ id: o.id, rect: { ...o.rect, ...(moved[o.id] ?? {}) } }));
        for (const f of final) {
            expect(rectsOverlap(f.rect, moving, NOTE_GAP)).toBe(false);
            expect(f.rect.x).toBeGreaterThanOrEqual(8);
            expect(f.rect.y).toBeGreaterThanOrEqual(8);
            expect(f.rect.x + f.rect.w).toBeLessThanOrEqual(392);
            expect(f.rect.y + f.rect.h).toBeLessThanOrEqual(492);
        }
        expect(rectsOverlap(final[0].rect, final[1].rect, NOTE_GAP)).toBe(false);
    });

    it("never leaves random overlapping notes overlapping or out of bounds", () => {
        // Deterministic LCG so failures are reproducible.
        let seed = 0x1234abcd;
        const rand = () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed / 0x100000000;
        };
        const bounds = { w: 800, h: 900, pad: 8 };
        const make = (wMax: number, hMax: number) => {
            const rect0 = {
                x: Math.floor(rand() * 800),
                y: Math.floor(rand() * 900),
                w: 200 + Math.floor(rand() * wMax),
                h: 40 + Math.floor(rand() * hMax),
            };
            return { ...rect0, ...clampRectOrigin(rect0, bounds.w, bounds.h, bounds.pad, 0) };
        };
        for (let i = 0; i < 120; i++) {
            const moving = make(200, 60);
            const others = Array.from({ length: 1 + Math.floor(rand() * 4) }, (_, j) => ({ id: String(j), rect: make(200, 40) }));
            const { moved } = resolveOverlaps(moving, others, bounds, NOTE_GAP);
            const final = others.map(o => ({ id: o.id, rect: { ...o.rect, ...(moved[o.id] ?? {}) } }));
            for (const f of final) {
                expect(rectsOverlap(f.rect, moving, NOTE_GAP)).toBe(false);
                expect(f.rect.x).toBeGreaterThanOrEqual(bounds.pad);
                expect(f.rect.y).toBeGreaterThanOrEqual(bounds.pad);
                expect(f.rect.x + f.rect.w).toBeLessThanOrEqual(bounds.w - bounds.pad);
                expect(f.rect.y + f.rect.h).toBeLessThanOrEqual(bounds.h - bounds.pad);
            }
            for (let a = 0; a < final.length; a++) {
                for (let b = a + 1; b < final.length; b++) {
                    expect(rectsOverlap(final[a].rect, final[b].rect, NOTE_GAP)).toBe(false);
                }
            }
        }
    });

    it("does not touch notes that already sit clear of the moving rect", () => {
        const { moved } = resolveOverlaps(rect(0, 0), [{ id: "b", rect: rect(0, 200) }], { w: 800, h: 900 });
        expect(moved).toEqual({});
    });

    it("pushes chained notes out of each other's way and clamps to bounds", () => {
        const others = [
            { id: "b", rect: rect(0, 30) },
            { id: "c", rect: rect(0, 60) },
        ];
        const { moved } = resolveOverlaps(rect(0, 0), others, { w: 800, h: 900 });
        // b lands at y=50 which overlaps c at 60..100, so c is pushed below b.
        expect(moved.b).toEqual({ x: 8, y: 50 });
        expect(moved.c).toEqual({ x: 8, y: 50 + 40 + NOTE_GAP });
    });

    it("clamps pushed notes to the scrolled visible viewport", () => {
        const { moved } = resolveOverlaps(rect(0, 250, 100, 40), [{ id: "b", rect: rect(0, 280, 100, 40) }], { w: 800, h: 900, top: 300 });
        expect(moved).toEqual({ b: { x: 8, y: 308 } });
    });

    it("clamps pushes against the bottom and right edges", () => {
        const moving = rect(360, 850, 100, 40);
        const other = rect(360, 850, 100, 40);
        const { moved, unresolved } = resolveOverlaps(moving, [{ id: "b", rect: other }], { w: 500, h: 900, pad: 8 });
        expect(unresolved).toEqual([]);
        expect(moved.b).toBeTruthy();
        const final = { ...other, ...moved.b };
        expect(rectsOverlap(final, moving, NOTE_GAP)).toBe(false);
        expect(final.x).toBeGreaterThanOrEqual(8);
        expect(final.x).toBeLessThanOrEqual(500 - 100 - 8);
        expect(final.y).toBeLessThanOrEqual(900 - 40 - 8);
    });

    it("reflows a dense floating layout instead of leaving a note on top of the dragged one", () => {
        // Regression: greedy per-note placement trapped notes between a stationary
        // note and the dragged note, returning an overlap even though a valid
        // arrangement exists.
        const moving = rect(120, 240, 340, 80);
        const others = [
            { id: "A", rect: rect(120, 60, 340, 80) },
            { id: "B", rect: rect(120, 200, 340, 80) },
            { id: "C", rect: rect(120, 320, 340, 80) },
        ];
        const bounds = { w: 600, h: 520, pad: 8 };
        const gap = 20; // DRAG_PUSH_PAD used by the UI while dragging
        const { moved, unresolved } = resolveOverlaps(moving, others, bounds, gap);
        expect(unresolved).toEqual([]);
        const final = others.map(o => ({ id: o.id, rect: { ...o.rect, ...(moved[o.id] ?? {}) } }));
        for (const f of final) {
            expect(rectsOverlap(f.rect, moving, gap)).toBe(false);
            expect(f.rect.x).toBeGreaterThanOrEqual(8);
            expect(f.rect.y).toBeGreaterThanOrEqual(8);
            expect(f.rect.x + f.rect.w).toBeLessThanOrEqual(bounds.w - 8);
            expect(f.rect.y + f.rect.h).toBeLessThanOrEqual(bounds.h - 8);
        }
        for (let a = 0; a < final.length; a++) {
            for (let b = a + 1; b < final.length; b++) {
                expect(rectsOverlap(final[a].rect, final[b].rect, gap)).toBe(false);
            }
        }
    });

    it("leaves dense all-floating layouts overlap-free with the drag push pad", () => {
        let seed = 0x51f15e;
        const rand = () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed / 0x100000000;
        };
        const bounds = { w: 600, h: 520, pad: 8 };
        const gap = 20;
        const W = 340, H = 80;
        const randX = () => Math.round(8 + rand() * (bounds.w - W - 16));
        const randY = () => Math.round(8 + rand() * (bounds.h - H - 16));
        for (let i = 0; i < 60; i++) {
            const moving = rect(randX(), randY(), W, H);
            // Four notes (dragged + 3) always fit in one 340px column at any y;
            // five only fit when the dragged note's y happens to align.
            const count = 3;
            const others = Array.from({ length: count }, (_, j) => ({
                id: `n${j}`,
                rect: rect(randX(), randY(), W, H),
            }));
            const { moved, unresolved } = resolveOverlaps(moving, others, bounds, gap);
            expect(unresolved).toEqual([]);
            const final = others.map(o => ({ id: o.id, rect: { ...o.rect, ...(moved[o.id] ?? {}) } }));
            for (const f of final) {
                expect(rectsOverlap(f.rect, moving, gap)).toBe(false);
                expect(f.rect.x).toBeGreaterThanOrEqual(8);
                expect(f.rect.y).toBeGreaterThanOrEqual(8);
                expect(f.rect.x + f.rect.w).toBeLessThanOrEqual(bounds.w - 8);
                expect(f.rect.y + f.rect.h).toBeLessThanOrEqual(bounds.h - 8);
            }
            for (let a = 0; a < final.length; a++) {
                for (let b = a + 1; b < final.length; b++) {
                    expect(rectsOverlap(final[a].rect, final[b].rect, gap)).toBe(false);
                }
            }
        }
    });

    it("reports unresolved ids only when notes physically cannot fit", () => {
        const moving = rect(100, 100, 400, 300);
        const others = [{ id: "big", rect: rect(100, 100, 400, 300) }];
        const { unresolved } = resolveOverlaps(moving, others, { w: 600, h: 520, pad: 8 }, NOTE_GAP);
        expect(unresolved).toEqual(["big"]);
    });

    it("repacks the dense 8-neighbour regression quickly with no unresolved notes", () => {
        const moving = rect(183, 153, 200, 70);
        const others = [
            { id: "n0", rect: rect(74, 32, 200, 70) },
            { id: "n1", rect: rect(144, 286, 200, 70) },
            { id: "n2", rect: rect(17, 17, 200, 70) },
            { id: "n3", rect: rect(69, 142, 200, 70) },
            { id: "n4", rect: rect(59, 417, 200, 70) },
            { id: "n5", rect: rect(193, 15, 200, 70) },
            { id: "n6", rect: rect(179, 374, 200, 70) },
            { id: "n7", rect: rect(189, 79, 200, 70) },
        ];
        const bounds = { w: 600, h: 520, pad: 8 };
        const t0 = performance.now();
        const { moved, unresolved } = resolveOverlaps(moving, others, bounds, 10);
        const elapsed = performance.now() - t0;
        expect(unresolved).toEqual([]);
        expect(elapsed).toBeLessThan(500);
        const final = others.map(o => ({ id: o.id, rect: { ...o.rect, ...(moved[o.id] ?? {}) } }));
        for (const f of final) {
            expect(rectsOverlap(f.rect, moving, 10), f.id).toBe(false);
            expect(f.rect.x).toBeGreaterThanOrEqual(8);
            expect(f.rect.y).toBeGreaterThanOrEqual(8);
            expect(f.rect.x + f.rect.w).toBeLessThanOrEqual(bounds.w - 8);
            expect(f.rect.y + f.rect.h).toBeLessThanOrEqual(bounds.h - 8);
        }
        for (let a = 0; a < final.length; a++) {
            for (let b = a + 1; b < final.length; b++) {
                expect(rectsOverlap(final[a].rect, final[b].rect, 10), `${final[a].id}/${final[b].id}`).toBe(false);
            }
        }
    });

    it("local mode only pushes notes overlapping the moving rect and ignores pre-existing overlaps", () => {
        const moving = rect(0, 0, 100, 40);
        const others = [
            { id: "hit", rect: rect(0, 30, 100, 40) },
            // These two are already stacked on each other, far from the moving rect.
            { id: "pileA", rect: rect(400, 400, 100, 40) },
            { id: "pileB", rect: rect(400, 400, 100, 40) },
        ];
        const { moved, unresolved } = resolveOverlaps(moving, others, { w: 800, h: 900 }, NOTE_GAP, 4, {
            repack: false,
            local: true,
        });
        expect(Object.keys(moved)).toEqual(["hit"]);
        expect(unresolved).toEqual([]);
        expect(rectsOverlap({ ...others[0].rect, ...moved.hit }, moving, NOTE_GAP)).toBe(false);
        // The unrelated stack stays exactly where it was.
        expect(moved.pileA).toBeUndefined();
        expect(moved.pileB).toBeUndefined();
    });

    it("local mode stays fast when many notes are pre-stacked at one spot", () => {
        const moving = rect(10, 10, 100, 40);
        const others = [
            { id: "hit", rect: rect(10, 30, 100, 40) },
            ...Array.from({ length: 60 }, (_, i) => ({
                id: `stack${i}`,
                rect: rect(500, 500, 300, 48),
            })),
        ];
        const t0 = performance.now();
        const { moved, unresolved } = resolveOverlaps(moving, others, { w: 1273, h: 838, pad: 8 }, 20, 4, {
            repack: false,
            local: true,
        });
        const elapsed = performance.now() - t0;
        expect(Object.keys(moved)).toEqual(["hit"]);
        expect(unresolved).toEqual([]);
        expect(elapsed).toBeLessThan(100);
    });

    it("local mode reports an overlapping note as unresolved when it cannot fit", () => {
        const moving = rect(100, 100, 400, 300);
        const others = [{ id: "big", rect: rect(100, 100, 400, 300) }];
        const { unresolved } = resolveOverlaps(moving, others, { w: 600, h: 520, pad: 8 }, NOTE_GAP, 4, { local: true });
        expect(unresolved).toEqual(["big"]);
    });

    it("packs seeded dense 8-10 note layouts that have room, within a tight time budget", () => {
        const bounds = { w: 600, h: 520, pad: 8 };
        const gap = 10;
        const left = 8, right = 592, top = 8, bottom = 512;
        const innerW = right - left;
        const makeRand = (seed: number) => {
            let s = seed >>> 0;
            return () => {
                s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
                return s / 0x100000000;
            };
        };
        const hiddenLayout = (rand: () => number, count: number, equal: boolean) => {
            const items: LayoutRect[] = [];
            if (equal) {
                const w = 200, h = 70;
                for (let i = 0; i < count; i++) {
                    items.push({ x: left + (i % 2) * (w + gap), y: top + Math.floor(i / 2) * (h + gap), w, h });
                }
                return items;
            }
            let y = top;
            while (items.length < count) {
                const remaining = count - items.length;
                const cols = Math.min(2, remaining);
                let used = 0;
                const widths: number[] = [];
                for (let c = 0; c < cols; c++) {
                    const maxW = Math.floor((innerW - used - (cols - 1 - c) * gap) / (cols - c));
                    const minW = Math.min(160, maxW);
                    widths.push(Math.max(minW, Math.round(minW + rand() * Math.max(0, Math.min(maxW, 280) - minW))));
                    used += widths[c] + gap;
                }
                const h = Math.round(55 + rand() * 30);
                let x = left;
                for (const w of widths) {
                    if (items.length >= count) break;
                    items.push({ x, y, w, h });
                    x += w + gap;
                }
                y += h + gap;
            }
            return items;
        };

        const start = performance.now();
        for (let seed = 1; seed <= 36; seed++) {
            const rand = makeRand(seed * 7919);
            const count = 8 + (seed % 3);
            const hidden = hiddenLayout(rand, count, seed % 2 === 0);
            const movingIdx = Math.floor(rand() * count);
            const moving = { ...hidden[movingIdx] };
            const others = hidden
                .map((r, i) => i === movingIdx ? null : {
                    id: `n${i}`,
                    rect: {
                        ...r,
                        x: Math.round(left + rand() * (bounds.w - 16 - r.w)),
                        y: Math.round(top + rand() * (bounds.h - 16 - r.h)),
                    },
                })
                .filter((o): o is { id: string; rect: LayoutRect } => o !== null);
            const { moved, unresolved } = resolveOverlaps(moving, others, bounds, gap);
            expect(unresolved, `seed ${seed}`).toEqual([]);
            const final = others.map(o => ({ id: o.id, rect: { ...o.rect, ...(moved[o.id] ?? {}) } }));
            for (const f of final) {
                expect(rectsOverlap(f.rect, moving, gap), `seed ${seed} ${f.id}`).toBe(false);
                expect(f.rect.x, `seed ${seed} ${f.id}`).toBeGreaterThanOrEqual(left);
                expect(f.rect.y, `seed ${seed} ${f.id}`).toBeGreaterThanOrEqual(top);
                expect(f.rect.x + f.rect.w, `seed ${seed} ${f.id}`).toBeLessThanOrEqual(right);
                expect(f.rect.y + f.rect.h, `seed ${seed} ${f.id}`).toBeLessThanOrEqual(bottom);
            }
            for (let a = 0; a < final.length; a++) {
                for (let b = a + 1; b < final.length; b++) {
                    expect(rectsOverlap(final[a].rect, final[b].rect, gap), `seed ${seed} ${a}/${b}`).toBe(false);
                }
            }
        }
        expect(performance.now() - start).toBeLessThan(2000);
    });
});
