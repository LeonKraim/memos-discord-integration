// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MemosChatView, { resetViewDraftForTests } from "../../src/userplugins/memosNotes/ui/MemosChatView.tsx";
import { EMOJI_CATEGORIES } from "../../src/userplugins/memosNotes/ui/EmojiPicker";
import { STICKER_PACKS } from "../../src/userplugins/memosNotes/ui/StickerPicker";
import { clearAttachmentCacheForTests } from "../../src/userplugins/memosNotes/ui/AttachmentView";
import { setRestApiHandlerForTests, setShowToastForTests } from "@webpack/common";
import type { NoteAttachment } from "../../src/userplugins/memosNotes/types.ts";
import { makeFakeCore, type FakeCore, type FakeCoreOptions } from "../helpers/fake-client.ts";

const markup = vi.hoisted(() => ({
    saved: false,
    readonly: false,
    exports: 0,
    exportOpts: [] as any[],
    insertions: [] as Array<{ blob: Blob; opts: { background?: boolean } | undefined }>,
}));

vi.mock("../../src/userplugins/memosNotes/vendor/usememos-canvas/react.js", async () => {
    const React = await import("react");
    const Canvas = React.forwardRef((props: any, ref: any) => {
            React.useImperativeHandle(ref, () => ({
                setTool: () => {},
                setStyle: () => {},
                setHandDrawn: () => {},
                undo: () => {},
                redo: () => {},
                canUndo: () => false,
                canRedo: () => false,
                getViewport: () => ({ zoom: 1 }),
                zoomTo: () => {},
                zoomToFit: () => {},
                isDirty: () => true,
                isEmpty: () => false,
                exportPng: async (opts?: any) => {
                    markup.exports += 1;
                    markup.exportOpts.push(opts);
                    return new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
                },
                markSaved: () => { markup.saved = true; },
                setReadOnly: (b: boolean) => { markup.readonly = b; },
                insertImage: async (blob: Blob, opts?: { background?: boolean }) => {
                    markup.insertions.push({ blob, opts });
                },
            }), []);
            return React.createElement("div", { "data-testid": "mock-canvas", "aria-label": props.ariaLabel });
        });
    return { Canvas, getCanvas: () => Canvas };
});

vi.mock("../../src/userplugins/memosNotes/vendor/usememos-canvas/index.js", () => ({
    drawingFileName: () => "drawing-20261225-120000.canvas.png",
}));

// ---------------------------------------------------------------- voice mock

class FakeMediaRecorder {
    static instances: FakeMediaRecorder[] = [];
    static isTypeSupported = (m: string) => m === "audio/webm;codecs=opus";
    state: "inactive" | "recording" = "inactive";
    mimeType = "audio/webm";
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(_stream: unknown, _opts?: MediaRecorderOptions) {
        FakeMediaRecorder.instances.push(this);
    }
    start() { this.state = "recording"; }
    stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/webm" }) });
        this.onstop?.();
    }
}

const trackStop = vi.fn();

function installMicrophone() {
    Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
            getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: trackStop }] })),
        },
    });
}

function pngFile(name = "photo.png", bytes = [137, 80, 78, 71], type = "image/png"): File {
    return new File([new Uint8Array(bytes)], name, { type });
}

async function loaded(opts: FakeCoreOptions = {}, setup?: (core: FakeCore) => void, pollMs = 0) {
    const core = makeFakeCore(opts);
    setup?.(core);
    const onClose = vi.fn();
    const utils = render(<MemosChatView client={core.client} onClose={onClose} pollMs={pollMs} />);
    await screen.findByLabelText("New note");
    return { core, onClose, ...utils };
}

function composer() {
    return screen.getByLabelText("New note") as HTMLTextAreaElement;
}

function root(container: HTMLElement): HTMLElement {
    return container.querySelector(".mn-root") as HTMLElement;
}

function chooseFiles(files: File[]) {
    fireEvent.change(screen.getByLabelText("Choose files to attach"), { target: { files } });
}

function composerError(container: HTMLElement): string | null {
    return container.querySelector(".mn-composer-error")?.textContent ?? null;
}

function attachment(name: string, filename: string, type: string, size = 4): NoteAttachment {
    return { name, filename, type, size };
}

beforeEach(() => {
    resetViewDraftForTests();
    clearAttachmentCacheForTests();
    setRestApiHandlerForTests(undefined);
    FakeMediaRecorder.instances = [];
    trackStop.mockClear();
    markup.saved = false;
    markup.readonly = false;
    markup.exports = 0;
    markup.exportOpts = [];
    markup.insertions = [];
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    installMicrophone();
});

