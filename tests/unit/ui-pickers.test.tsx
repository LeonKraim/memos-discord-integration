// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRestApiCallsForTests, setRestApiHandlerForTests } from "@webpack/common";
import EmojiPicker, { EMOJI_CATEGORIES } from "../../src/userplugins/memosNotes/ui/EmojiPicker";
import GifPicker, { fetchGifs } from "../../src/userplugins/memosNotes/ui/GifPicker";
import StickerPicker, { STICKER_PACKS, stickerDataUrl, stickerFile, stickerSvg } from "../../src/userplugins/memosNotes/ui/StickerPicker";

beforeEach(() => {
    setRestApiHandlerForTests(undefined);
});

afterEach(() => {
    cleanup();
    setRestApiHandlerForTests(undefined);
    vi.restoreAllMocks();
});

const sampleGifs = {
    gifs: [
        { id: "g1", title: "Happy Dance", src: "https://media.example/g1.gif", preview: "https://media.example/g1-tiny.gif", width: 300, height: 200 },
        { id: "g2", title: "Cat Typing", gif_src: "https://media.example/g2.gif", title2: "", preview: "https://media.example/g2-tiny.gif" },
    ],
};

describe("GifPicker", () => {
    it("loads trending GIFs on open and picks one", async () => {
        setRestApiHandlerForTests(() => ({ status: 200, body: sampleGifs }));
        const onPick = vi.fn();
        render(<GifPicker onPick={onPick} onClose={vi.fn()} />);
        const dialog = screen.getByRole("dialog", { name: "GIF picker" });
        expect(within(dialog).getByRole("status").textContent).toContain("Loading GIFs…");
        const first = await screen.findByRole("button", { name: "Send GIF Happy Dance" });
        expect(screen.getByRole("button", { name: "Send GIF Cat Typing" })).toBeTruthy();
        expect(within(dialog).getByRole("group", { name: "GIF results" })).toBeTruthy();
        expect(first.querySelector("img")?.getAttribute("src")).toBe("https://media.example/g1-tiny.gif");
        expect(getRestApiCallsForTests()[0]).toMatchObject({
            url: "/gifs/trending",
            query: { locale: "en-US", media_format: "gif" },
        });
        fireEvent.click(first);
        expect(onPick).toHaveBeenCalledWith(expect.objectContaining({
            id: "g1",
            title: "Happy Dance",
            src: "https://media.example/g1.gif",
            preview: "https://media.example/g1-tiny.gif",
            width: 300,
            height: 200,
        }));
    });

    it("searches when the query is submitted and debounces typing", async () => {
        setRestApiHandlerForTests(req => {
            if (req.url === "/gifs/search" && req.query?.q === "cats") {
                return { status: 200, body: { gifs: [{ id: "c1", title: "Cat", src: "https://x/cat.gif" }] } };
            }
            return { status: 200, body: { gifs: [] } };
        });
        render(<GifPicker onPick={vi.fn()} onClose={vi.fn()} />);
        await screen.findByText("No GIFs available right now");
        const input = screen.getByLabelText("Search GIFs");
        fireEvent.change(input, { target: { value: "cats" } });
        fireEvent.keyDown(input, { key: "Enter" });
        const cat = await screen.findByRole("button", { name: "Send GIF Cat" });
        expect(cat.querySelector("img")?.getAttribute("src")).toBe("https://x/cat.gif");
        expect(getRestApiCallsForTests().some(c => c.url === "/gifs/search" && c.query?.q === "cats")).toBe(true);

        // Typing without Enter also triggers a debounced search.
        fireEvent.change(input, { target: { value: "dogs" } });
        await waitFor(() => {
            expect(getRestApiCallsForTests().some(c => c.url === "/gifs/search" && c.query?.q === "dogs")).toBe(true);
        }, { timeout: 2000 });
        await screen.findByText("No GIFs found for “dogs”");
    });

    it("shows an error with Retry and recovers", async () => {
        let calls = 0;
        setRestApiHandlerForTests(() => {
            calls += 1;
            if (calls === 1) return { status: 500, body: {} };
            return { status: 200, body: sampleGifs };
        });
        render(<GifPicker onPick={vi.fn()} onClose={vi.fn()} />);
        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toContain("GIF service returned HTTP 500");
        fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
        expect(await screen.findByRole("button", { name: "Send GIF Happy Dance" })).toBeTruthy();
        expect(calls).toBe(2);
    });

    it("closes on Escape from the search box", async () => {
        const onClose = vi.fn();
        setRestApiHandlerForTests(() => ({ status: 200, body: sampleGifs }));
        render(<GifPicker onPick={vi.fn()} onClose={onClose} />);
        const input = screen.getByLabelText("Search GIFs");
        fireEvent.keyDown(input, { key: "Escape" });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("shows trending categories and searches when a category is clicked", async () => {
        setRestApiHandlerForTests(req => {
            if (req.url === "/gifs/trending") {
                return {
                    status: 200,
                    body: {
                        categories: [
                            { name: "hello", src: "https://x/hello.gif" },
                            { name: "love", src: "https://x/love.gif" },
                            { name: "love", src: "https://x/love2.gif" },
                            { name: "" },
                            null,
                        ],
                        gifs: [{ id: "t1", title: "Trend", src: "https://x/trend.gif" }],
                    },
                };
            }
            if (req.url === "/gifs/search" && req.query?.q === "love") {
                // Live Discord returns a bare array for /gifs/search.
                return { status: 200, body: [{ id: "l1", title: "Love", src: "https://x/love.gif" }] };
            }
            return { status: 200, body: [] };
        });
        render(<GifPicker onPick={vi.fn()} onClose={vi.fn()} />);
        const cats = await screen.findByRole("group", { name: "GIF categories" });
        expect(within(cats).getAllByRole("button").map(b => b.textContent)).toEqual(["hello", "love"]);
        expect(await screen.findByRole("button", { name: "Send GIF Trend" })).toBeTruthy();
        fireEvent.click(within(cats).getByRole("button", { name: "love" }));
        const love = await screen.findByRole("button", { name: "Send GIF Love" });
        expect(love.querySelector("img")?.getAttribute("src")).toBe("https://x/love.gif");
        expect(within(cats).getByRole("button", { name: "love" }).getAttribute("aria-pressed")).toBe("true");
        expect(getRestApiCallsForTests().some(c => c.url === "/gifs/search" && c.query?.q === "love")).toBe(true);
    });

    it("normalizes Klipy media_formats payloads, dedupes, and skips invalid entries", async () => {
        setRestApiHandlerForTests(() => ({
            status: 200,
            body: {
                gifs: [
                    { id: "k1", title: "K", media_formats: { gif: { url: "https://k/1.gif", dims: [100, 50] }, tinygif: { url: "https://k/1-t.gif" } } },
                    { id: "k1", title: "Dup", src: "https://k/dup.gif" },
                    { title: "No src" },
                    null,
                    { src: "https://k/no-id.gif" },
                ],
            },
        }));
        const list = await fetchGifs("");
        expect(list.map(g => g.id)).toEqual(["k1", "4-https://k/no-id.gif"]);
        expect(list[0]).toMatchObject({
            title: "K",
            src: "https://k/1.gif",
            preview: "https://k/1-t.gif",
            width: 100,
            height: 50,
        });
    });
});

describe("EmojiPicker", () => {
    it("shows categories, switches tabs, searches, and picks emoji", () => {
        const onPick = vi.fn();
        const onClose = vi.fn();
        render(<EmojiPicker onPick={onPick} onClose={onClose} />);
        expect(screen.getByRole("dialog", { name: "Emoji picker" })).toBeTruthy();
        const tabs = screen.getAllByRole("tab");
        expect(tabs).toHaveLength(EMOJI_CATEGORIES.length);
        expect(tabs[0].getAttribute("aria-selected")).toBe("true");
        const firstCategory = EMOJI_CATEGORIES[0];
        const grid = screen.getByRole("group", { name: firstCategory.label });
        expect(within(grid).getAllByRole("button").length).toBe(firstCategory.emojis.length);
        fireEvent.click(within(grid).getByRole("button", { name: firstCategory.emojis[0].name }));
        expect(onPick).toHaveBeenCalledWith(firstCategory.emojis[0].char);

        // Switching category shows that category's emoji.
        fireEvent.click(tabs[1]);
        expect(screen.getByRole("group", { name: EMOJI_CATEGORIES[1].label })).toBeTruthy();
        expect(tabs[1].getAttribute("aria-selected")).toBe("true");

        // Search spans every category.
        const input = screen.getByLabelText("Search emoji");
        fireEvent.change(input, { target: { value: "heart" } });
        const results = screen.getByRole("group", { name: "Emoji results" });
        expect(within(results).getAllByRole("button").length).toBeGreaterThan(0);
        fireEvent.change(input, { target: { value: "zzzzzz-no-such-emoji" } });
        expect(screen.getByText("No emoji found")).toBeTruthy();
        fireEvent.change(input, { target: { value: "laugh" } });
        fireEvent.click(within(screen.getByRole("group", { name: "Emoji results" })).getAllByRole("button")[0]);
        expect(onPick).toHaveBeenCalledTimes(2);
    });

    it("closes on Escape", () => {
        const onClose = vi.fn();
        render(<EmojiPicker onPick={vi.fn()} onClose={onClose} />);
        fireEvent.keyDown(screen.getByLabelText("Search emoji"), { key: "Escape" });
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

describe("StickerPicker", () => {
    it("produces SVG and File payloads for a sticker", () => {
        const sticker = STICKER_PACKS[0].stickers[0];
        const svg = stickerSvg(sticker);
        expect(svg).toContain("<svg");
        expect(svg).toContain(sticker.emoji);
        expect(svg).toContain(sticker.bg);
        expect(stickerDataUrl(sticker).startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true);
        const file = stickerFile(sticker);
        expect(file.name).toBe(`sticker-${sticker.id}.svg`);
        expect(file.type).toBe("image/svg+xml");
        expect(file.size).toBeGreaterThan(100);
    });

    it("switches packs, picks stickers, and closes with Escape", () => {
        const onPick = vi.fn();
        const onClose = vi.fn();
        render(<StickerPicker onPick={onPick} onClose={onClose} />);
        const dialog = screen.getByRole("dialog", { name: "Sticker picker" });
        const tabs = within(dialog).getAllByRole("tab");
        expect(tabs.map(t => t.textContent)).toEqual(STICKER_PACKS.map(p => p.name));
        const first = screen.getByRole("group", { name: "Memos stickers" });
        const firstSticker = STICKER_PACKS[0].stickers[0];
        const btn = within(first).getByRole("button", { name: `Send sticker ${firstSticker.label}` });
        expect(btn.querySelector("img")?.getAttribute("src")).toContain("data:image/svg+xml");
        fireEvent.click(btn);
        expect(onPick).toHaveBeenCalledWith(firstSticker);

        fireEvent.click(tabs[2]);
        expect(screen.getByRole("group", { name: "Animals stickers" })).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Send sticker Panda" }));
        expect(onPick).toHaveBeenLastCalledWith(expect.objectContaining({ id: "panda", pack: "animals" }));

        fireEvent.keyDown(dialog, { key: "Escape" });
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
