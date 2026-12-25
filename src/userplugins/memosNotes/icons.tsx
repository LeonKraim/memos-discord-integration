/** Minimal inline stroke icons (16px, currentColor) so the UI has no icon dependency. */
import type { CSSProperties } from "react";

export interface IconProps {
    size?: number;
    className?: string;
    style?: CSSProperties;
}

function Svg(props: IconProps & { children: any; viewBox?: string }) {
    const { size = 16, className, style, children, viewBox = "0 0 24 24" } = props;
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width={size}
            height={size}
            viewBox={viewBox}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={className}
            style={style}
            aria-hidden="true"
            focusable="false"
        >
            {children}
        </svg>
    );
}

/** Solid-fill icon matching Discord's own 24x24 icon grid (used in the DM top bar). */
function DiscordSvg(props: IconProps & { children: any }) {
    const { size = 20, className, style, children } = props;
    return (
        <svg
            x="0"
            y="0"
            xmlns="http://www.w3.org/2000/svg"
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            className={className}
            style={style}
            aria-hidden="true"
            role="img"
            focusable="false"
        >
            {children}
        </svg>
    );
}

export function PencilIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
        </Svg>
    );
}

export function PinIcon(p: IconProps) {
    return (
        <DiscordSvg {...p}>
            <path
                fill="currentColor"
                d="M19.38 11.38a3 3 0 0 0 4.24 0l.03-.03a.5.5 0 0 0 0-.7L13.35.35a.5.5 0 0 0-.7 0l-.03.03a3 3 0 0 0 0 4.24L13 5l-2.92 2.92-3.65-.34a2 2 0 0 0-1.6.58l-.62.63a1 1 0 0 0 0 1.42l9.58 9.58a1 1 0 0 0 1.42 0l.63-.63a2 2 0 0 0 .58-1.6l-.34-3.64L19 11l.38.38ZM9.07 17.07a.5.5 0 0 1-.08.77l-5.15 3.43a.5.5 0 0 1-.63-.06l-.42-.42a.5.5 0 0 1-.06-.63L6.16 15a.5.5 0 0 1 .77-.08l2.14 2.14Z"
            />
        </DiscordSvg>
    );
}

export function CopyIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
            <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
        </Svg>
    );
}

export function TagIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82Z" />
            <circle cx="7" cy="7" r="1" />
        </Svg>
    );
}

export function TrashIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M3 6h18" />
            <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
            <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
            <path d="M10 11v6" />
            <path d="M14 11v6" />
        </Svg>
    );
}

export function GearIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
            <circle cx="12" cy="12" r="3" />
        </Svg>
    );
}

export function SearchIcon(p: IconProps) {
    return (
        <DiscordSvg {...p} size={p.size ?? 24}>
            <path
                fill="currentColor"
                fillRule="evenodd"
                clipRule="evenodd"
                d="M15.62 17.03a9 9 0 1 1 1.41-1.41l4.68 4.67a1 1 0 0 1-1.42 1.42l-4.67-4.68ZM17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z"
            />
        </DiscordSvg>
    );
}

export function ArrowUpIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="m5 12 7-7 7 7" />
            <path d="M12 19V5" />
        </Svg>
    );
}

export function FolderIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
        </Svg>
    );
}

export function DriveIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M22 12H2" />
            <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
            <path d="M6 16h.01" />
            <path d="M10 16h.01" />
        </Svg>
    );
}

export function XIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M18 6 6 18" />
            <path d="m6 6 12 12" />
        </Svg>
    );
}

export function RetryIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
        </Svg>
    );
}

export function AlertIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
            <path d="M12 9v4" />
            <path d="M12 17h.01" />
        </Svg>
    );
}

export function LogsIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <path d="M14 2v6h6" />
            <path d="M16 13H8" />
            <path d="M16 17H8" />
            <path d="M10 9H8" />
        </Svg>
    );
}

export function CheckIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M20 6 9 17l-5-5" />
        </Svg>
    );
}

export function ChevronDownIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="m6 9 6 6 6-6" />
        </Svg>
    );
}

/** Memos Notes mark: a rounded square with note lines (plugin avatar / DM icon). */
export function NotesIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <rect x="3.5" y="3.5" width="17" height="17" rx="4.5" />
            <path d="M7.5 8.5h9M7.5 12h9M7.5 15.5h5.5" />
        </Svg>
    );
}

