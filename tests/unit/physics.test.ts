import { describe, expect, it } from "vitest";
import {
    DEFAULT_PHYSICS,
    beginDrag,
    createBody,
    dragTo,
    endDrag,
    isSettled,
    offsetDistance,
    rubberBand,
    stepBody,
    type PhysicsConfig,
} from "../../src/userplugins/memosNotes/physics.ts";

describe("physics", () => {
    it("has sane default parameters", () => {
        expect(DEFAULT_PHYSICS).toEqual({ stiffness: 170, damping: 15, maxDrag: 140, overshoot: 36, maxVelocity: 1600 });
    });

    it("rubberBand is identity within maxDrag", () => {
        expect(rubberBand(0, 0)).toEqual({ x: 0, y: 0 });
        expect(rubberBand(100, 0)).toEqual({ x: 100, y: 0 });
        expect(rubberBand(0, -140)).toEqual({ x: 0, y: -140 });
        const p = rubberBand(60, 80); // dist 100
        expect(p).toEqual({ x: 60, y: 80 });
    });

    it("rubberBand resists past maxDrag and asymptotes at maxDrag + overshoot", () => {
        const d1 = rubberBand(300, 0);
        const d2 = rubberBand(3000, 0);
        const d3 = rubberBand(1e9, 0);
        expect(d1.x).toBeGreaterThan(140);
        expect(d1.x).toBeLessThan(176);
        expect(d2.x).toBeGreaterThan(d1.x);
        expect(d3.x).toBeLessThanOrEqual(140 + 36 + 1e-6);
        expect(d3.x).toBeGreaterThan(140 + 36 - 0.01);
        // direction preserved
        const neg = rubberBand(-300, 0);
        expect(neg.x).toBeLessThan(-140);
        const diag = rubberBand(300, 300);
        expect(diag.x).toBeCloseTo(diag.y, 9);
        expect(Math.hypot(diag.x, diag.y)).toBeLessThanOrEqual(176);
    });

    it("dragTo follows the target and clamps velocity to maxVelocity", () => {
        const body = createBody();
        beginDrag(body);
        dragTo(body, 50, 0, 16);
        expect(body.x).toBe(50);
        expect(body.y).toBe(0);
        expect(body.vx).toBeGreaterThan(0);

        const fast = createBody();
        beginDrag(fast);
        dragTo(fast, 500, 0, 4); // 500px in 4ms would be huge velocity
        expect(Math.hypot(fast.vx, fast.vy)).toBeLessThanOrEqual(DEFAULT_PHYSICS.maxVelocity + 1e-6);
        expect(fast.x).toBeLessThanOrEqual(176);
    });

    it("dragTo ignores non-finite moves safely", () => {
        const body = createBody();
        beginDrag(body);
        dragTo(body, 10, 0, 16);
        dragTo(body, NaN, 0, 16);
        expect(Number.isFinite(body.x)).toBe(true);
        expect(Number.isFinite(body.vx)).toBe(true);
    });

    it("stepBody springs back to exact rest", () => {
        const body = createBody();
        beginDrag(body);
        dragTo(body, 120, -60, 16);
        endDrag(body);
        expect(isSettled(body)).toBe(false);
        expect(offsetDistance(body)).toBeGreaterThan(100);

        let t = 0;
        for (let i = 0; i < 600 && !isSettled(body); i++) {
            stepBody(body, 16);
            t += 16;
            expect(Number.isFinite(body.x)).toBe(true);
            expect(Number.isFinite(body.y)).toBe(true);
        }
        expect(isSettled(body)).toBe(true);
        expect(body.x).toBe(0);
        expect(body.y).toBe(0);
        expect(body.vx).toBe(0);
        expect(body.vy).toBe(0);
        expect(t).toBeLessThan(4000);
    });

    it("spring visibly overshoots / oscillates with default damping", () => {
        const body = createBody();
        body.x = 100;
        body.dragging = false;
        let minX = Infinity;
        let maxX = -Infinity;
        for (let i = 0; i < 120; i++) {
            stepBody(body, 16);
            minX = Math.min(minX, body.x);
            maxX = Math.max(maxX, body.x);
        }
        expect(minX).toBeLessThan(-0.5); // overshoot past rest
        expect(maxX).toBeGreaterThan(0);
    });

    it("stepBody clamps large dt and ignores invalid dt while dragging", () => {
        const body = createBody();
        body.x = 100;
        stepBody(body, 1000);
        expect(Math.abs(body.x)).toBeLessThan(100);
        const before = { x: body.x, vx: body.vx };
        stepBody(body, 0);
        stepBody(body, -5);
        stepBody(body, NaN);
        expect({ x: body.x, vx: body.vx }).toEqual(before);

        const dragging = createBody();
        dragging.x = 40;
        beginDrag(dragging);
        stepBody(dragging, 16);
        expect(dragging.x).toBe(40);
        expect(dragging.vx).toBe(0);
    });

    it("recovers from absurd initial conditions without NaN", () => {
        const body = createBody();
        body.x = 1e6;
        body.vx = -1e9;
        for (let i = 0; i < 300; i++) stepBody(body, 64);
        expect(Number.isFinite(body.x)).toBe(true);
        expect(Number.isFinite(body.y)).toBe(true);
    });

    it("is stable across many configs", () => {
        const cfgs: PhysicsConfig[] = [
            { stiffness: 50, damping: 2, maxDrag: 100, overshoot: 20, maxVelocity: 500 },
            { stiffness: 400, damping: 60, maxDrag: 200, overshoot: 50, maxVelocity: 3000 },
            { stiffness: 1, damping: 0.1, maxDrag: 50, overshoot: 10, maxVelocity: 100 },
        ];
        for (const cfg of cfgs) {
            const b = createBody();
            b.x = 80;
            b.y = -30;
            for (let i = 0; i < 30_000 && !isSettled(b); i++) stepBody(b, 16, cfg);
            expect(isSettled(b), JSON.stringify(cfg)).toBe(true);
            expect(Number.isFinite(b.x), JSON.stringify(cfg)).toBe(true);
            expect(Math.abs(b.x)).toBeLessThan(0.05);
            expect(Math.abs(b.y)).toBeLessThan(0.05);
        }
    });

    it("beginDrag/endDrag toggle the dragging flag", () => {
        const b = createBody();
        expect(b).toEqual({ x: 0, y: 0, vx: 0, vy: 0, dragging: false });
        beginDrag(b);
        expect(b.dragging).toBe(true);
        expect(isSettled(b)).toBe(false);
        endDrag(b);
        expect(isSettled(b)).toBe(true);
    });
});
