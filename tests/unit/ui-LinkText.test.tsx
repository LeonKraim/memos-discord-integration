// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    extractEmbeds,
    extractLinks,
    LinkEmbeds,
    LinkifiedText,
    linkifySegments,
} from "../../src/userplugins/memosNotes/ui/LinkText.tsx";

afterEach(() => {
    cleanup();
});

describe("extractLinks", () => {
    it("finds http(s) URLs in plain text and keeps surrounding text", () => {
        const text = "first https://example.com/a then http://example.org/b?x=1#y end";
        expect(extractLinks(text)).toEqual([
            { url: "https://example.com/a", display: "https://example.com/a", start: 6, end: 27 },
            { url: "http://example.org/b?x=1#y", display: "http://example.org/b?x=1#y", start: 33, end: 59 },
        ]);
        expect(linkifySegments(text)).toEqual([
            { type: "text", text: "first " },
            { type: "link", url: "https://example.com/a", display: "https://example.com/a" },
            { type: "text", text: " then " },
            { type: "link", url: "http://example.org/b?x=1#y", display: "http://example.org/b?x=1#y" },
            { type: "text", text: " end" },
        ]);
    });

    it("strips sentence punctuation and unbalanced closing brackets but keeps balanced ones", () => {
        expect(extractLinks("See https://example.com/page.").map(l => l.url)).toEqual(["https://example.com/page"]);
        expect(extractLinks("See https://example.com/page, then").map(l => l.url)).toEqual(["https://example.com/page"]);
        expect(extractLinks("(https://example.com/page)").map(l => l.url)).toEqual(["https://example.com/page"]);
        expect(extractLinks("https://en.wikipedia.org/wiki/Foo_(bar)").map(l => l.url))
            .toEqual(["https://en.wikipedia.org/wiki/Foo_(bar)"]);
        const segments = linkifySegments("go to https://example.com/page).");
        expect(segments).toEqual([
            { type: "text", text: "go to " },
            { type: "link", url: "https://example.com/page", display: "https://example.com/page" },
            { type: "text", text: ")." },
        ]);
        expect(extractLinks("[https://example.com/a]").map(l => l.url)).toEqual(["https://example.com/a"]);
    });

    it("ignores non-http schemes, bare domains and malformed URLs", () => {
        expect(extractLinks("ftp://example.com/a javascript:alert(1) example.com www.example.com")).toEqual([]);
        expect(extractLinks("http:// https://")).toEqual([]);
        expect(extractLinks("")).toEqual([]);
    });

    it("returns one plain segment when there are no links", () => {
        expect(linkifySegments("hello\nworld #tag")).toEqual([{ type: "text", text: "hello\nworld #tag" }]);
    });
});

describe("LinkifiedText", () => {
    it("renders external anchors and leaves the rest of the text untouched", () => {
        const parentClick = vi.fn();
        const { container } = render(
            <div onClick={parentClick}>
                <LinkifiedText text={"line1\nsee https://example.com/x?a=1&b=2 now"} />
            </div>,
        );
        const link = screen.getByRole("link", { name: "https://example.com/x?a=1&b=2" });
        expect(link.getAttribute("href")).toBe("https://example.com/x?a=1&b=2");
        expect(link.getAttribute("target")).toBe("_blank");
        expect(link.getAttribute("rel")).toBe("noopener noreferrer");
        expect(link.hasAttribute("data-no-drag")).toBe(true);
        expect(container.textContent).toBe("line1\nsee https://example.com/x?a=1&b=2 now");
        fireEvent.click(link);
        // The click stays on the link instead of triggering the bubble's own handler.
        expect(parentClick).not.toHaveBeenCalled();
    });

    it("escapes HTML in text around links", () => {
        const { container } = render(<LinkifiedText text={'<b>bold</b> https://example.com/<img>'} />);
        expect(container.querySelector("b")).toBeNull();
        expect(container.querySelector("img")).toBeNull();
        expect(container.textContent).toBe("<b>bold</b> https://example.com/<img>");
    });
});