export function PhoneIcon(p: IconProps) {
    return (
        <DiscordSvg {...p}>
            <path
                fill="currentColor"
                d="M2 7.4A5.4 5.4 0 0 1 7.4 2c.36 0 .7.22.83.55l1.93 4.64a1 1 0 0 1-.43 1.25L7 10a8.52 8.52 0 0 0 7 7l1.12-2.24a1 1 0 0 1 1.19-.51l5.06 1.56c.38.11.63.46.63.85C22 19.6 19.6 22 16.66 22h-.37C8.39 22 2 15.6 2 7.71V7.4ZM13 3a1 1 0 0 1 1-1 8 8 0 0 1 8 8 1 1 0 1 1-2 0 6 6 0 0 0-6-6 1 1 0 0 1-1-1Z"
            />
            <path
                fill="currentColor"
                d="M13 7a1 1 0 0 1 1-1 4 4 0 0 1 4 4 1 1 0 1 1-2 0 2 2 0 0 0-2-2 1 1 0 0 1-1-1Z"
            />
        </DiscordSvg>
    );
}

export function VideoIcon(p: IconProps) {
    return (
        <DiscordSvg {...p}>
            <path
                fill="currentColor"
                d="M4 4a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-2.12a1 1 0 0 0 .55.9l3 1.5a1 1 0 0 0 1.45-.9V7.62a1 1 0 0 0-1.45-.9l-3 1.5a1 1 0 0 0-.55.9V7a3 3 0 0 0-3-3H4Z"
            />
        </DiscordSvg>
    );
}

export function UsersIcon(p: IconProps) {
    return (
        <DiscordSvg {...p}>
            <path
                fill="currentColor"
                d="M14.5 8a3 3 0 1 0-2.7-4.3c-.2.4.06.86.44 1.12a5 5 0 0 1 2.14 3.08c.01.06.06.1.12.1ZM18.44 17.27c.15.43.54.73 1 .73h1.06c.83 0 1.5-.67 1.5-1.5a7.5 7.5 0 0 0-6.5-7.43c-.55-.08-.99.38-1.1.92-.06.3-.15.6-.26.87-.23.58-.05 1.3.47 1.63a9.53 9.53 0 0 1 3.83 4.78ZM12.5 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM2 20.5a7.5 7.5 0 0 1 15 0c0 .83-.67 1.5-1.5 1.5a.2.2 0 0 1-.2-.16c-.2-.96-.56-1.87-.88-2.54-.1-.23-.42-.15-.42.1v2.1a.5.5 0 0 1-.5.5h-8a.5.5 0 0 1-.5-.5v-2.1c0-.25-.31-.33-.42-.1-.32.67-.67 1.58-.88 2.54a.2.2 0 0 1-.2.16A1.5 1.5 0 0 1 2 20.5Z"
            />
        </DiscordSvg>
    );
}

/** "Invite to Group DM" — Discord's exact header icon. */
export function InviteIcon(p: IconProps) {
    return (
        <DiscordSvg {...p}>
            <path
                fill="currentColor"
                d="M14.5 8a3 3 0 1 0-2.7-4.3c-.2.4.06.86.44 1.12a5 5 0 0 1 2.14 3.08c.01.06.06.1.12.1ZM16.62 13.17c-.22.29-.65.37-.92.14-.34-.3-.7-.57-1.09-.82-.52-.33-.7-1.05-.47-1.63.11-.27.2-.57.26-.87.11-.54.55-1 1.1-.92 1.6.2 3.04.92 4.15 1.98.3.27-.25.95-.65.95a3 3 0 0 0-2.38 1.17ZM15.19 15.61c.13.16.02.39-.19.39a3 3 0 0 0-1.52 5.59c.2.12.26.41.02.41h-8a.5.5 0 0 1-.5-.5v-2.1c0-.25-.31-.33-.42-.1-.32.67-.67 1.58-.88 2.54a.2.2 0 0 1-.2.16A1.5 1.5 0 0 1 2 20.5a7.5 7.5 0 0 1 13.19-4.89ZM9.5 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM15.5 22Z"
            />
            <path
                fill="currentColor"
                d="M19 14a1 1 0 0 1 1 1v3h3a1 1 0 0 1 0 2h-3v3a1 1 0 0 1-2 0v-3h-3a1 1 0 1 1 0-2h3v-3a1 1 0 0 1 1-1Z"
            />
        </DiscordSvg>
    );
}