afterEach(() => {
    cleanup();
    clearAttachmentCacheForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setShowToastForTests(undefined);
    setRestApiHandlerForTests(undefined);
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
});

describe("MemosChatView attachments", () => {
    it("uploads a chosen file into a pending chip and sends an attachment-only note", async () => {
        const { core, container } = await loaded();
        chooseFiles([pngFile()]);
        const chip = (await waitFor(() => {
            const el = container.querySelector('.mn-pending-chip[data-status="done"]');
            expect(el).not.toBeNull();
            return el as HTMLElement;
        }));
        expect(chip.textContent).toContain("photo.png");
        expect(chip.querySelector(".mn-pending-name")?.textContent).toBe("photo.png");
        expect(composer().value).toBe("");
        // Attachment-only notes are sendable once the upload is done.
        const send = screen.getByLabelText("Send note") as HTMLButtonElement;
        expect(send.disabled).toBe(false);

        fireEvent.click(send);
        await waitFor(() => expect(core.callsOf("createNote")).toHaveLength(1));
        const created = core.callsOf("createNote")[0] as { content: string; attachments: string[] };
        expect(created.content).toBe("");
        expect(created.attachments).toEqual(["up-1"]);
        const note = [...core.notes.values()][0];
        expect(note.attachments).toEqual([{ name: "local/up-1", filename: "photo.png", type: "image/png", size: 4 }]);
        await waitFor(() => expect(container.querySelector(".mn-pending")).toBeNull());
        // The new bubble renders the uploaded image from local staging.
        expect(await screen.findByAltText("photo.png")).toBeTruthy();
    });

    it("sends a note with both text and an attachment", async () => {
        const { core, container } = await loaded();
        fireEvent.change(composer(), { target: { value: "look at this" } });
        chooseFiles([pngFile("cat.png")]);
        await waitFor(() => expect(container.querySelector('.mn-pending-chip[data-status="done"]')).not.toBeNull());
        fireEvent.click(screen.getByLabelText("Send note"));
        await waitFor(() => expect(core.callsOf("createNote")).toHaveLength(1));
        expect(core.callsOf("createNote")[0]).toMatchObject({ content: "look at this", attachments: ["up-1"] });
        expect(composer().value).toBe("");
    });

    it("removes a pending upload and tells the core to cancel it", async () => {
        const { core, container } = await loaded();
        chooseFiles([pngFile("drop.png")]);
        await waitFor(() => expect(container.querySelector('.mn-pending-chip[data-status="done"]')).not.toBeNull());
        fireEvent.click(screen.getByRole("button", { name: "Remove drop.png" }));
        expect(container.querySelector(".mn-pending")).toBeNull();
        await waitFor(() => expect(core.callsOf("cancelAttachment")).toHaveLength(1));
        expect(core.callsOf("cancelAttachment")[0]).toEqual({ uploadId: "up-1" });
        expect(core.uploads.has("up-1")).toBe(false);
    });

    it("shows an upload error chip and retries the failed file", async () => {
        const { core, container } = await loaded({}, c => c.failNext("beginAttachment", { code: "invalid_input", message: "Disk is full" }));
        chooseFiles([pngFile("retry.png")]);
        const chip = await waitFor(() => {
            const el = container.querySelector('.mn-pending-chip[data-status="error"]');
            expect(el).not.toBeNull();
            return el as HTMLElement;
        });
        expect(chip.getAttribute("role")).toBe("alert");
        expect(chip.textContent).toContain("retry.png");
        expect(chip.textContent).toContain("Disk is full");
        expect(chip.getAttribute("title")).toBe("Disk is full");
        // Failed uploads block sending until retried or removed.
        fireEvent.change(composer(), { target: { value: "text" } });
        fireEvent.click(screen.getByLabelText("Send note"));
        expect(core.callsOf("createNote")).toHaveLength(0);
        expect(composerError(container)).toBe("Retry or remove the failed attachment first.");

        fireEvent.click(within(chip).getByRole("button", { name: "Retry" }));
        await waitFor(() => expect(container.querySelector('.mn-pending-chip[data-status="done"]')).not.toBeNull());
        expect(core.uploads.size).toBe(1);
        fireEvent.click(screen.getByLabelText("Send note"));
        await waitFor(() => expect(core.callsOf("createNote")).toHaveLength(1));
        expect(core.callsOf("createNote")[0]).toMatchObject({ content: "text", attachments: ["up-1"] });
    });

    it("rejects files that cannot be uploaded and files beyond the per-note limit", async () => {
        const { container } = await loaded();
        const oversized = { name: "huge.bin", type: "application/octet-stream", size: 11 * 1024 * 1024 } as File;
        chooseFiles([oversized]);
        expect(composerError(container)).toContain("too large");
        expect(container.querySelector(".mn-pending")).toBeNull();

        chooseFiles(Array.from({ length: 11 }, (_, i) => pngFile(`p${i}.png`, [1, i])));
        await waitFor(() => expect(container.querySelectorAll(".mn-pending-chip").length).toBe(10));
        expect(composerError(container)).toContain("You can attach up to 10 files");
    });

    it("restores the draft, error message and pending uploads when sending fails", async () => {
        const { core, container } = await loaded();
        fireEvent.change(composer(), { target: { value: "keep me" } });
        chooseFiles([pngFile("keep.png")]);
        await waitFor(() => expect(container.querySelector('.mn-pending-chip[data-status="done"]')).not.toBeNull());
        core.failNext("createNote", { code: "invalid_input", message: "Write failed" });
        fireEvent.click(screen.getByLabelText("Send note"));
        await waitFor(() => expect(composerError(container)).toBe("Write failed"));
        expect(composer().value).toBe("keep me");
        const chip = container.querySelector('.mn-pending-chip[data-status="done"]');
        expect(chip?.textContent).toContain("keep.png");
        expect([...core.notes.values()].filter(n => n.content === "keep me")).toHaveLength(0);

        // Retrying from the restored state works and reuses the same upload.
        fireEvent.click(screen.getByLabelText("Send note"));
        await waitFor(() => expect(core.callsOf("createNote")).toHaveLength(2));
        expect(core.callsOf("createNote")[1]).toMatchObject({ content: "keep me", attachments: ["up-1"] });
        await waitFor(() => expect(container.querySelector(".mn-pending")).toBeNull());
    });

    it("shows the drop overlay on file drags and attaches dropped files", async () => {
        const { container } = await loaded();
        const file = pngFile("dropped.png");
        fireEvent.dragOver(root(container), { dataTransfer: { files: [file], types: ["Files"] } });
        expect(container.querySelector(".mn-drop-overlay")?.textContent).toContain("Drop files to attach");
        fireEvent.dragLeave(root(container), { relatedTarget: document.body, dataTransfer: { files: [file], types: ["Files"] } });
        expect(container.querySelector(".mn-drop-overlay")).toBeNull();

        fireEvent.dragOver(root(container), { dataTransfer: { files: [file], types: ["Files"] } });
        fireEvent.drop(root(container), { dataTransfer: { files: [file], types: ["Files"] } });
        expect(container.querySelector(".mn-drop-overlay")).toBeNull();
        await waitFor(() => expect(container.querySelector('.mn-pending-chip[data-status="done"]')?.textContent).toContain("dropped.png"));
    });

    it("ignores non-file drags and attaches files pasted into the composer", async () => {
        const { container } = await loaded();
        fireEvent.dragOver(root(container), { dataTransfer: { files: [], types: ["text/plain"] } });
        expect(container.querySelector(".mn-drop-overlay")).toBeNull();

        fireEvent.paste(composer(), { clipboardData: { files: [pngFile("pasted.png")], types: ["Files"] } });
        await waitFor(() => expect(container.querySelector('.mn-pending-chip[data-status="done"]')?.textContent).toContain("pasted.png"));
    });
});

