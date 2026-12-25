/**
 * Mounts the Memos Notes view as a docked, Discord-native chat pane (it sits
 * exactly where Discord's channel view sits, right of the DM sidebar) and
 * injects a matching "Memos Notes" row at the top of Discord's DM list.
 * Also wires the runtime client to the Electron native bridge (native.ts).
 */
import { ChannelStore, createRoot, React, ReadStateStore } from "@webpack/common";
import type { ReactNode } from "react";
import type { PluginNative } from "@utils/types";
import { createCoreClient, type CoreClient } from "./client";
import { getNotesActivityMs, snowflakeToMs, subscribeNotesActivity, syncNotesActivity } from "./dmOrder";
import MemosChatView from "./ui/MemosChatView";

function getNative() {
    return VencordNative.pluginHelpers.MemosNotes as PluginNative<typeof import("./native")>;
}

let cachedClient: CoreClient | null = null;

export function getClient(): CoreClient {
    if (cachedClient) return cachedClient;
    const native = getNative();
    cachedClient = createCoreClient(
        (method, params) => native.rpc(method, params),
        (title, defaultPath) => native.pickFolder(title, defaultPath),
    );
    return cachedClient;
}

/** Test seam: drop the cached client (e.g. after swapping the native bridge). */
export function resetClientForTests(): void {
    cachedClient = null;
}

let portalHost: HTMLDivElement | null = null;
let portalRoot: { unmount(): void } | null = null;
let dockCleanup: (() => void) | null = null;
/**
 * True while the notes pane is "under" another channel: still mounted (so
 * scroll position and UI state survive) but invisible and click-through so
 * Discord's own channel view is what the user sees and types in.
 */
let portalHidden = false;

/** Sizes the pane to the region Discord uses for its channel view. */
export function updateDock(host: HTMLElement): void {
    const nav = document.querySelector<HTMLElement>('nav[class*="privateChannels"]');
    const sidebar = nav?.closest<HTMLElement>('[class*="sidebar"]')
        ?? document.querySelector<HTMLElement>('[class*="sidebar_"]');
    let left = 0;
    let top = 0;
    let width = window.innerWidth;
    let height = window.innerHeight;
    if (sidebar) {
        const r = sidebar.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
            left = Math.round(r.right);
            top = Math.round(r.top);
            width = Math.max(0, Math.round(window.innerWidth - r.right));
            height = Math.round(r.height);
        }
    }
    host.style.setProperty("--mn-dock-left", `${left}px`);
    host.style.setProperty("--mn-dock-top", `${top}px`);
    host.style.setProperty("--mn-dock-width", `${width}px`);
    host.style.setProperty("--mn-dock-height", `${height}px`);
}

function attachDock(host: HTMLElement): void {
    updateDock(host);
    const onResize = () => updateDock(host);
    window.addEventListener("resize", onResize);
    let ro: ResizeObserver | null = null;
    const nav = document.querySelector<HTMLElement>('nav[class*="privateChannels"]');
    const sidebar = nav?.closest<HTMLElement>('[class*="sidebar"]');
    if (sidebar && typeof ResizeObserver !== "undefined") {
        ro = new ResizeObserver(() => updateDock(host));
        ro.observe(sidebar);
    }
    dockCleanup = () => {
        window.removeEventListener("resize", onResize);
        ro?.disconnect();
        dockCleanup = null;
    };
}

export function openNotes(): void {
    if (portalHost) {
        showNotes();
        return;
    }
    const host = document.createElement("div");
    host.id = "memos-notes-portal";
    host.className = "mn-portal-host";
    document.body.appendChild(host);
    portalHost = host;
    portalHidden = false;
    attachDock(host);
    suppressNativeSelection();
    setDmEntryActive(true);
    const root = createRoot(host);
    portalRoot = root;
    root.render(
        <ViewErrorBoundary>
            <MemosChatView client={getClient()} onClose={closeNotes} />
        </ViewErrorBoundary>,
    );
}