describe("extractEmbeds", () => {
    it("detects direct image, video and audio links", () => {
        expect(extractEmbeds(
            "pic https://cdn.example.com/pic.PNG?raw=1 clip https://cdn.example.com/clip.webm song https://cdn.example.com/song.mp3",
        )).toEqual([
            { kind: "image", url: "https://cdn.example.com/pic.PNG?raw=1", filename: "pic.PNG" },
            { kind: "video", url: "https://cdn.example.com/clip.webm", filename: "clip.webm" },
            { kind: "audio", url: "https://cdn.example.com/song.mp3", filename: "song.mp3" },
        ]);
        expect(extractEmbeds("https://cdn.example.com/media?format=jpeg")).toEqual([
            { kind: "image", url: "https://cdn.example.com/media?format=jpeg", filename: "media" },
        ]);
    });

    it("detects YouTube watch, short, shorts, embed and live URLs", () => {
        const ids = ["dQw4w9WgXcQ", "sGXvA3FzmYI", "abcdefghijk", "ABCDEFGHIJK"];
        expect(extractEmbeds("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=abc")).toEqual([
            { kind: "youtube", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=abc", videoId: ids[0] },
        ]);
        expect(extractEmbeds("https://youtu.be/sGXvA3FzmYI?t=10")[0]).toMatchObject({ kind: "youtube", videoId: ids[1] });
        expect(extractEmbeds("https://www.youtube.com/shorts/abcdefghijk")[0]).toMatchObject({ kind: "youtube", videoId: ids[2] });
        expect(extractEmbeds("https://www.youtube.com/live/ABCDEFGHIJK")[0]).toMatchObject({ kind: "youtube", videoId: ids[3] });
        expect(extractEmbeds("https://www.youtube.com/embed/dQw4w9WgXcQ")[0]).toMatchObject({ kind: "youtube", videoId: ids[0] });
    });

    it("ignores generic links, invalid YouTube ids, duplicates and caps embeds", () => {
        expect(extractEmbeds("https://example.com/ https://example.com/page https://youtu.be/short")).toEqual([]);
        expect(extractEmbeds("https://example.com/a.png https://example.com/a.png")).toHaveLength(1);
        const many = Array.from({ length: 8 }, (_, i) => `https://cdn.example.com/${i}.png`).join(" ");
        expect(extractEmbeds(many)).toHaveLength(5);
    });
});

describe("LinkEmbeds", () => {
    it("opens a direct image link in the lightbox and hides broken image previews", () => {
        const onOpenImage = vi.fn();
        const { container } = render(
            <LinkEmbeds text="https://cdn.example.com/photo.jpg" onOpenImage={onOpenImage} />,
        );
        const img = container.querySelector(".mn-embed-img") as HTMLImageElement;
        expect(img.getAttribute("src")).toBe("https://cdn.example.com/photo.jpg");
        expect(img.getAttribute("alt")).toBe("photo.jpg");
        fireEvent.click(screen.getByRole("button", { name: "Open image photo.jpg" }));
        expect(onOpenImage).toHaveBeenCalledWith({ url: "https://cdn.example.com/photo.jpg", filename: "photo.jpg" });

        fireEvent.error(img);
        expect(container.querySelector(".mn-embed-img")).toBeNull();
    });

    it("renders image links as plain external anchors when no lightbox is available", () => {
        const { container } = render(<LinkEmbeds text="https://cdn.example.com/photo.png" />);
        const anchor = container.querySelector(".mn-embed-image a") as HTMLAnchorElement;
        expect(anchor.getAttribute("href")).toBe("https://cdn.example.com/photo.png");
        expect(anchor.getAttribute("target")).toBe("_blank");
        expect(anchor.getAttribute("rel")).toBe("noopener noreferrer");
    });

    it("renders inline video and audio players", () => {
        const { container } = render(
            <LinkEmbeds text="https://cdn.example.com/clip.mp4 https://cdn.example.com/song.ogg" />,
        );
        const video = container.querySelector("video.mn-embed-video") as HTMLVideoElement;
        const audio = container.querySelector("audio.mn-embed-audio-el") as HTMLAudioElement;
        expect(video.getAttribute("src")).toBe("https://cdn.example.com/clip.mp4");
        expect(video.controls).toBe(true);
        expect(video.hasAttribute("autoplay")).toBe(false);
        expect(audio.getAttribute("src")).toBe("https://cdn.example.com/song.ogg");
        expect(audio.controls).toBe(true);
        expect(audio.hasAttribute("autoplay")).toBe(false);
        expect(container.textContent).toContain("clip.mp4");
        expect(container.textContent).toContain("song.ogg");
    });

    it("renders a YouTube card that swaps to an inline embed when played", () => {
        const { container } = render(<LinkEmbeds text="https://www.youtube.com/watch?v=sGXvA3FzmYI" />);
        const thumb = container.querySelector(".mn-embed-yt-thumb") as HTMLImageElement;
        expect(thumb.getAttribute("src")).toBe("https://i.ytimg.com/vi/sGXvA3FzmYI/hqdefault.jpg");
        const play = screen.getByRole("button", { name: "Play YouTube video sGXvA3FzmYI" });
        fireEvent.click(play);
        const frame = container.querySelector("iframe.mn-embed-yt-frame") as HTMLIFrameElement;
        expect(frame.getAttribute("src")).toBe("https://www.youtube.com/embed/sGXvA3FzmYI?rel=0");
        expect(frame.getAttribute("title")).toBe("YouTube video sGXvA3FzmYI");
        expect(frame.hasAttribute("allowfullscreen")).toBe(true);
        // Media never autoplays (only GIFs animate on their own).
        expect(frame.getAttribute("src")).not.toContain("autoplay");
        expect(frame.getAttribute("allow")).not.toContain("autoplay");
        expect(frame.hasAttribute("data-no-drag")).toBe(true);
    });

    it("keeps the YouTube play card usable when the thumbnail fails to load", () => {
        const { container } = render(<LinkEmbeds text="https://youtu.be/sGXvA3FzmYI" />);
        const thumb = container.querySelector(".mn-embed-yt-thumb") as HTMLImageElement;
        fireEvent.error(thumb);
        expect(container.querySelector(".mn-embed-yt-thumb")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Play YouTube video sGXvA3FzmYI" }));
        expect(container.querySelector("iframe.mn-embed-yt-frame")).toBeTruthy();
    });

    it("renders nothing when there are no media links", () => {
        const { container } = render(<LinkEmbeds text="just https://example.com/page" />);
        expect(container.querySelector(".mn-embeds")).toBeNull();
    });

    it("stops embed interactions from bubbling to the bubble", () => {
        const parentClick = vi.fn();
        render(
            <div onClick={parentClick}>
                <LinkEmbeds text="https://www.youtube.com/watch?v=sGXvA3FzmYI" />
            </div>,
        );
        act(() => {
            fireEvent.click(screen.getByRole("button", { name: "Play YouTube video sGXvA3FzmYI" }));
        });
        expect(parentClick).not.toHaveBeenCalled();
    });
});
