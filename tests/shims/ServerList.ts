/**
 * Shim for Vencord's `@api/ServerList`. Mirrors the real API surface and keeps
 * a registry so tests can assert the plugin registers/unregisters its button.
 */
export const ServerListRenderPosition = {
    Above: 0,
    In: 1,
} as const;

export type ServerListRenderPosition = (typeof ServerListRenderPosition)[keyof typeof ServerListRenderPosition];

const above = new Set<unknown>();
const below = new Set<unknown>();

function bucket(position: ServerListRenderPosition): Set<unknown> {
    return position === ServerListRenderPosition.Above ? above : below;
}

export function addServerListElement(position: ServerListRenderPosition, renderFunction: unknown): void {
    bucket(position).add(renderFunction);
}

export function removeServerListElement(position: ServerListRenderPosition, renderFunction: unknown): void {
    bucket(position).delete(renderFunction);
}

export function __getServerListElements(position: ServerListRenderPosition = ServerListRenderPosition.Above): unknown[] {
    return [...bucket(position)];
}

export function __resetServerListForTests(): void {
    above.clear();
    below.clear();
}
