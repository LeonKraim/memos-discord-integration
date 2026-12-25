/**
 * Test/build shim for Vencord's `@webpack/common` module. Re-exports the real
 * React so components render identically under jsdom/react-dom.
 */
import * as ReactNS from "react";
import * as ReactDOMNS from "react-dom";
import { createRoot as createRootImpl } from "react-dom/client";

export const React = ReactNS;
export const ReactDOM = ReactDOMNS;
export const createRoot = createRootImpl;

export const {
    useState,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useReducer,
    useCallback,
} = ReactNS;

/** Stub of Vencord's `Avatar`: renders an <img> only when a real src exists. */
export function Avatar(props: { src?: string | null; size?: string; className?: string }) {
    if (!props.src) return null;
    return <img className={props.className} src={props.src} alt="" width={40} height={40} />;
}

/** Stub of Discord's UserStore / IconUtils; tests get the neutral fallback identity. */
export interface DiscordUserLike {
    id?: string;
    username?: string;
    globalName?: string | null;
    discriminator?: string;
    avatar?: string | null;
}

export const UserStore: { getCurrentUser(): DiscordUserLike | null } = {
    getCurrentUser: () => null,
};

export const IconUtils: { getUserAvatarURL(user: unknown, animated?: boolean, size?: number): string | undefined } = {
    getUserAvatarURL: () => undefined,
};

export interface StubChannel {
    lastMessageId?: string;
}

const stubChannels = new Map<string, StubChannel>();
const stubLastMessages = new Map<string, string>();

export const ChannelStore: { getChannel(id: string): StubChannel | undefined } = {
    getChannel: id => stubChannels.get(id),
};

export const ReadStateStore: { lastMessageId(id: string): string | undefined } = {
    lastMessageId: id => stubLastMessages.get(id),
};

/** Test seam: set the last message id Discord's ChannelStore reports for a DM. */
export function setLastMessageForTests(channelId: string, messageId: string | null): void {
    if (messageId) stubChannels.set(channelId, { lastMessageId: messageId });
    else stubChannels.delete(channelId);
}

/** Test seam: set the last message id Discord's ReadStateStore reports for a DM. */
export function setReadStateLastMessageForTests(channelId: string, messageId: string | null): void {
    if (messageId) stubLastMessages.set(channelId, messageId);
    else stubLastMessages.delete(channelId);
}

export function resetStoreStubsForTests(): void {
    stubChannels.clear();
    stubLastMessages.clear();
}

// --- Native Discord component APIs (Vencord @webpack/common surface) ---

export interface TooltipChildrenProps {
    onClick(): void;
    onMouseEnter(): void;
    onMouseLeave(): void;
    onContextMenu(): void;
    onFocus(): void;
    onBlur(): void;
    "aria-label"?: string;
}

export interface TooltipProps {
    text: unknown;
    children: (props: TooltipChildrenProps) => any;
    "aria-label"?: string;
}

const NOOP = () => { };

/** Mirrors Vencord's TooltipFallback: renders children with noop handlers. */
export function Tooltip({ children }: TooltipProps) {
    if (typeof children !== "function") return null;
    return (
        <>
            {children({
                onBlur: NOOP,
                onFocus: NOOP,
                onMouseEnter: NOOP,
                onMouseLeave: NOOP,
                onClick: NOOP,
                onContextMenu: NOOP,
            })}
        </>
    );
}

function MenuRoot(props: { navId: string; onClose?: () => void; children?: any; className?: string }) {
    return (
        <nav role="menu" data-nav-id={props.navId} className={props.className}>
            {props.children}
        </nav>
    );
}

function MenuItem(props: {
    id: string;
    label: any;
    action?: (e: any) => void;
    color?: string;
    disabled?: boolean;
}) {
    return (
        <button
            type="button"
            role="menuitem"
            data-menu-item-id={props.id}
            data-color={props.color}
            disabled={props.disabled}
            onClick={e => props.action?.(e)}
        >
            {props.label}
        </button>
    );
}

function MenuSeparator() {
    return <hr role="separator" />;
}

function MenuGroup(props: { label?: string; children?: any }) {
    return (
        <div role="group" aria-label={props.label}>
            {props.children}
        </div>
    );
}

export const Menu = {
    Menu: MenuRoot,
    MenuItem,
    MenuSeparator,
    MenuGroup,
};

export interface RecordedContextMenu {
    event: unknown;
    render: any;
    closed: boolean;
}

let lastContextMenu: RecordedContextMenu | null = null;

function renderContextMenu(render: any): any {
    return typeof render === "function" ? render() : render;
}

export const ContextMenuApi = {
    openContextMenu(event: unknown, render?: any): void {
        lastContextMenu = { event, render: renderContextMenu(render), closed: false };
    },
    openContextMenuLazy(event: unknown, renderLazy?: () => Promise<any>): void {
        void Promise.resolve(renderLazy?.()).then(render => {
            lastContextMenu = { event, render: renderContextMenu(render), closed: false };
        });
    },
    closeContextMenu(): void {
        if (lastContextMenu) lastContextMenu.closed = true;
    },
};

/** Last context menu opened through the native ContextMenuApi stub (tests only). */
export function getLastContextMenu(): RecordedContextMenu | null {
    return lastContextMenu;
}

export function resetContextMenuForTests(): void {
    lastContextMenu = null;
}

export type ToastFn = (data: { text: string; variant?: "default" | "success" | "critical"; position?: "top" | "bottom" }) => void;

/**
 * `undefined` by default so components fall back to their in-pane banner in
 * tests; a test can install a spy with setShowToastForTests.
 */
export let showToast: ToastFn | undefined = undefined;

export function setShowToastForTests(fn: ToastFn | undefined): void {
    showToast = fn;
}

// --- Vencord RestAPI (GIF picker) ---

export interface RestApiRequest {
    url: string;
    query?: Record<string, string>;
    body?: unknown;
}

export interface RestApiResponse {
    status: number;
    body: any;
    headers?: Record<string, string>;
}

export type RestApiHandler = (req: RestApiRequest) => Promise<RestApiResponse> | RestApiResponse;

let restApiHandler: RestApiHandler | undefined;
let restApiCalls: RestApiRequest[] = [];

/** Test seam: install a fake GIF provider handler. */
export function setRestApiHandlerForTests(fn: RestApiHandler | undefined): void {
    restApiHandler = fn;
    restApiCalls = [];
}

export function getRestApiCallsForTests(): RestApiRequest[] {
    return restApiCalls;
}

export const RestAPI = {
    async get(req: RestApiRequest): Promise<RestApiResponse> {
        restApiCalls.push({ url: req.url, query: req.query });
        if (restApiHandler) return restApiHandler(req);
        return { status: 200, body: { gifs: [], categories: [] } };
    },
};

export const LocaleStore = {
    locale: "en-US",
};

export const GIFPickerViewStore = {
    getGifs(): any[] {
        return [];
    },
};