/**
 * Put the notes pane under Discord's channel view. The React tree stays
 * mounted so scroll position, notes and UI state are exactly as left when the
 * user comes back to the Memos Notes DM row.
 */
export function hideNotes(): void {
    if (!portalHost || portalHidden) return;
    portalHidden = true;
    portalHost.style.visibility = "hidden";
    portalHost.style.pointerEvents = "none";
    setDmEntryActive(false);
    restoreNativeSelection();
}

/** Bring a hidden notes pane back to the front (or open it if never opened). */
export function showNotes(): void {
    if (!portalHost) {
        openNotes();
        return;
    }
    if (!portalHidden) return;
    portalHidden = false;
    portalHost.style.visibility = "";
    portalHost.style.pointerEvents = "";
    updateDock(portalHost);
    suppressNativeSelection();
    setDmEntryActive(true);
}

export function closeNotes(): void {
    const host = portalHost;
    const root = portalRoot;
    portalHost = null;
    portalRoot = null;
    portalHidden = false;
    dockCleanup?.();
    setDmEntryActive(false);
    restoreNativeSelection();
    try {
        root?.unmount();
    } catch {
        // Already unmounted or torn down by Discord; just drop the host node.
    }
    host?.remove();
}

/** True while the notes pane is visible (not just hidden underneath). */
export function isNotesOpen(): boolean {
    return portalHost !== null && !portalHidden;
}

/** True while the notes pane is mounted, visible or hidden under a channel. */
export function isNotesMounted(): boolean {
    return portalHost !== null;
}

// ---------------------------------------------------------------------------
// Native DM-list row
// ---------------------------------------------------------------------------

let dmEntry: HTMLAnchorElement | null = null;
let dmSlot: HTMLLIElement | null = null;
let dmObserver: MutationObserver | null = null;
let dmEnsureQueued = false;
type SuppressedSelection = { el: Element; cls: string; kept: string };
let suppressedSelections: SuppressedSelection[] = [];
/**
 * Which extra class Discord's stylesheet expects next to each `interactive_<hash>`
 * when a row is selected. Discord's CSS modules use either `selected_<hash>` or
 * `interactiveSelected_<hash>` depending on the module, so we learn the pairing
 * from real selected rows and fall back to toggling both.
 */
let dmSelectedModes: Record<string, "selected" | "interactiveSelected"> = {};

const NOTES_ICON_SVG =
    `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">` +
    `<rect x="3.5" y="3.5" width="17" height="17" rx="4.5"></rect>` +
    `<path d="M7.5 8.5h9M7.5 12h9M7.5 15.5h5.5"></path></svg>`;

function findDmList(): HTMLElement | null {
    return document.querySelector<HTMLElement>('nav[class*="privateChannels"] ul');
}

function recordSelectionModesFromClassList(cls: string): void {
    const tokens = cls.split(/\s+/).filter(Boolean);
    for (const t of tokens) {
        let hash = "";
        let mode: "selected" | "interactiveSelected" | null = null;
        if (t.startsWith("interactiveSelected_")) {
            hash = t.slice("interactiveSelected_".length);
            mode = "interactiveSelected";
        } else if (t.startsWith("selected_")) {
            hash = t.slice("selected_".length);
            mode = "selected";
        }
        if (!hash || !mode) continue;
        if (tokens.includes(`interactive_${hash}`)) dmSelectedModes[hash] = mode;
    }
}

function activateDmEntry(): void {
    // Hidden under another channel -> bring it back; already visible -> close it.
    if (portalHost && portalHidden) showNotes();
    else if (portalHost) closeNotes();
    else openNotes();
}

function bindDmEntryEvents(row: HTMLAnchorElement): void {
    row.addEventListener("click", e => {
        e.preventDefault();
        e.stopPropagation();
        activateDmEntry();
    });
    row.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.stopPropagation();
            activateDmEntry();
        }
    });
}