describe("MemosChatView pickers and media", () => {
    it("downloads a picked GIF through the core instead of renderer fetch, uploads it and sends it", async () => {
        // Mimic Discord's CSP: any renderer fetch rejects.
        const fetchMock = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
        vi.stubGlobal("fetch", fetchMock);
        setRestApiHandlerForTests(() => ({
            status: 200,
            body: { gifs: [{ id: "g1", title: "Happy Dance", src: "https://media.example/g1.gif", preview: "https://media.example/tiny.gif" }] },
        }));
        const { core, container } = await loaded();
        core.addRemoteImage("https://media.example/g1.gif", "g1.gif", "image/gif", [71, 73, 70, 56, 57, 97]);
        fireEvent.change(composer(), { target: { value: "party" } });
        fireEvent.click(screen.getByLabelText("Open GIF picker"));
        const dialog = await screen.findByRole("dialog", { name: "GIF picker" });
        const gifButton = await within(dialog).findByRole("button", { name: "Send GIF Happy Dance" });
        fireEvent.click(gifButton);

        await waitFor(() => expect(core.callsOf("createNote")).toHaveLength(1));
        expect(core.callsOf("fetchRemoteImage")).toEqual([{ url: "https://media.example/g1.gif" }]);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(core.callsOf("createNote")[0]).toMatchObject({ content: "party", attachments: ["up-1"] });
        expect(core.uploads.get("up-1")).toMatchObject({ filename: "gif-g1.gif", type: "image/gif", finished: true });
        expect(composer().value).toBe("");
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "GIF picker" })).toBeNull());
        expect(await screen.findByAltText("gif-g1.gif")).toBeTruthy();
        expect(container.querySelector(".mn-composer-error")).toBeNull();
    });

    it("shows a composer error and stays idle when the core GIF download fails", async () => {
        const fetchMock = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
        vi.stubGlobal("fetch", fetchMock);
        setRestApiHandlerForTests(() => ({
            status: 200,
            body: { gifs: [{ id: "g1", title: "Broken", src: "https://media.example/bad.gif" }] },
        }));
        const { core, container } = await loaded();
        fireEvent.click(screen.getByLabelText("Open GIF picker"));
        fireEvent.click(await screen.findByRole("button", { name: "Send GIF Broken" }));
        await waitFor(() => expect(composerError(container)).toBe("Couldn't load that GIF"));
        expect(core.callsOf("fetchRemoteImage")).toEqual([{ url: "https://media.example/bad.gif" }]);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(core.callsOf("createNote")).toHaveLength(0);
        expect(container.querySelector(".mn-pending")).toBeNull();
        expect((screen.getByLabelText("Open GIF picker") as HTMLButtonElement).disabled).toBe(false);
    });

    it("treats a core GIF download that becomes offline as an offline connection", async () => {
        setRestApiHandlerForTests(() => ({
            status: 200,
            body: { gifs: [{ id: "g1", title: "Offline", src: "https://media.example/offline.gif" }] },
        }));
        const { core, container } = await loaded({}, c => {
            c.failNext("fetchRemoteImage", { code: "core_offline", message: "Core offline" });
        });
        fireEvent.click(screen.getByLabelText("Open GIF picker"));
        fireEvent.click(await screen.findByRole("button", { name: "Send GIF Offline" }));
        await waitFor(() => expect(composerError(container)).toBe("Couldn't load that GIF"));
        expect(core.callsOf("fetchRemoteImage")).toHaveLength(1);
        expect(core.callsOf("createNote")).toHaveLength(0);
    });

    it("sends a picked sticker as an SVG attachment", async () => {
        const { core } = await loaded();
        fireEvent.click(screen.getByLabelText("Open sticker picker"));
        const dialog = await screen.findByRole("dialog", { name: "Sticker picker" });
        const first = STICKER_PACKS[0].stickers[0];
        fireEvent.click(within(dialog).getByRole("button", { name: `Send sticker ${first.label}` }));
        await waitFor(() => expect(core.callsOf("createNote")).toHaveLength(1));
        expect(core.callsOf("createNote")[0]).toMatchObject({ content: "", attachments: ["up-1"] });
        expect(core.uploads.get("up-1")).toMatchObject({ filename: `sticker-${first.id}.svg`, type: "image/svg+xml", finished: true });
    });

    it("inserts an emoji from the picker into the draft at the caret and keeps the picker flow", async () => {
        const { container } = await loaded();
        fireEvent.change(composer(), { target: { value: "hi" } });
        fireEvent.click(screen.getByLabelText("Add Emoji"));
        const dialog = await screen.findByRole("dialog", { name: "Emoji picker" });
        const first = EMOJI_CATEGORIES[0].emojis[0];
        fireEvent.click(within(dialog).getByRole("button", { name: first.name }));
        expect(screen.queryByRole("dialog", { name: "Emoji picker" })).toBeNull();
        expect(composer().value).toBe(`hi ${first.char}`);
        expect(composerError(container)).toBeNull();
    });

    it("exports a drawing from the markup editor into the composer as an attachment", async () => {
        const { core, container } = await loaded();
        fireEvent.click(screen.getByLabelText("Open drawing editor"));
        const dialog = await screen.findByRole("dialog", { name: "Drawing editor" });
        expect(screen.getByTestId("mock-canvas")).toBeTruthy();
        fireEvent.click(within(dialog).getByRole("button", { name: "Save drawing" }));
        await waitFor(() => expect(container.querySelector('.mn-pending-chip[data-status="done"]')?.textContent).toContain("drawing-20261225-120000.canvas.png"));
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Drawing editor" })).toBeNull());
        expect(markup.exports).toBe(1);
        expect(markup.saved).toBe(true);
        expect(markup.readonly).toBe(false);
        expect(core.uploads.get("up-1")).toMatchObject({ filename: "drawing-20261225-120000.canvas.png", type: "image/png" });
        fireEvent.click(screen.getByLabelText("Send note"));
        await waitFor(() => expect(core.callsOf("createNote")).toHaveLength(1));
        expect(core.callsOf("createNote")[0]).toMatchObject({ content: "", attachments: ["up-1"] });
    });
});

