// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_ATTACHMENT_BYTES } from "../../src/userplugins/memosNotes/ui/attachmentUtils";
import {
    pickVoiceMime,
    recordingSupported,
    recordErrorMessage,
    startVoiceRecording,
    VOICE_MIME_CANDIDATES,
    voiceExtensionForMime,
    voiceNoteFilename,
} from "../../src/userplugins/memosNotes/ui/voiceRecorder";

interface FakeRecorderConfig {
    supported?: string[];
    chunks?: Blob[];
    mimeType?: string;
    throwOnMimeCtor?: boolean;
    throwOnCtor?: boolean;
    throwOnStart?: boolean;
    throwOnStop?: boolean;
}

class FakeMediaRecorder {
    static instances: FakeMediaRecorder[] = [];
    static config: FakeRecorderConfig = {};
    static isTypeSupported(mime: string): boolean {
        return (FakeMediaRecorder.config.supported ?? ["audio/webm;codecs=opus"]).includes(mime);
    }
    state: "inactive" | "recording" = "inactive";
    mimeType: string;
    stream: unknown;
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: (() => void) | null = null;
    usedOpts: MediaRecorderOptions | undefined;
    constructor(stream: unknown, opts?: MediaRecorderOptions) {
        const cfg = FakeMediaRecorder.config;
        if (cfg.throwOnMimeCtor && opts?.mimeType) throw new Error("unsupported mime");
        if (cfg.throwOnCtor) throw new Error("ctor exploded");
        this.stream = stream;
        this.usedOpts = opts;
        this.mimeType = cfg.mimeType ?? opts?.mimeType ?? "audio/webm";
        FakeMediaRecorder.instances.push(this);
    }
    start() {
        if (FakeMediaRecorder.config.throwOnStart) throw new Error("start failed");
        this.state = "recording";
    }
    stop() {
        if (FakeMediaRecorder.config.throwOnStop) throw new Error("stop failed");
        this.state = "inactive";
        for (const chunk of FakeMediaRecorder.config.chunks ?? [new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" })]) {
            this.ondataavailable?.({ data: chunk });
        }
        this.onstop?.();
    }
    emitError() {
        this.onerror?.();
    }
}

const trackStop = vi.fn();
const getTracks = vi.fn(() => [{ stop: trackStop }]);

function installMicrophone(impl?: () => Promise<MediaStream>) {
    Object.defineProperty(navigator, "mediaDevices", {
        configurable: true,
        value: {
            getUserMedia: vi.fn(impl ?? (async () => ({ getTracks }) as unknown as MediaStream)),
        },
    });
}

beforeEach(() => {
    FakeMediaRecorder.instances = [];
    FakeMediaRecorder.config = {};
    trackStop.mockClear();
    getTracks.mockClear();
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    installMicrophone();
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
});

describe("voiceRecorder helpers", () => {
    it("formats Memos voice-note filenames and MIME extensions", () => {
        const date = new Date(2026, 11, 25, 9, 5, 7);
        expect(voiceNoteFilename(date, "audio/webm;codecs=opus")).toBe("voice-note-20261225-090507.webm");
        expect(voiceNoteFilename(date, "audio/mp4")).toBe("voice-note-20261225-090507.m4a");
        expect(voiceNoteFilename(date, "audio/ogg;codecs=opus")).toBe("voice-note-20261225-090507.ogg");
        expect(voiceNoteFilename(date, "audio/wav")).toBe("voice-note-20261225-090507.wav");
        expect(voiceNoteFilename(date, "audio/mpeg")).toBe("voice-note-20261225-090507.mp3");
        expect(voiceNoteFilename(date, "")).toBe("voice-note-20261225-090507.webm");
        expect(voiceExtensionForMime("AUDIO/MP4")).toBe("m4a");
        expect(voiceExtensionForMime("audio/x-m4a")).toBe("m4a");
        expect(voiceExtensionForMime("audio/x-wav")).toBe("wav");
        expect(voiceExtensionForMime("weird/type")).toBe("webm");
    });

    it("picks the first supported voice MIME and falls back gracefully", () => {
        FakeMediaRecorder.config = { supported: ["audio/webm;codecs=opus", "audio/webm"] };
        expect(pickVoiceMime()).toBe("audio/webm;codecs=opus");
        FakeMediaRecorder.config = { supported: ["audio/mp4"] };
        expect(pickVoiceMime()).toBe("audio/mp4");
        FakeMediaRecorder.config = { supported: [] };
        expect(pickVoiceMime()).toBe("");
        expect(VOICE_MIME_CANDIDATES).toContain("audio/webm");
        expect(recordErrorMessage("unsupported")).toContain("supported here");
        expect(recordErrorMessage("microphone-denied")).toContain("denied");
        expect(recordErrorMessage("no-microphone")).toContain("No microphone");
        expect(recordErrorMessage("recording-failed")).toContain("Couldn't record");
    });

    it("detects unsupported environments", () => {
        expect(recordingSupported()).toBe(true);
        vi.stubGlobal("MediaRecorder", undefined);
        expect(recordingSupported()).toBe(false);
    });
});

describe("startVoiceRecording", () => {
    it("reports unsupported without MediaRecorder or getUserMedia", async () => {
        vi.stubGlobal("MediaRecorder", undefined);
        const res = await startVoiceRecording();
        expect(res).toMatchObject({ ok: false, error: { code: "unsupported" } });

        vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
        Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
        const res2 = await startVoiceRecording();
        expect(res2).toMatchObject({ ok: false, error: { code: "unsupported" } });
    });

    it.each([
        ["NotAllowedError", "microphone-denied"],
        ["SecurityError", "microphone-denied"],
        ["PermissionDeniedError", "microphone-denied"],
        ["NotFoundError", "no-microphone"],
        ["DevicesNotFoundError", "no-microphone"],
        ["NotReadableError", "recording-failed"],
    ] as const)("classifies getUserMedia %s as %s", async (name, code) => {
        installMicrophone(async () => {
            const err = new Error("boom");
            err.name = name;
            throw err;
        });
        const res = await startVoiceRecording();
        expect(res).toMatchObject({ ok: false, error: { code } });
        if (!res.ok) expect(res.error.message).toBe(recordErrorMessage(code));
    });

    it("records, emits elapsed seconds, and returns a voice-note File on stop", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 11, 25, 14, 3, 9));
        const elapsed: number[] = [];
        const res = await startVoiceRecording(s => elapsed.push(s));
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        const rec = FakeMediaRecorder.instances[0];
        expect(rec.usedOpts).toEqual({ mimeType: "audio/webm;codecs=opus" });
        expect(rec.state).toBe("recording");
        expect(elapsed).toEqual([0]);
        vi.advanceTimersByTime(1500);
        expect(elapsed).toEqual([0, 0, 1, 1]);

        const stopped = await res.recording.stop();
        expect(stopped.ok).toBe(true);
        if (!stopped.ok) return;
        expect(stopped.file).toBeInstanceOf(File);
        expect(stopped.file.name).toBe("voice-note-20261225-140310.webm");
        expect(stopped.file.type).toBe("audio/webm");
        expect(stopped.file.size).toBe(3);
        expect(trackStop).toHaveBeenCalledTimes(1);
        // Timer stops after recording ends.
        vi.advanceTimersByTime(5000);
        expect(elapsed).toEqual([0, 0, 1, 1]);

        const again = await res.recording.stop();
        expect(again).toEqual(stopped);
        expect(again.ok && again.file).toBe(stopped.file);
    });

    it("uses the first non-empty data chunk when multiple arrive and supports audio/mp4 names", async () => {
        FakeMediaRecorder.config = {
            supported: ["audio/webm;codecs=opus"],
            mimeType: "audio/mp4",
            chunks: [
                new Blob([], { type: "audio/mp4" }),
                new Blob([new Uint8Array([1, 2])], { type: "audio/mp4" }),
                new Blob([new Uint8Array([3])], { type: "audio/mp4" }),
            ],
        };
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 0, 2, 3, 4, 5));
        const res = await startVoiceRecording();
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        const stopped = await res.recording.stop();
        expect(stopped.ok).toBe(true);
        if (!stopped.ok) return;
        expect(stopped.file.name).toBe("voice-note-20260102-030405.m4a");
        expect(stopped.file.type).toBe("audio/mp4");
        expect(stopped.file.size).toBe(3);
    });

    it("falls back to a default recorder when the chosen mime is rejected", async () => {
        FakeMediaRecorder.config = { throwOnMimeCtor: true };
        const res = await startVoiceRecording();
        expect(res.ok).toBe(true);
        expect(FakeMediaRecorder.instances[0].usedOpts).toBeUndefined();
        if (res.ok) await res.recording.stop();
    });

    it("reports recording-failed and releases tracks when MediaRecorder cannot start", async () => {
        FakeMediaRecorder.config = { throwOnStart: true };
        const res = await startVoiceRecording();
        expect(res).toMatchObject({ ok: false, error: { code: "recording-failed" } });
        expect(trackStop).toHaveBeenCalledTimes(1);

        FakeMediaRecorder.config = { throwOnCtor: true };
        const res2 = await startVoiceRecording();
        expect(res2).toMatchObject({ ok: false, error: { code: "recording-failed" } });
        expect(trackStop).toHaveBeenCalledTimes(2);
    });

    it("fails cleanly when the recorder errors during recording", async () => {
        const res = await startVoiceRecording();
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        FakeMediaRecorder.instances[0].emitError();
        expect(await res.recording.stop()).toEqual({ ok: false, error: "Couldn't record audio" });
        expect(trackStop).toHaveBeenCalledTimes(1);

        const res2 = await startVoiceRecording();
        expect(res2.ok).toBe(true);
        if (!res2.ok) return;
        const pending = res2.recording.stop();
        // onerror fires before onstop while stop is pending.
        expect(await pending).toEqual({ ok: true, file: expect.any(File) });
    });

    it("rejects empty recordings, oversized recordings, and stop failures", async () => {
        FakeMediaRecorder.config = { chunks: [] };
        const emptyRes = await startVoiceRecording();
        if (!emptyRes.ok) throw new Error("expected recording");
        expect(await emptyRes.recording.stop()).toEqual({ ok: false, error: "Nothing was recorded" });

        FakeMediaRecorder.config = { chunks: [{ size: MAX_ATTACHMENT_BYTES + 1 } as unknown as Blob] };
        const bigRes = await startVoiceRecording();
        if (!bigRes.ok) throw new Error("expected recording");
        expect(await bigRes.recording.stop()).toEqual({ ok: false, error: "Recording is too large (max 10 MB)" });

        FakeMediaRecorder.config = { throwOnStop: true };
        const brokenRes = await startVoiceRecording();
        if (!brokenRes.ok) throw new Error("expected recording");
        expect(await brokenRes.recording.stop()).toEqual({ ok: false, error: "Couldn't record audio" });
    });

    it("cancel() stops tracks without resolving stop and is idempotent", async () => {
        const res = await startVoiceRecording();
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        const rec = FakeMediaRecorder.instances[0];
        res.recording.cancel();
        expect(rec.onstop).toBeNull();
        expect(rec.ondataavailable).toBeNull();
        expect(rec.state).toBe("inactive");
        expect(trackStop).toHaveBeenCalledTimes(1);
        res.recording.cancel();
        expect(trackStop).toHaveBeenCalledTimes(1);
        expect(await res.recording.stop()).toEqual({ ok: false, error: "Recording already stopped" });
    });
});