function buildFallbackDmEntry(): { slot: HTMLLIElement; anchor: HTMLAnchorElement } {
    const slot = document.createElement("li");
    slot.className = "mn-dm-li";
    slot.setAttribute("role", "listitem");
    slot.setAttribute("data-mn-dm-slot", "true");
    const row = document.createElement("a");
    row.className = "mn-dm-entry";
    row.setAttribute("href", "/channels/@me/memos-notes");
    row.setAttribute("aria-label", "Memos Notes");
    row.setAttribute("data-list-item-id", "private-channels-uid_0___memos-notes");
    row.setAttribute("data-mn-dm-entry", "true");
    row.innerHTML =
        `<span class="mn-dm-entry-avatar" aria-hidden="true">${NOTES_ICON_SVG}</span>` +
        `<span class="mn-dm-entry-name">Memos Notes</span>`;
    bindDmEntryEvents(row);
    slot.appendChild(row);
    return { slot, anchor: row };
}

/**
 * Clone one of Discord's own DM rows so the notes row shares its exact markup,
 * CSS-module classes, hover/selected styling and spacing. If Discord's row
 * shape can't be adapted safely we return null and keep the fallback row.
 */
function buildNativeDmSlot(template: HTMLLIElement): { slot: HTMLLIElement; anchor: HTMLAnchorElement } | null {
    recordSelectionModesFromClassList(template.getAttribute("class") ?? "");
    const slot = template.cloneNode(true) as HTMLLIElement;
    for (const el of [slot, ...slot.querySelectorAll("*")]) {
        const cls = el.getAttribute("class");
        if (cls) {
            recordSelectionModesFromClassList(cls);
            const kept = cls.split(/\s+/).filter(t => t && !/^(selected_|interactiveSelected_)/.test(t));
            if (kept.length) el.setAttribute("class", kept.join(" "));
            else el.removeAttribute("class");
        }
        el.removeAttribute("id");
        el.removeAttribute("aria-current");
        el.removeAttribute("aria-selected");
        el.removeAttribute("data-list-item-id");
    }
    slot.setAttribute("role", "listitem");
    slot.removeAttribute("aria-setsize");
    slot.removeAttribute("aria-posinset");
    slot.classList.add("mn-dm-li", "mn-dm-native");
    slot.setAttribute("data-mn-dm-slot", "true");

    const anchor = slot.querySelector<HTMLAnchorElement>("a[href]");
    if (!anchor) return null;
    // Drop Discord's trailing hover controls (e.g. Leave Group) so only the link remains.
    const interactive = anchor.parentElement;
    if (interactive) {
        for (const child of [...interactive.children]) {
            if (child !== anchor) child.remove();
        }
    }
    anchor.className = `${anchor.className} mn-dm-entry mn-dm-entry-native`.trim();
    anchor.setAttribute("href", "/channels/@me/memos-notes");
    anchor.setAttribute("aria-label", "Memos Notes");
    anchor.setAttribute("data-list-item-id", "private-channels-uid_0___memos-notes");
    anchor.setAttribute("data-mn-dm-entry", "true");
    anchor.setAttribute("tabindex", "0");
    anchor.removeAttribute("aria-describedby");

    // A notes channel has no member count/presence line.
    for (const sub of [...anchor.querySelectorAll('[class*="subText_"]')]) sub.remove();

    const avatar = anchor.querySelector<HTMLElement>('[class*="avatar_"]');
    if (!avatar) return null;
    avatar.innerHTML = `<div class="mn-dm-avatar" aria-hidden="true">${NOTES_ICON_SVG}</div>`;

    // Use Discord's own channel-name node, replacing whatever DM name text it had.
    const nameHost = anchor.querySelector<HTMLElement>('[class*="overflowTooltip"]')
        ?? anchor.querySelector<HTMLElement>('[class*="name_"]');
    if (!nameHost) return null;
    nameHost.textContent = "Memos Notes";
    const nameParent = nameHost.parentElement;
    if (nameParent) {
        for (const sib of [...nameParent.children]) {
            if (sib !== nameHost) sib.remove();
        }
    }
    // Drop formatting whitespace text nodes so the accessible name is exact.
    const walker = document.createTreeWalker(anchor, NodeFilter.SHOW_TEXT);
    const blanks: Text[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!(n.nodeValue ?? "").trim()) blanks.push(n as Text);
    }
    for (const blank of blanks) blank.remove();
    if ((anchor.textContent ?? "").trim() !== "Memos Notes") return null;

    bindDmEntryEvents(anchor);
    return { slot, anchor };
}

