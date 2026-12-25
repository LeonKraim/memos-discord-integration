/**
 * Reads the signed-in Discord user (display name + avatar) so notes render
 * with the user's real Discord identity, like messages in a self-DM.
 * Everything is defensive: if Discord's stores aren't ready yet we fall back
 * to neutral defaults instead of throwing.
 */
import { IconUtils, UserStore } from "@webpack/common";

export interface DiscordIdentity {
    name: string;
    avatarUrl: string | null;
}

const FALLBACK: DiscordIdentity = { name: "You", avatarUrl: null };

export function getDiscordIdentity(): DiscordIdentity {
    try {
        const user = UserStore?.getCurrentUser?.();
        if (!user) return FALLBACK;
        const name: string = user.globalName || user.username || FALLBACK.name;
        let avatarUrl: string | null = null;
        try {
            const url = IconUtils?.getUserAvatarURL?.(user, false, 80);
            if (typeof url === "string" && url) avatarUrl = url;
        } catch {
            // avatar is optional
        }
        return { name, avatarUrl };
    } catch {
        return FALLBACK;
    }
}