/** Discord's composer "attach files" plus icon (solid 24px grid, 20px in the composer). */
export function AttachIcon(p: IconProps) {
    return (
        <DiscordSvg {...p}>
            <path
                fill="currentColor"
                d="M13 3a1 1 0 1 0-2 0v8H3a1 1 0 1 0 0 2h8v8a1 1 0 0 0 2 0v-8h8a1 1 0 0 0 0-2h-8V3Z"
            />
        </DiscordSvg>
    );
}

export function PlusIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M12 5v14M5 12h14" />
        </Svg>
    );
}

export function GiftIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <rect x="3" y="8" width="18" height="4" rx="1" />
            <path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" />
            <path d="M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5" />
        </Svg>
    );
}

export function GifIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <rect x="2" y="5" width="20" height="14" rx="3" />
            <path d="M9.5 10.5H7.5a1.5 1.5 0 0 0-1.5 1.5v0a1.5 1.5 0 0 0 1.5 1.5h1.5V12" />
            <path d="M12.5 10.5v4M15.5 14.5v-4h2.5M15.5 12.5h2" />
        </Svg>
    );
}

export function StickerIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9Z" />
            <path d="M21 12a3 3 0 0 1-3 3h-3a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3 9 9 0 0 1 6 6Z" />
            <path d="M9 10h.01M15 10h.01" />
        </Svg>
    );
}

export function SmileIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <circle cx="12" cy="12" r="9" />
            <path d="M8.5 14.5s1.5 2 3.5 2 3.5-2 3.5-2" />
            <path d="M9 9.5h.01M15 9.5h.01" />
        </Svg>
    );
}

export function MicIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <rect x="9" y="2" width="6" height="12" rx="3" />
            <path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8" />
        </Svg>
    );
}

export function StopIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
        </Svg>
    );
}

export function BrushIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M9.5 14.5 18 6a2.1 2.1 0 0 1 3 3l-8.5 8.5" />
            <path d="M9.5 14.5c-2 0-3.5 1.5-3.5 3.5 0 1.2-.5 2-2 3 4 1 8-.5 8-4.5" />
        </Svg>
    );
}

export function DownloadIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M12 3v12M7 10l5 5 5-5M4 20h16" />
        </Svg>
    );
}

export function FileIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
            <path d="M14 3v5h5" />
        </Svg>
    );
}

export function CursorIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M5 3l6 16 2.5-6.5L20 10Z" />
        </Svg>
    );
}

export function EraserIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M4 16 12 8l6 6-4 4H8Z" />
            <path d="M10 22h10" />
        </Svg>
    );
}

export function SquareIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <rect x="4" y="4" width="16" height="16" rx="2" />
        </Svg>
    );
}

export function CircleIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <circle cx="12" cy="12" r="8" />
        </Svg>
    );
}

export function ArrowIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M5 19 19 5M19 5h-8M19 5v8" />
        </Svg>
    );
}

export function TextIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M5 6V4h14v2M12 4v16M9 20h6" />
        </Svg>
    );
}

export function UndoIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M9 14 4 9l5-5" />
            <path d="M4 9h11a5 5 0 0 1 0 10h-3" />
        </Svg>
    );
}

export function RedoIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="m15 14 5-5-5-5" />
            <path d="M20 9H9a5 5 0 0 0 0 10h3" />
        </Svg>
    );
}

export function ZoomInIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5M11 8v6M8 11h6" />
        </Svg>
    );
}

export function ZoomOutIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5M8 11h6" />
        </Svg>
    );
}

export function FitIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
        </Svg>
    );
}

export function HandIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <path d="M8 12V5a1.5 1.5 0 0 1 3 0v6M11 11V4a1.5 1.5 0 0 1 3 0v7M14 11V6a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-3l-2-4a1.5 1.5 0 0 1 2.5-1.5L8 15" />
        </Svg>
    );
}

export function ImagePlusIcon(p: IconProps) {
    return (
        <Svg {...p}>
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <circle cx="8.5" cy="9.5" r="1.5" />
            <path d="m21 15-4.5-4.5L7 20M17 6v4M15 8h4" />
        </Svg>
    );
}
