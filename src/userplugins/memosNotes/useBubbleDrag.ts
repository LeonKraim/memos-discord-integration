import { useCallback, useEffect, useRef, useState } from "@webpack/common";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
    beginDrag,
    createBody,
    DEFAULT_PHYSICS,
    dragTo,
    endDrag,
    isSettled,
    rubberBand,
    stepBody,
    type BubbleBody,
    type PhysicsConfig,
} from "./physics";

const raf: (cb: (t: number) => void) => number =
    typeof requestAnimationFrame === "function"
        ? cb => requestAnimationFrame(cb)
        : cb => setTimeout(() => cb(performance.now()), 16) as unknown as number;

const caf: (id: number) => void =
    typeof cancelAnimationFrame === "function"
        ? id => cancelAnimationFrame(id)
        : id => clearTimeout(id as unknown as ReturnType<typeof setTimeout>);

function isInteractiveTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el || typeof el.closest !== "function") return false;
    return !!el.closest("[data-no-drag], button, a, input, textarea, select, [contenteditable='true']");
}

function applyTransform(el: HTMLElement | null, body: BubbleBody): void {
    if (!el) return;
    const active = body.dragging || body.x !== 0 || body.y !== 0;
    // The spring writes the transform every frame; a CSS transition on it
    // would lag the floaty follow and fight the drop glide. Only the resting
    // transform (preview pushes, glow) eases.
    if (active) {
        el.style.transition = "none";
    } else if (el.style.transition === "none") {
        el.style.removeProperty("transition");
    }
    if (body.x === 0 && body.y === 0) {
        el.style.transform = "";
        el.style.removeProperty("--mn-tilt");
        return;
    }
    // Slight rotation from horizontal offset gives the floaty, liquid-ish feel.
    const tilt = Math.max(-4, Math.min(4, body.x * 0.02));
    el.style.transform = `translate3d(${body.x.toFixed(2)}px, ${body.y.toFixed(2)}px, 0) rotate(${tilt.toFixed(2)}deg)`;
    el.style.setProperty("--mn-tilt", `${tilt.toFixed(2)}deg`);
}

export interface BubbleDrag {
    ref: (el: HTMLElement | null) => void;
    dragging: boolean;
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
}

export interface BubbleDragOptions {
    /** Called when a drag actually starts. */
    onDragStart?: () => void;
    /** Called on every pointer move with the pointer's client position and the bubble's current offset. */
    onDragMove?: (clientX: number, clientY: number, offset?: { x: number; y: number }) => void;
    /**
     * Called on release before the spring takes over. Return true to signal
     * that the bubble's layout slot moved (reorder); the bubble then glides
     * from where it was released into its new slot instead of snapping home.
     */
    onDrop?: (clientX: number, clientY: number, offset?: { x: number; y: number }) => boolean | void;
    /** Called once when the drag ends (release or cancel), before settling. */
    onDragEnd?: () => void;
    /**
     * Clamp the drag target offset (px) before the spring chases it. Keeps
     * the visual bubble inside the visible area while the pointer moves.
     */
    constrain?: (offset: { x: number; y: number }) => { x: number; y: number };
}

/**
 * Attach to a bubble wrapper. Dragging translates the element with
 * requestAnimationFrame; release keeps the pointer's momentum and the spring
 * carries it into place. With reorder callbacks, a drop that moves the bubble
 * to a new layout slot animates into that slot.
 */