function findNativeDmTemplate(ul: HTMLElement): HTMLLIElement | null {
    let fallback: HTMLLIElement | null = null;
    for (const el of ul.children) {
        if (el === dmSlot || !(el instanceof HTMLLIElement)) continue;
        if (el.hasAttribute("data-mn-dm-slot")) continue;
        if (!el.querySelector('a[href] [class*="layout_"]')) continue;
        if (!el.querySelector('[class*="avatar_"]')) continue;
        if (/(^|\s)dm_/.test(el.className ?? "")) return el;
        if (!fallback) fallback = el;
    }
    return fallback;
}

function findDmHeading(ul: HTMLElement): HTMLElement | null {
    for (const el of ul.children) {
        if (el.tagName === "H2" && /direct messages/i.test(el.textContent ?? "")) return el as HTMLElement;
    }
    return null;
}

function findFirstDmRow(ul: HTMLElement): Element | null {
    for (const el of ul.children) {
        if (el === dmSlot) continue;
        if (el.tagName === "LI" && /(^|\s)(dm_|channel_)/.test(el.className ?? "")) return el;
    }
    return null;
}

/**
 * Latest message time for a DM channel. Discord updates the two stores at
 * different times (ChannelStore can lag behind the message the user just sent,
 * while ReadStateStore holds the freshest id), so take whichever is newer.
 */
function storeLastMessageMs(channelId: string): number {
    let ms = 0;
    try {
        const ch = ChannelStore?.getChannel?.(channelId) as { lastMessageId?: string } | null | undefined;
        ms = snowflakeToMs(ch?.lastMessageId);
    } catch {
        // Discord store not ready yet.
    }
    try {
        ms = Math.max(ms, snowflakeToMs(ReadStateStore?.lastMessageId?.(channelId)));
    } catch {
        // Discord store not ready yet.
    }
    return ms;
}