describe("MemosChatView voice notes", () => {
    it("records audio from the composer, stops, uploads and sends a voice-note attachment", async () => {
        const { core, container } = await loaded();
        fireEvent.click(screen.getByLabelText("Record audio"));
        const status = await screen.findByRole("status", { name: "Recording audio" });
        expect(status.textContent).toContain("Recording 00:00");
        expect((screen.getByLabelText("Record audio") as HTMLButtonElement).disabled).toBe(true);
        expect((screen.getByLabelText("Send note") as HTMLButtonElement).disabled).toBe(true);

        // Sending is refused while recording (keyboard path).
        fireEvent.change(composer(), { target: { value: "cannot send yet" } });
        fireEvent.keyDown(composer(), { key: "Enter" });
        expect(core.callsOf("createNote")).toHaveLength(0);
        expect(composerError(container)).toBe("Stop recording first, or cancel it.");

        fireEvent.click(within(status).getByRole("button", { name: "Stop" }));
        await waitFor(() => expect(container.querySelector('.mn-pending-chip[data-status="done"]')?.textContent).toMatch(/voice-note-\d{8}-\d{6}\.webm/));
        expect(trackStop).toHaveBeenCalledTimes(1);
        expect(container.querySelector(".mn-recording")).toBeNull();
        fireEvent.change(composer(), { target: { value: "" } });
        fireEvent.click(screen.getByLabelText("Send note"));
        await waitFor(() => expect(core.callsOf("createNote")).toHaveLength(1));
        const created = core.callsOf("createNote")[0] as { content: string; attachments: string[] };
        expect(created.content).toBe("");
        expect(created.attachments).toEqual(["up-1"]);
        expect(core.uploads.get("up-1")?.filename).toMatch(/^voice-note-\d{8}-\d{6}\.webm$/);
        expect(core.uploads.get("up-1")?.type).toBe("audio/webm");
    });

    it("cancels an in-progress recording without uploading anything", async () => {
        const { container } = await loaded();
        fireEvent.click(screen.getByLabelText("Record audio"));
        const status = await screen.findByRole("status", { name: "Recording audio" });
        fireEvent.click(within(status).getByRole("button", { name: "Cancel" }));
        expect(container.querySelector(".mn-recording")).toBeNull();
        expect(container.querySelector(".mn-pending")).toBeNull();
        expect(trackStop).toHaveBeenCalledTimes(1);
        expect(FakeMediaRecorder.instances[0].state).toBe("inactive");
        expect((screen.getByLabelText("Record audio") as HTMLButtonElement).disabled).toBe(false);
    });

    it("shows a microphone permission error and leaves the composer usable", async () => {
        Object.defineProperty(navigator, "mediaDevices", {
            configurable: true,
            value: {
                getUserMedia: vi.fn(async () => {
                    const err = new Error("denied");
                    err.name = "NotAllowedError";
                    throw err;
                }),
            },
        });
        const { container } = await loaded();
        fireEvent.click(screen.getByLabelText("Record audio"));
        await waitFor(() => expect(composerError(container)).toBe("Microphone permission was denied"));
        expect(container.querySelector(".mn-recording")).toBeNull();
        expect(FakeMediaRecorder.instances).toHaveLength(0);
        expect((screen.getByLabelText("Record audio") as HTMLButtonElement).disabled).toBe(false);
    });

    it("explains when voice recording is unsupported", async () => {
        vi.stubGlobal("MediaRecorder", undefined);
        const { container } = await loaded();
        fireEvent.click(screen.getByLabelText("Record audio"));
        await waitFor(() => expect(composerError(container)).toBe("Voice recording isn't supported here"));
        expect(container.querySelector(".mn-recording")).toBeNull();
    });
});

