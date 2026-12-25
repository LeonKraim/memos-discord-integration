// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoreClient } from "../../src/userplugins/memosNotes/client";
import type { NoteAttachment } from "../../src/userplugins/memosNotes/types";
import AttachmentList, { MediaLightbox, clearAttachmentCacheForTests, invalidateAttachmentMedia } from "../../src/userplugins/memosNotes/ui/AttachmentView";
import { makeFakeCore } from "../helpers/fake-client";

beforeEach(() => {
    clearAttachmentCacheForTests();
});

afterEach(() => {
    cleanup();
    clearAttachmentCacheForTests();
});

function att(name: string, filename: string, type: string, size = 3): NoteAttachment {
    return { name, filename, type, size };
}

async function readyList(attachments: NoteAttachment[], opts?: { onOpenImage?: (m: { url: string; filename: string; attachmentName?: string }) => void }) {
    const core = makeFakeCore();
    for (const a of attachments) {
        core.addServerAttachment(a.name.replace(/^attachments\//, ""), a.filename, a.type, new Uint8Array([1, 2, 3]));
    }
    const utils = render(<AttachmentList attachments={attachments} client={core.client} onOpenImage={opts?.onOpenImage} />);
    return { core, ...utils };
}

describe("AttachmentList rendering", () => {
    it("renders images, videos, audio and downloadable files from core bytes", async () => {
        const core = makeFakeCore();
        core.addServerAttachment("img", "cat.png", "image/png", new Uint8Array([137, 80, 78, 71]));
        core.addServerAttachment("vid", "clip.mp4", "video/mp4", new Uint8Array([1, 2, 3, 4]));
        core.addServerAttachment("snd", "voice.webm", "audio/webm", new Uint8Array([5, 6]));
        core.addServerAttachment("doc", "report.pdf", "application/pdf", new Uint8Array(2048));
        const list = [
            att("attachments/img", "cat.png", "image/png", 4),
            att("attachments/vid", "clip.mp4", "video/mp4", 4),
            att("attachments/snd", "voice.webm", "audio/webm", 2),
            att("attachments/doc", "report.pdf", "application/pdf", 2048),
        ];
        const { container } = render(<AttachmentList attachments={list} client={core.client} />);
        await waitFor(() => expect(container.querySelectorAll(".mn-att-img").length).toBe(1));

        const img = container.querySelector<HTMLImageElement>(".mn-att-img")!;
        expect(img.alt).toBe("cat.png");
        expect(img.src.startsWith("data:image/png;base64,") || img.src.startsWith("blob:")).toBe(true);
        expect(img.getAttribute("draggable")).toBe("false");

        const video = await screen.findByLabelText("Video clip.mp4");
        expect(video.tagName).toBe("VIDEO");
        expect((video as HTMLVideoElement).controls).toBe(true);
        expect(video.getAttribute("preload")).toBe("metadata");

        const audio = screen.getByLabelText("Audio voice.webm");
        expect(audio.tagName).toBe("AUDIO");
        expect((audio as HTMLAudioElement).controls).toBe(true);

        const file = screen.getByRole("link", { name: "Download report.pdf" });
        expect(file.getAttribute("download")).toBe("report.pdf");
        expect(file.textContent).toContain("report.pdf");
        expect(file.textContent).toContain("2.0 KB");

        // Each attachment is loaded once through getAttachment.
        expect(core.callsOf("getAttachment").length).toBe(4);
        expect(screen.getByLabelText("4 attachments").className).toBe("mn-attachments");
    });

    it("opens images through onOpenImage when provided", async () => {
        const onOpenImage = vi.fn();
        const { container } = await readyList([att("attachments/pic", "beach.jpg", "image/jpeg")], { onOpenImage });
        const button = await screen.findByRole("button", { name: "Open image beach.jpg" });
        fireEvent.click(button);
        expect(onOpenImage).toHaveBeenCalledTimes(1);
        const media = onOpenImage.mock.calls[0][0];
        expect(media.filename).toBe("beach.jpg");
        expect(media.attachmentName).toBe("attachments/pic");
        expect(media.url).toMatch(/^(data:image\/jpeg;base64,|blob:)/);
        expect(container.querySelector(".mn-attachments-single")).not.toBeNull();
    });

    it("shows a loading chip while bytes are fetched", async () => {
        const core = makeFakeCore();
        core.addServerAttachment("slow", "slow.png", "image/png", new Uint8Array([1]));
        let release: (() => void) | null = null;
        const client = new Proxy(core.client, {
            get(target, prop) {
                if (prop === "getAttachment") {
                    return (name: string) => new Promise(resolve => {
                        release = () => void target.getAttachment(name).then(resolve);
                    });
                }
                const value = Reflect.get(target, prop);
                return typeof value === "function" ? value.bind(target) : value;
            },
        }) as CoreClient;
        render(<AttachmentList attachments={[att("attachments/slow", "slow.png", "image/png")]} client={client} />);
        const chip = screen.getByRole("status", { name: "Loading slow.png" });
        expect(chip.textContent).toContain("slow.png");
        expect(chip.querySelector(".mn-att-spinner")).not.toBeNull();
        release!();
        expect(await screen.findByAltText("slow.png")).toBeTruthy();
    });

    it("shows an error chip with Retry that recovers after a failed fetch", async () => {
        const core = makeFakeCore();
        core.addServerAttachment("flaky", "flaky.png", "image/png", new Uint8Array([9]));
        core.failNext("getAttachment", { code: "not_found", message: "Attachment not found" });
        render(<AttachmentList attachments={[att("attachments/flaky", "flaky.png", "image/png")]} client={core.client} />);
        const alert = await screen.findByRole("alert");
        expect(alert.textContent).toContain("flaky.png");
        expect(within(alert).getByText("Couldn't load attachment")).toBeTruthy();
        fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
        expect(await screen.findByAltText("flaky.png")).toBeTruthy();
        expect(core.callsOf("getAttachment").length).toBe(2);
    });

    it("explains when no core client is available", () => {
        render(<AttachmentList attachments={[att("attachments/x", "x.png", "image/png")]} />);
        const alert = screen.getByRole("alert");
        expect(alert.textContent).toContain("Couldn't load attachment");
    });

    it("renders nothing for an empty attachment list", () => {
        const { container } = render(<AttachmentList attachments={[]} />);
        expect(container.firstChild).toBeNull();
    });

    it("refetches only the replaced attachment after in-place invalidation", async () => {
        const core = makeFakeCore();
        core.addServerAttachment("inv", "inv.png", "image/png", new Uint8Array([1, 2, 3]));
        const { container } = render(<AttachmentList attachments={[att("attachments/inv", "inv.png", "image/png", 3)]} client={core.client} />);
        const img = await waitFor(() => {
            const el = container.querySelector<HTMLImageElement>(".mn-att-img");
            expect(el).not.toBeNull();
            return el!;
        });
        const before = img.src;
        expect(core.callsOf("getAttachment").length).toBe(1);

        // An unrelated attachment being replaced does not refetch this one.
        act(() => invalidateAttachmentMedia("attachments/other"));
        expect(core.callsOf("getAttachment").length).toBe(1);
        expect(img.src).toBe(before);

        const rec = core.serverAttachments.get("inv")!;
        rec.bytes = new Uint8Array([9, 8, 7]);
        act(() => invalidateAttachmentMedia("attachments/inv"));
        await waitFor(() => expect(core.callsOf("getAttachment").length).toBe(2));
        await waitFor(() => expect(container.querySelector<HTMLImageElement>(".mn-att-img")!.src).not.toBe(before));
        const after = container.querySelector<HTMLImageElement>(".mn-att-img")!.src;
        expect(after.length).toBeGreaterThan(0);
    });

    it("drops the cache on invalidation and clears every preview when invalidated wholesale", async () => {
        const core = makeFakeCore();
        core.addServerAttachment("one", "one.png", "image/png", new Uint8Array([1]));
        core.addServerAttachment("two", "two.png", "image/png", new Uint8Array([2]));
        const list = [
            att("attachments/one", "one.png", "image/png", 1),
            att("attachments/two", "two.png", "image/png", 1),
        ];
        const view = render(<AttachmentList attachments={list} client={core.client} />);
        await screen.findByAltText("one.png");
        await screen.findByAltText("two.png");
        expect(core.callsOf("getAttachment").length).toBe(2);

        // Invalidation with no name clears the cache even without listeners mounted.
        view.unmount();
        core.serverAttachments.get("one")!.bytes = new Uint8Array([3, 3, 3]);
        act(() => invalidateAttachmentMedia());
        const single = render(<AttachmentList attachments={[list[0]]} client={core.client} />);
        await single.findByAltText("one.png");
        expect(core.callsOf("getAttachment").length).toBe(3);
        single.unmount();

        // With every preview mounted, a wholesale invalidation refetches each once.
        core.addServerAttachment("three", "three.png", "image/png", new Uint8Array([4]));
        const mounted = render(<AttachmentList attachments={[list[0], list[1], att("attachments/three", "three.png", "image/png", 1)]} client={core.client} />);
        await mounted.findByAltText("three.png");
        const before = core.callsOf("getAttachment").length;
        act(() => invalidateAttachmentMedia());
        await waitFor(() => expect(core.callsOf("getAttachment").length).toBe(before + 3));
    });

    it("stops listening for invalidation after unmount", async () => {
        const core = makeFakeCore();
        core.addServerAttachment("gone", "gone.png", "image/png", new Uint8Array([1]));
        const view = render(<AttachmentList attachments={[att("attachments/gone", "gone.png", "image/png", 1)]} client={core.client} />);
        await screen.findByAltText("gone.png");
        view.unmount();
        expect(() => act(() => invalidateAttachmentMedia("attachments/gone"))).not.toThrow();
        render(<AttachmentList attachments={[att("attachments/gone", "gone.png", "image/png", 1)]} client={core.client} />);
        await screen.findByAltText("gone.png");
        // Cache was dropped by the invalidation even though nothing was mounted.
        expect(core.callsOf("getAttachment").length).toBe(2);
    });

    it("caches loaded media across list remounts", async () => {
        const { core, unmount } = await readyList([att("attachments/cache", "cache.png", "image/png")]);
        await screen.findByAltText("cache.png");
        expect(core.callsOf("getAttachment").length).toBe(1);
        unmount();
        render(<AttachmentList attachments={[att("attachments/cache", "cache.png", "image/png")]} client={core.client} />);
        expect(screen.getByAltText("cache.png")).toBeTruthy();
        expect(core.callsOf("getAttachment").length).toBe(1);
    });
});

describe("MediaLightbox", () => {
    it("closes with Escape, the close button, and backdrop clicks but not image clicks", () => {
        const onClose = vi.fn();
        const { rerender } = render(<MediaLightbox url="data:image/png;base64,AA==" filename="pic.png" onClose={onClose} />);
        const dialog = screen.getByRole("dialog", { name: "Image preview: pic.png" });
        expect(dialog.getAttribute("aria-modal")).toBe("true");
        fireEvent.click(screen.getByAltText("pic.png"));
        expect(onClose).not.toHaveBeenCalled();
        fireEvent.click(dialog);
        expect(onClose).toHaveBeenCalledTimes(1);

        fireEvent.click(screen.getByRole("button", { name: "Close image preview" }));
        expect(onClose).toHaveBeenCalledTimes(2);

        fireEvent.keyDown(window, { key: "Escape" });
        expect(onClose).toHaveBeenCalledTimes(3);

        // Non-Escape keys are ignored.
        fireEvent.keyDown(window, { key: "Enter" });
        expect(onClose).toHaveBeenCalledTimes(3);

        rerender(<MediaLightbox url="data:image/png;base64,AA==" filename="pic.png" onClose={onClose} />);
        expect(screen.getByText("pic.png")).toBeTruthy();
    });

    it("offers markup editing for any image and recovers when opening fails", async () => {
        const onEditImage = vi.fn(async () => { throw new Error("nope"); });
        const onClose = vi.fn();
        render(<MediaLightbox url="data:image/png;base64,AA==" filename="pic.png" onClose={onClose} onEditImage={onEditImage} />);
        const edit = screen.getByRole("button", { name: "Edit image with markup" });
        expect(edit.textContent).toContain("Edit with markup");
        fireEvent.click(edit);
        expect(onEditImage).toHaveBeenCalledTimes(1);
        await waitFor(() => expect((edit as HTMLButtonElement).disabled).toBe(false));
        expect(onClose).not.toHaveBeenCalled();

        // The edit button is only offered when the host can load the image.
        cleanup();
        render(<MediaLightbox url="data:image/png;base64,AA==" filename="pic.png" onClose={onClose} />);
        expect(screen.queryByRole("button", { name: "Edit image with markup" })).toBeNull();
    });
});