/** Numeric DM channel id behind a DM-list row, when there is one. */
function channelIdFromRow(li: Element): string | null {
    const href = li.querySelector<HTMLAnchorElement>('a[href^="/channels/@me/"]')?.getAttribute("href") ?? "";
    const hm = /\/channels\/@me\/(\d+)(?:$|[/?#])/.exec(href);
    if (hm) return hm[1];
    for (const el of li.querySelectorAll("[data-list-item-id]")) {
        const m = /___(\d+)$/.exec(el.getAttribute("data-list-item-id") ?? "");
        if (m) return m[1];
    }
    return null;
}

/** Last-message time of a real Discord DM row (0 when unknown). */
function rowActivityMs(li: Element): number {
    const id = channelIdFromRow(li);
    if (!id) return 0;
    return storeLastMessageMs(id);
}

function isDmConversationRow(el: Element): el is HTMLLIElement {
    if (el === dmSlot || !(el instanceof HTMLLIElement)) return false;
    if (el.hasAttribute("data-mn-dm-slot")) return false;
    return /(^|\s)dm_/.test(el.getAttribute("class") ?? "");
}

/**
 * Where the notes row belongs in the DM list. Like a normal conversation it
 * sorts by the newest message: conversations newer than the latest note stay
 * above it, and it sits above older (or empty) ones. With no notes yet it
 * stays at the top so it is easy to find.
 */
function computeDmAnchor(ul: HTMLElement): Node | null {
    const heading = findDmHeading(ul);
    const fallback: Node | null = heading ? heading.nextSibling : findFirstDmRow(ul);
    const ourMs = getNotesActivityMs();
    if (ourMs <= 0) return fallback;
    for (const el of ul.children) {
        if (!isDmConversationRow(el)) continue;
        const ms = rowActivityMs(el);
        if (ms > 0 && ms >= ourMs) continue; // newer conversation stays above us
        return el; // older (or never-messaged) conversation goes below us
    }
    // Every conversation has newer messages than the latest note: sink to the bottom.
    return null;
}

function ensureDmEntry(): void {
    const ul = findDmList();
    if (!ul) return;
    const active = isNotesOpen() || !!dmEntry?.classList.contains("mn-dm-entry-selected");
    if (!dmEntry || !dmSlot) {
        const template = findNativeDmTemplate(ul);
        const built = (template && buildNativeDmSlot(template)) || buildFallbackDmEntry();
        dmSlot = built.slot;
        dmEntry = built.anchor;
        if (active) setDmEntryActive(true);
    } else if (!dmSlot.classList.contains("mn-dm-native")) {
        // Discord hadn't rendered its DM rows yet when we first ran; upgrade to
        // the native clone as soon as a real row shows up.
        const template = findNativeDmTemplate(ul);
        const built = template ? buildNativeDmSlot(template) : null;
        if (built) {
            const oldSlot = dmSlot;
            dmSlot = built.slot;
            dmEntry = built.anchor;
            oldSlot.remove();
            if (active) setDmEntryActive(true);
        }
    }
    // The notes row is sorted among the real DM conversations by recency
    // (top of the list while no notes exist), never next to the Friends button.
    let anchor: Node | null = computeDmAnchor(ul);
    if (anchor === dmSlot) anchor = dmSlot.nextSibling;
    if (dmSlot.parentElement !== ul || dmSlot.nextSibling !== anchor) {
        ul.insertBefore(dmSlot, anchor);
    }
}

function queueEnsureDmEntry(): void {
    if (dmEnsureQueued) return;
    dmEnsureQueued = true;
    queueMicrotask(() => {
        dmEnsureQueued = false;
        ensureDmEntry();
    });
}

let dmActivityUnsub: (() => void) | null = null;

/** Adds the "Memos Notes" row to Discord's DM list and keeps it there. */
export function installDmListEntry(): void {
    if (typeof document === "undefined") return;
    ensureDmEntry();
    if (!dmActivityUnsub) {
        dmActivityUnsub = subscribeNotesActivity(() => {
            if (typeof document === "undefined") return;
            ensureDmEntry();
        });
    }
    // Pull the latest note time so the row starts in the right place after a restart.
    try {
        if (typeof VencordNative !== "undefined") {
            void getClient().listNotes({}).then(res => {
                if (res.ok) syncNotesActivity(res.value.notes);
            }).catch(() => {});
        }
    } catch {
        // Native bridge not available yet; the row stays at the top.
    }
    if (!dmObserver && typeof MutationObserver !== "undefined") {
        dmObserver = new MutationObserver(records => {
            const ul = findDmList();
            if (!ul) return;
            if (
                !dmSlot || !dmSlot.isConnected || dmSlot.parentElement !== ul
                || !dmSlot.classList.contains("mn-dm-native")
            ) {
                queueEnsureDmEntry();
                return;
            }
            // Only reshuffle when the DM list itself changed (new/reordered rows).
            const listChanged = records.some(r => r.target === ul || (r.type === "childList" && ul.contains(r.target)));
            if (!listChanged) return;
            const anchor = computeDmAnchor(ul);
            if (dmSlot.nextSibling !== anchor) queueEnsureDmEntry();
        });
        dmObserver.observe(document.body, { childList: true, subtree: true });
    }
}

export function uninstallDmListEntry(): void {
    dmObserver?.disconnect();
    dmObserver = null;
    dmActivityUnsub?.();
    dmActivityUnsub = null;
    restoreNativeSelection();
    dmEntry = null;
    dmSlot?.remove();
    dmSlot = null;
}

function getDmInteractiveWrapper(): HTMLElement | null {
    if (!dmEntry) return null;
    const wrapper = dmEntry.closest<HTMLElement>('[class*="interactive_"]');
    return wrapper && wrapper !== dmEntry ? wrapper : null;
}

function setDmEntryActive(active: boolean): void {
    if (!dmEntry) return;
    dmEntry.classList.toggle("mn-dm-entry-selected", active);
    if (active) dmEntry.setAttribute("aria-current", "page");
    else dmEntry.removeAttribute("aria-current");

    const wrapper = getDmInteractiveWrapper();
    if (!wrapper) return;
    const current = (wrapper.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
    const base = current.filter(t => t.startsWith("interactive_"));
    const tokens = current.filter(t => !/^(selected_|interactiveSelected_)/.test(t));
    if (active) {
        for (const t of base) {
            const hash = t.slice("interactive_".length);
            const mode = dmSelectedModes[hash];
            if (mode === "selected") tokens.push(`selected_${hash}`);
            else if (mode === "interactiveSelected") tokens.push(`interactiveSelected_${hash}`);
            else tokens.push(`interactiveSelected_${hash}`, `selected_${hash}`);
        }
    }
    wrapper.setAttribute("class", [...new Set(tokens)].join(" "));
}

// While the notes channel is open Discord's own route still points at whatever
// was selected before; drop its selection highlight so the notes row is the
// one selected row in the DM list. Restored when the notes channel closes.
function suppressNativeSelection(): void {
    restoreNativeSelection();
    const nav = document.querySelector<HTMLElement>('nav[class*="privateChannels"]');
    if (!nav) return;
    for (const el of nav.querySelectorAll<HTMLElement>('[class*="interactiveSelected"], [class*="selected_"]')) {
        if (el.closest("[data-mn-dm-slot]")) continue;
        const cls = el.getAttribute("class") ?? "";
        recordSelectionModesFromClassList(cls);
        const kept = cls.split(/\s+/).filter(t => t && !/^(interactiveSelected_|selected_)/.test(t)).join(" ");
        if (kept !== cls.trim()) {
            suppressedSelections.push({ el, cls, kept });
            el.setAttribute("class", kept);
            el.removeAttribute("aria-current");
        }
    }
}

function restoreNativeSelection(): void {
    for (const { el, cls, kept } of suppressedSelections) {
        try {
            // Only undo our own suppression: if Discord has re-rendered the
            // row for a newly selected channel, leave its classes alone.
            if (el.isConnected && el.getAttribute("class") === kept) el.setAttribute("class", cls);
        } catch {
            // Element was recycled by Discord; nothing to restore.
        }
    }
    suppressedSelections = [];
}

/** Test seam: direct access to the injected row. */
export function getDmEntryForTests(): HTMLAnchorElement | null {
    return dmEntry;
}

// ---------------------------------------------------------------------------
// Error boundary
// ---------------------------------------------------------------------------

/**
 * Error boundary so a render crash shows a friendly card instead of a blank
 * portal. The class is created lazily on first render: `React` from
 * `@webpack/common` is only assigned once Discord's webpack is ready, and this
 * module is evaluated at Vencord startup before that.
 */
type BoundaryClass = React.ComponentClass<{ children?: ReactNode }, { crashed: boolean }>;
let boundaryClass: BoundaryClass | null = null;

function getBoundaryClass(): BoundaryClass {
    if (boundaryClass) return boundaryClass;
    boundaryClass = class ViewErrorBoundary extends React.Component<{ children?: ReactNode }, { crashed: boolean }> {
        override state = { crashed: false };

        static getDerivedStateFromError() {
            return { crashed: true };
        }

        override render() {
            if (this.state.crashed) {
                return (
                    <div className="mn-root" role="alert">
                        <div className="mn-backdrop" />
                        <div className="mn-card mn-crash-card">
                            <div className="mn-offline-title">Memos Notes hit an unexpected error</div>
                            <div className="mn-offline-text">Close this window and open Memos Notes again from the DM list.</div>
                            <div className="mn-offline-actions">
                                <button type="button" className="mn-btn mn-btn-primary" onClick={closeNotes}>Close</button>
                            </div>
                        </div>
                    </div>
                );
            }
            return this.props.children;
        }
    };
    return boundaryClass;
}

export function ViewErrorBoundary({ children }: { children?: ReactNode }) {
    const Boundary = getBoundaryClass();
    return <Boundary>{children}</Boundary>;
}