describe("MemosChatView media rendering", () => {
    it("renders attachments in bubbles and opens images in a lightbox closed by Escape", async () => {
        const att = attachment("attachments/pic", "beach.png", "image/png", 4);
        const { core, container } = await loaded({ notes: [{ content: "photo", attachments: [att] }] }, c => {
            c.addServerAttachment("pic", "beach.png", "image/png", new Uint8Array([137, 80, 78, 71]));
        });
        const open = await screen.findByRole("button", { name: "Open image beach.png" });
        expect(screen.getByAltText("beach.png")).toBeTruthy();

        fireEvent.click(open);
        const lightbox = await screen.findByRole("dialog", { name: "Image preview: beach.png" });
        expect(lightbox.getAttribute("aria-modal")).toBe("true");
        // Clicking the image inside the lightbox keeps it open.
        fireEvent.click(within(lightbox).getByAltText("beach.png"));
        expect(screen.getByRole("dialog", { name: "Image preview: beach.png" })).toBeTruthy();
        // Escape closes only the lightbox, not the Memos Notes pane.
        fireEvent.keyDown(root(container), { key: "Escape" });
        expect(screen.queryByRole("dialog", { name: "Image preview: beach.png" })).toBeNull();
        expect(screen.getByRole("dialog", { name: "Memos Notes" })).toBeTruthy();
    });

    it("edits a server image attachment and saves the PNG back in place without a pending chip", async () => {
        const att = attachment("attachments/markup-pic", "beach.png", "image/png", 4);
        const { core, container } = await loaded({ notes: [{ content: "photo", attachments: [att] }] }, c => {
            c.addServerAttachment("markup-pic", "beach.png", "image/png", new Uint8Array([1, 2, 3, 4]));
        });
        const img = await screen.findByAltText("beach.png");
        expect(img.getAttribute("src")).toContain("AQIDBA==");
        fireEvent.click(await screen.findByRole("button", { name: "Open image beach.png" }));
        const lightbox = await screen.findByRole("dialog", { name: "Image preview: beach.png" });
        fireEvent.click(within(lightbox).getByRole("button", { name: "Edit image with markup" }));

        const drawer = await screen.findByRole("dialog", { name: "Drawing editor" });
        expect(screen.queryByRole("dialog", { name: "Image preview: beach.png" })).toBeNull();
        await waitFor(() => expect(markup.insertions).toHaveLength(1));
        expect(markup.insertions[0].opts).toEqual({ background: true });
        expect(markup.insertions[0].blob).toBeInstanceOf(Blob);
        expect(markup.insertions[0].blob.type).toBe("image/png");
        expect(markup.insertions[0].blob.size).toBe(4);
        expect(core.callsOf("getAttachment").length).toBe(2);

        const save = await within(drawer).findByRole("button", { name: "Save drawing" });
        fireEvent.click(save);
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Drawing editor" })).toBeNull());
        expect(markup.exports).toBe(1);
        expect(markup.exportOpts).toEqual([{ padding: 0, scale: 1 }]);
        expect(markup.saved).toBe(true);

        // Saved in place: same attachment name/UID, no composer attachment added.
        await waitFor(() => expect(core.callsOf("replaceAttachment")).toHaveLength(1));
        expect(core.callsOf("replaceAttachment")[0]).toEqual({ name: "attachments/markup-pic", uploadId: "up-1" });
        expect(container.querySelector(".mn-pending")).toBeNull();
        expect(container.querySelector(".mn-pending-chip")).toBeNull();
        expect(composer().value).toBe("");
        expect(core.uploads.size).toBe(0);
        expect(core.serverAttachments.get("markup-pic")!.bytes).toEqual(new Uint8Array([137, 80, 78, 71]));
        expect(core.serverAttachments.get("markup-pic")!.filename).toBe("beach.png");
        const savedNote = [...core.notes.values()][0];
        expect(savedNote.attachments).toEqual([{ name: "attachments/markup-pic", filename: "beach.png", type: "image/png", size: 4 }]);
        expect(core.callsOf("createNote")).toHaveLength(0);

        // The mounted preview refetches and shows the new bytes.
        await waitFor(() => expect(core.callsOf("getAttachment").length).toBe(3));
        await waitFor(() => expect(screen.getByAltText("beach.png").getAttribute("src")).toContain("iVBORw=="));
    });

    it("keeps the drawing editor open and cleans up when an in-place save fails, then retries", async () => {
        const att = attachment("attachments/markup-pic", "beach.png", "image/png", 4);
        const { core, container } = await loaded({ notes: [{ content: "photo", attachments: [att] }] }, c => {
            c.addServerAttachment("markup-pic", "beach.png", "image/png", new Uint8Array([1, 2, 3, 4]));
            c.failNext("replaceAttachment", { code: "not_found", message: "Attachment not found" });
        });
        await screen.findByAltText("beach.png");
        fireEvent.click(await screen.findByRole("button", { name: "Open image beach.png" }));
        fireEvent.click(within(await screen.findByRole("dialog", { name: "Image preview: beach.png" })).getByRole("button", { name: "Edit image with markup" }));
        const drawer = await screen.findByRole("dialog", { name: "Drawing editor" });
        const save = await within(drawer).findByRole("button", { name: "Save drawing" });
        await waitFor(() => expect(save).toHaveProperty("disabled", false));
        fireEvent.click(save);

        await waitFor(() => expect(within(drawer).getByRole("alert").textContent).toContain("Attachment not found"));
        expect(screen.getByRole("dialog", { name: "Drawing editor" })).toBeTruthy();
        expect(container.querySelector(".mn-pending-chip")).toBeNull();
        expect(core.callsOf("createNote")).toHaveLength(0);
        await waitFor(() => expect(core.uploads.size).toBe(0));
        expect(core.serverAttachments.get("markup-pic")!.bytes).toEqual(new Uint8Array([1, 2, 3, 4]));
        expect([...core.notes.values()][0].attachments).toEqual([att]);
        expect(markup.saved).toBe(false);
        expect(core.callsOf("replaceAttachment")).toHaveLength(1);

        // Retry saves in place and closes the editor.
        fireEvent.click(within(drawer).getByRole("button", { name: "Save drawing" }));
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Drawing editor" })).toBeNull());
        expect(core.callsOf("replaceAttachment")).toHaveLength(2);
        expect(core.callsOf("replaceAttachment")[1]).toMatchObject({ name: "attachments/markup-pic" });
        expect(core.serverAttachments.get("markup-pic")!.bytes).toEqual(new Uint8Array([137, 80, 78, 71]));
        expect(markup.saved).toBe(true);
        expect(core.uploads.size).toBe(0);
    });

    it("replaces a local staged image attachment in place and updates its filename", async () => {
        const { core, container } = await loaded({}, c => {
            const staged = c.addUploadedAttachment("sketch.jpg", "image/jpeg", new Uint8Array([1, 2, 3]));
            c.addNote({ content: "local pic", attachments: [staged.attachment] });
        });
        const img = await screen.findByAltText("sketch.jpg");
        expect(img.getAttribute("src")).toContain("AQID");
        fireEvent.click(await screen.findByRole("button", { name: "Open image sketch.jpg" }));
        fireEvent.click(within(await screen.findByRole("dialog", { name: "Image preview: sketch.jpg" })).getByRole("button", { name: "Edit image with markup" }));
        await waitFor(() => expect(markup.insertions).toHaveLength(1));
        expect(markup.insertions[0].blob.type).toBe("image/jpeg");
        expect(markup.insertions[0].blob.size).toBe(3);

        const drawer = await screen.findByRole("dialog", { name: "Drawing editor" });
        const save = await within(drawer).findByRole("button", { name: "Save drawing" });
        await waitFor(() => expect(save).toHaveProperty("disabled", false));
        fireEvent.click(save);
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "Drawing editor" })).toBeNull());
        await waitFor(() => expect(core.callsOf("replaceAttachment")).toHaveLength(1));
        expect(core.callsOf("replaceAttachment")[0]).toEqual({ name: "local/up-1", uploadId: "up-2" });
        expect(markup.exportOpts).toEqual([{ padding: 0, scale: 1 }]);
        expect(container.querySelector(".mn-pending")).toBeNull();
        expect(core.uploads.has("up-2")).toBe(false);
        expect(core.uploads.get("up-1")).toMatchObject({ filename: "sketch.png", type: "image/png" });
        expect(core.uploads.get("up-1")!.bytes).toEqual(new Uint8Array([137, 80, 78, 71]));
        expect([...core.notes.values()][0].attachments).toEqual([
            { name: "local/up-1", filename: "sketch.png", type: "image/png", size: 4 },
        ]);
        // Preview refetches the replaced local bytes.
        await waitFor(() => expect(core.callsOf("getAttachment").length).toBe(3));
        await waitFor(() => expect(screen.getByAltText("sketch.png").getAttribute("src")).toContain("iVBORw=="));
    });

    it("loads a linked image for markup through the core RPC instead of renderer fetch", async () => {
        const fetchMock = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
        vi.stubGlobal("fetch", fetchMock);
        const url = "https://cdn.example.com/photo.png";
        const { core } = await loaded({ notes: [{ content: `pic ${url}` }] }, c => {
            c.addRemoteImage(url, "photo.png", "image/png", new Uint8Array([1, 2, 3]));
        });

        fireEvent.click(await screen.findByRole("button", { name: "Open image photo.png" }));
        const lightbox = await screen.findByRole("dialog", { name: "Image preview: photo.png" });
        fireEvent.click(within(lightbox).getByRole("button", { name: "Edit image with markup" }));

        expect(await screen.findByRole("dialog", { name: "Drawing editor" })).toBeTruthy();
        await waitFor(() => expect(markup.insertions).toHaveLength(1));
        expect(core.callsOf("fetchRemoteImage")).toEqual([{ url }]);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(markup.insertions[0].opts).toEqual({ background: true });
        expect(markup.insertions[0].blob.type).toBe("image/png");
        expect(markup.insertions[0].blob.size).toBe(3);
    });

    it("attaches an edited linked image as a new PNG chip instead of replacing in place", async () => {
        const url = "https://cdn.example.com/photo.png";
        const { core, container } = await loaded({ notes: [{ content: `pic ${url}` }] }, c => {
            c.addRemoteImage(url, "photo.png", "image/png", new Uint8Array([1, 2, 3]));
        });
        fireEvent.click(await screen.findByRole("button", { name: "Open image photo.png" }));
        fireEvent.click(within(await screen.findByRole("dialog", { name: "Image preview: photo.png" })).getByRole("button", { name: "Edit image with markup" }));
        const drawer = await screen.findByRole("dialog", { name: "Drawing editor" });
        await waitFor(() => expect(markup.insertions).toHaveLength(1));
        const save = within(drawer).getByRole("button", { name: "Save drawing" });
        await waitFor(() => expect(save).toHaveProperty("disabled", false));
        fireEvent.click(save);

        const chip = await waitFor(() => {
            const el = container.querySelector('.mn-pending-chip[data-status="done"]');
            expect(el).not.toBeNull();
            return el as HTMLElement;
        });
        expect(chip.textContent).toContain("photo.png");
        expect(core.callsOf("replaceAttachment")).toHaveLength(0);
        expect(markup.exportOpts).toEqual([{ padding: 0, scale: 1 }]);
        expect(core.uploads.get("up-1")).toMatchObject({ filename: "photo.png", type: "image/png" });
        expect(core.uploads.get("up-1")!.bytes).toEqual(new Uint8Array([137, 80, 78, 71]));
    });

    it("keeps the lightbox open with an error when a linked image can't be loaded for markup", async () => {
        const url = "https://cdn.example.com/photo.png";
        const { core, container } = await loaded({ notes: [{ content: `pic ${url}` }] }, c => {
            c.failNext("fetchRemoteImage", { code: "internal", message: "Couldn't load that image from the link" });
        });

        fireEvent.click(await screen.findByRole("button", { name: "Open image photo.png" }));
        const lightbox = await screen.findByRole("dialog", { name: "Image preview: photo.png" });
        fireEvent.click(within(lightbox).getByRole("button", { name: "Edit image with markup" }));

        await waitFor(() => expect(container.querySelector(".mn-banner-error")?.textContent).toContain("Couldn't load that image from the link"));
        expect(core.callsOf("fetchRemoteImage")).toEqual([{ url }]);
        expect(screen.getByRole("dialog", { name: "Image preview: photo.png" })).toBeTruthy();
        expect(screen.queryByRole("dialog", { name: "Drawing editor" })).toBeNull();
        expect(markup.insertions).toHaveLength(0);
    });

    it("renders video, audio and downloadable file attachments in notes", async () => {
        const attachments = [
            attachment("attachments/vid", "clip.mp4", "video/mp4", 4),
            attachment("attachments/snd", "memo.webm", "audio/webm", 3),
            attachment("attachments/doc", "notes.pdf", "application/pdf", 2048),
        ];
        await loaded({ notes: [{ content: "files", attachments }] }, c => {
            c.addServerAttachment("vid", "clip.mp4", "video/mp4", new Uint8Array([1, 2, 3, 4]));
            c.addServerAttachment("snd", "memo.webm", "audio/webm", new Uint8Array([1, 2, 3]));
            c.addServerAttachment("doc", "notes.pdf", "application/pdf", new Uint8Array(2048));
        });
        const video = await screen.findByLabelText("Video clip.mp4");
        expect(video.tagName).toBe("VIDEO");
        expect(screen.getByLabelText("Audio memo.webm").tagName).toBe("AUDIO");
        const file = screen.getByRole("link", { name: "Download notes.pdf" });
        expect(file.getAttribute("download")).toBe("notes.pdf");
        expect(file.textContent).toContain("2.0 KB");
    });
});
