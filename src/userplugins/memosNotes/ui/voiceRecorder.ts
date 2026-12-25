/**
 * Voice-note recorder built on MediaRecorder. Produces a File named like the
 * Memos voice-note attachments: `voice-note-<date>-<time>.<ext>`.
 */
import { MAX_ATTACHMENT_BYTES } from "./attachmentUtils";

export const VOICE_MIME_CANDIDATES = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
] as const;

export function voiceExtensionForMime(mime: string): string {
    const base = (mime || "").split(";")[0].trim().toLowerCase();
    if (base === "audio/mp4" || base === "audio/m4a" || base === "audio/x-m4a") return "m4a";
    if (base === "audio/ogg") return "ogg";
    if (base === "audio/wav" || base === "audio/x-wav") return "wav";
    if (base === "audio/mpeg") return "mp3";
    return "webm";
}

export function voiceNoteFilename(date: Date, mime: string): string {
    const pad = (n: number, w = 2) => String(n).padStart(w, "0");
    const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
    const time = `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
    return `voice-note-${stamp}-${time}.${voiceExtensionForMime(mime)}`;
}

export function pickVoiceMime(): string {
    const MR = typeof MediaRecorder !== "undefined" ? MediaRecorder : undefined;
    const isTypeSupported = MR && typeof (MR as unknown as { isTypeSupported?: (m: string) => boolean }).isTypeSupported === "function"
        ? (MR as unknown as { isTypeSupported: (m: string) => boolean }).isTypeSupported.bind(MR)
        : null;
    if (isTypeSupported) {
        for (const mime of VOICE_MIME_CANDIDATES) {
            try {
                if (isTypeSupported(mime)) return mime;
            } catch { /* continue */ }
        }
    }
    return "";
}

export function recordingSupported(): boolean {
    return (
        typeof navigator !== "undefined" &&
        !!navigator.mediaDevices &&
        typeof navigator.mediaDevices.getUserMedia === "function" &&
        typeof MediaRecorder !== "undefined"
    );
}

export type RecordErrorCode = "unsupported" | "microphone-denied" | "no-microphone" | "recording-failed";

export interface RecordError {
    code: RecordErrorCode;
    message: string;
}

export function recordErrorMessage(code: RecordErrorCode): string {
    switch (code) {
        case "unsupported": return "Voice recording isn't supported here";
        case "microphone-denied": return "Microphone permission was denied";
        case "no-microphone": return "No microphone was found";
        default: return "Couldn't record audio";
    }
}

function classifyGetUserMediaError(e: unknown): RecordError {
    const name = e && typeof e === "object" && "name" in e ? String((e as { name?: unknown }).name) : "";
    if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
        return { code: "microphone-denied", message: recordErrorMessage("microphone-denied") };
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        return { code: "no-microphone", message: recordErrorMessage("no-microphone") };
    }
    return { code: "recording-failed", message: recordErrorMessage("recording-failed") };
}

export interface ActiveRecording {
    stop(): Promise<{ ok: true; file: File } | { ok: false; error: string }>;
    cancel(): void;
}

export async function startVoiceRecording(onElapsed?: (seconds: number) => void): Promise<{ ok: true; recording: ActiveRecording } | { ok: false; error: RecordError }> {
    if (!recordingSupported()) {
        return { ok: false, error: { code: "unsupported", message: recordErrorMessage("unsupported") } };
    }
    let stream: MediaStream;
    try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
        return { ok: false, error: classifyGetUserMediaError(e) };
    }

    const stopTracks = () => {
        try {
            for (const track of stream.getTracks()) track.stop();
        } catch { /* ignore */ }
    };

    const mime = pickVoiceMime();
    let recorder: MediaRecorder;
    try {
        recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch {
        try {
            recorder = new MediaRecorder(stream);
        } catch {
            stopTracks();
            return { ok: false, error: { code: "recording-failed", message: recordErrorMessage("recording-failed") } };
        }
    }

    const chunks: Blob[] = [];
    let totalBytes = 0;
    let tooLarge = false;
    let finished = false;
    let finalResult: { ok: true; file: File } | { ok: false; error: string } | null = null;
    const waiters: Array<(result: { ok: true; file: File } | { ok: false; error: string }) => void> = [];
    let stopRequested = false;
    const startedAt = Date.now();
    let timer: ReturnType<typeof setInterval> | null = null;
    const stopTimer = () => {
        if (timer !== null) {
            clearInterval(timer);
            timer = null;
        }
    };

    recorder.ondataavailable = (event: BlobEvent) => {
        const data = event.data;
        if (!data || data.size === 0) return;
        totalBytes += data.size;
        if (totalBytes > MAX_ATTACHMENT_BYTES) tooLarge = true;
        chunks.push(data);
    };
    recorder.onerror = () => {
        finish({ ok: false, error: recordErrorMessage("recording-failed") });
    };
    recorder.onstop = () => {
        finish(null);
    };

    function finish(forced: { ok: true; file: File } | { ok: false; error: string } | null) {
        if (finished) return;
        finished = true;
        stopTimer();
        stopTracks();
        let result = forced;
        if (!result) {
            if (tooLarge || totalBytes > MAX_ATTACHMENT_BYTES) {
                result = { ok: false, error: "Recording is too large (max 10 MB)" };
            } else {
                const actualMime = recorder.mimeType || mime || "audio/webm";
                const blob = new Blob(chunks, { type: actualMime.split(";")[0] || "audio/webm" });
                if (blob.size === 0) {
                    result = { ok: false, error: "Nothing was recorded" };
                } else if (blob.size > MAX_ATTACHMENT_BYTES) {
                    result = { ok: false, error: "Recording is too large (max 10 MB)" };
                } else {
                    const file = new File([blob], voiceNoteFilename(new Date(), actualMime), {
                        type: actualMime.split(";")[0] || "audio/webm",
                    });
                    result = { ok: true, file };
                }
            }
        }
        finalResult = result;
        const pending = waiters.splice(0);
        for (const cb of pending) cb(result);
    }

    try {
        recorder.start();
    } catch {
        finish({ ok: false, error: recordErrorMessage("recording-failed") });
        return { ok: false, error: { code: "recording-failed", message: recordErrorMessage("recording-failed") } };
    }

    if (onElapsed) {
        onElapsed(0);
        timer = setInterval(() => {
            if (finished) return;
            onElapsed(Math.floor((Date.now() - startedAt) / 1000));
        }, 500);
    }

    const recording: ActiveRecording = {
        stop() {
            return new Promise(resolve => {
                if (finished) {
                    resolve(finalResult ?? { ok: false, error: "Recording already stopped" });
                    return;
                }
                waiters.push(resolve);
                if (stopRequested) return;
                stopRequested = true;
                try {
                    recorder.stop();
                } catch {
                    finish({ ok: false, error: recordErrorMessage("recording-failed") });
                }
            });
        },
        cancel() {
            if (finished) return;
            finished = true;
            stopTimer();
            try {
                recorder.onstop = null;
                recorder.ondataavailable = null;
                if (recorder.state !== "inactive") recorder.stop();
            } catch { /* ignore */ }
            stopTracks();
            const cancelled = { ok: false as const, error: "Recording already stopped" };
            const pending = waiters.splice(0);
            for (const cb of pending) cb(cancelled);
        },
    };

    return { ok: true, recording };
}
