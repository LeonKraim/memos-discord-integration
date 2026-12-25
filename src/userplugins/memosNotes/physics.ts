/**
 * Floaty bubble physics: a 2D damped spring anchored at the bubble's rest
 * position. Dragging moves the bubble under the pointer with rubber-band
 * resistance past maxDrag; releasing keeps the pointer's momentum and lets the
 * spring carry the bubble home with a soft overshoot.
 */

export interface PhysicsConfig {
    /** Spring constant (1/s^2). Higher = snappier return. */
    stiffness: number;
    /** Damping coefficient (1/s). Lower = more wobble. */
    damping: number;
    /** Offset (px) reachable 1:1 before rubber-band resistance kicks in. */
    maxDrag: number;
    /** Rubber-band asymptote (px) beyond maxDrag. */
    overshoot: number;
    /** Max speed (px/s) kept on release. */
    maxVelocity: number;
}

export const DEFAULT_PHYSICS: PhysicsConfig = {
    stiffness: 170,
    damping: 15,
    maxDrag: 140,
    overshoot: 36,
    maxVelocity: 1600,
};

export interface BubbleBody {
    x: number;
    y: number;
    vx: number;
    vy: number;
    dragging: boolean;
}

export function createBody(): BubbleBody {
    return { x: 0, y: 0, vx: 0, vy: 0, dragging: false };
}

/** Soft rubber-band clamp: linear up to maxDrag, asymptotically capped at maxDrag + overshoot. */
export function rubberBand(x: number, y: number, cfg: PhysicsConfig = DEFAULT_PHYSICS): { x: number; y: number } {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { x: 0, y: 0 };
    const dist = Math.hypot(x, y);
    if (dist <= cfg.maxDrag || dist === 0) return { x, y };
    const extra = dist - cfg.maxDrag;
    // Exponential ease-out: approaches overshoot but never exceeds it.
    const eased = cfg.maxDrag + cfg.overshoot * (1 - Math.exp(-extra / 90));
    const scale = eased / dist;
    return { x: x * scale, y: y * scale };
}

/** Integration substep (seconds). Semi-implicit Euler on a damped spring toward (0,0). */
function substep(body: BubbleBody, h: number, cfg: PhysicsConfig): void {
    const ax = -cfg.stiffness * body.x - cfg.damping * body.vx;
    const ay = -cfg.stiffness * body.y - cfg.damping * body.vy;
    body.vx += ax * h;
    body.vy += ay * h;
    body.x += body.vx * h;
    body.y += body.vy * h;
}

/**
 * Advance the body by dtMs milliseconds. While dragging the body is driven by
 * dragTo() instead. Mutates and returns `body`.
 */
export function stepBody(body: BubbleBody, dtMs: number, cfg: PhysicsConfig = DEFAULT_PHYSICS): BubbleBody {
    if (body.dragging) return body;
    if (!Number.isFinite(dtMs) || dtMs <= 0) return body;
    const clamped = Math.min(dtMs, 64);
    const steps = Math.max(1, Math.ceil(clamped / 8));
    const h = clamped / 1000 / steps;
    for (let i = 0; i < steps; i++) {
        substep(body, h, cfg);
        if (!Number.isFinite(body.x) || !Number.isFinite(body.vx) || !Number.isFinite(body.y) || !Number.isFinite(body.vy)) {
            // Numerical blow-up guard (should never happen with sane configs).
            body.x = 0; body.y = 0; body.vx = 0; body.vy = 0;
            break;
        }
    }
    const posEps = 0.05;
    const velEps = 0.5;
    if (Math.abs(body.x) < posEps && Math.abs(body.vx) < velEps) { body.x = 0; body.vx = 0; }
    if (Math.abs(body.y) < posEps && Math.abs(body.vy) < velEps) { body.y = 0; body.vy = 0; }
    return body;
}

/** Move the body to a dragged offset, deriving velocity from the movement (for release momentum). */
export function dragTo(body: BubbleBody, x: number, y: number, dtMs: number, cfg: PhysicsConfig = DEFAULT_PHYSICS): BubbleBody {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return body;
    const target = rubberBand(x, y, cfg);
    const dt = Math.max(dtMs, 4) / 1000;
    let vx = (target.x - body.x) / dt;
    let vy = (target.y - body.y) / dt;
    const speed = Math.hypot(vx, vy);
    if (speed > cfg.maxVelocity) {
        const k = cfg.maxVelocity / speed;
        vx *= k;
        vy *= k;
    }
    // Blend with existing velocity a little so jittery pointers stay smooth.
    body.vx = Number.isFinite(vx) ? body.vx * 0.2 + vx * 0.8 : 0;
    body.vy = Number.isFinite(vy) ? body.vy * 0.2 + vy * 0.8 : 0;
    body.x = target.x;
    body.y = target.y;
    return body;
}

export function beginDrag(body: BubbleBody): BubbleBody {
    body.dragging = true;
    body.vx = 0;
    body.vy = 0;
    return body;
}

export function endDrag(body: BubbleBody): BubbleBody {
    body.dragging = false;
    return body;
}

export function isSettled(body: BubbleBody): boolean {
    return !body.dragging && body.x === 0 && body.y === 0 && body.vx === 0 && body.vy === 0;
}

export function offsetDistance(body: BubbleBody): number {
    return Math.hypot(body.x, body.y);
}