export function useBubbleDrag(cfg: PhysicsConfig = DEFAULT_PHYSICS, opts?: BubbleDragOptions): BubbleDrag {
    const elRef = useRef<HTMLElement | null>(null);
    const bodyRef = useRef<BubbleBody>(createBody());
    const frameRef = useRef<number | null>(null);
    const lastTimeRef = useRef(0);
    const cleanupDragRef = useRef<(() => void) | null>(null);
    const optsRef = useRef<BubbleDragOptions | undefined>(opts);
    optsRef.current = opts;
    const [dragging, setDragging] = useState(false);

    const render = useCallback(() => {
        applyTransform(elRef.current, bodyRef.current);
    }, []);

    const tick = useCallback(
        (t: number) => {
            frameRef.current = null;
            const body = bodyRef.current;
            const dt = Math.max(0, Math.min(64, t - lastTimeRef.current));
            lastTimeRef.current = t;
            stepBody(body, dt, cfg);
            render();
            if (!isSettled(body)) {
                frameRef.current = raf(tick);
            }
        },
        [cfg, render],
    );

    const ensureLoop = useCallback(() => {
        if (frameRef.current !== null) return;
        lastTimeRef.current = typeof performance !== "undefined" ? performance.now() : Date.now();
        frameRef.current = raf(tick);
    }, [tick]);

    const setRef = useCallback((el: HTMLElement | null) => {
        elRef.current = el;
        if (el) applyTransform(el, bodyRef.current);
    }, []);

    useEffect(() => {
        return () => {
            if (frameRef.current !== null) {
                caf(frameRef.current);
                frameRef.current = null;
            }
            cleanupDragRef.current?.();
            cleanupDragRef.current = null;
        };
    }, []);

    const onPointerDown = useCallback(
        (e: ReactPointerEvent<HTMLElement>) => {
            if (e.button !== undefined && e.button !== 0) return;
            if (isInteractiveTarget(e.target)) return;
            cleanupDragRef.current?.();
            cleanupDragRef.current = null;
            const body = bodyRef.current;
            if (body.dragging) {
                endDrag(body);
                setDragging(false);
            }
            e.preventDefault?.();

            const startX = e.clientX;
            const startY = e.clientY;
            const baseX = body.x;
            const baseY = body.y;
            beginDrag(body);
            setDragging(true);
            render();
            optsRef.current?.onDragStart?.();

            let lastX = startX;
            let lastY = startY;
            let lastMoveTime = typeof performance !== "undefined" ? performance.now() : Date.now();
            const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

            const onMove = (ev: PointerEvent) => {
                if (!body.dragging) return;
                const t = now();
                const dt = Math.max(4, t - lastMoveTime);
                lastMoveTime = t;
                lastX = ev.clientX;
                lastY = ev.clientY;
                let targetX = baseX + (ev.clientX - startX);
                let targetY = baseY + (ev.clientY - startY);
                const constrain = optsRef.current?.constrain;
                if (constrain) {
                    const clamped = constrain({ x: targetX, y: targetY });
                    if (clamped && Number.isFinite(clamped.x) && Number.isFinite(clamped.y)) {
                        targetX = clamped.x;
                        targetY = clamped.y;
                    }
                }
                dragTo(body, targetX, targetY, dt, cfg);
                render();
                optsRef.current?.onDragMove?.(ev.clientX, ev.clientY, { x: body.x, y: body.y });
            };

            const detach = () => {
                window.removeEventListener("pointermove", onMove);
                window.removeEventListener("pointerup", onUp);
                window.removeEventListener("pointercancel", onCancel);
                window.removeEventListener("blur", onCancel);
                if (cleanupDragRef.current === detach) cleanupDragRef.current = null;
            };

            const onUp = () => {
                if (!body.dragging) return;
                detach();
                const moved = optsRef.current?.onDrop?.(lastX, lastY, { x: body.x, y: body.y }) === true;
                optsRef.current?.onDragEnd?.();
                endDrag(body);
                setDragging(false);
                if (moved) {
                    // Capture where the bubble was released, then wait for the
                    // reorder to commit and settle from there into its new slot.
                    const el = elRef.current;
                    const before = el ? el.getBoundingClientRect() : null;
                    const beforeLeft = before ? before.left : 0;
                    const beforeTop = before ? before.top : 0;
                    raf(() => {
                        const target = elRef.current;
                        if (!target) return;
                        const b = bodyRef.current;
                        const oldX = b.x;
                        const oldY = b.y;
                        const r = target.getBoundingClientRect();
                        // The element still carries the drop offset, so its
                        // layout position is rect - offset.
                        const baseLeft = r.left - oldX;
                        const baseTop = r.top - oldY;
                        let nx = beforeLeft - baseLeft;
                        let ny = beforeTop - baseTop;
                        if (!Number.isFinite(nx)) nx = 0;
                        if (!Number.isFinite(ny)) ny = 0;
                        b.x = nx;
                        b.y = ny;
                        render();
                        if (!isSettled(b)) ensureLoop();
                    });
                    return;
                }
                if (!isSettled(body)) ensureLoop();
            };

            const onCancel = () => {
                if (!body.dragging) return;
                detach();
                // Cancelled drags drop momentum and settle straight home.
                body.vx = 0;
                body.vy = 0;
                optsRef.current?.onDragEnd?.();
                endDrag(body);
                setDragging(false);
                ensureLoop();
            };

            cleanupDragRef.current = detach;
            window.addEventListener("pointermove", onMove);
            window.addEventListener("pointerup", onUp);
            window.addEventListener("pointercancel", onCancel);
            window.addEventListener("blur", onCancel);
            // Snap any partial rubber-band offset to the new grab point so the bubble never jumps.
            const snapped = rubberBand(baseX, baseY, cfg);
            body.x = snapped.x;
            body.y = snapped.y;
            render();
        },
        [cfg, ensureLoop, render],
    );

    return { ref: setRef, dragging, onPointerDown };
}
