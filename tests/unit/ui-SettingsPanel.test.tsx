// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SettingsPanel from "../../src/userplugins/memosNotes/ui/SettingsPanel.tsx";
import type { CoreStatus, PublicSettings } from "../../src/userplugins/memosNotes/types.ts";
import { makeFakeCore, type FakeCoreOptions } from "../helpers/fake-client.ts";

afterEach(cleanup);

async function renderPanel(opts: FakeCoreOptions = {}, settingsOverride: Partial<PublicSettings> = {}) {
    const core = makeFakeCore(opts);
    const settings: PublicSettings = { ...core.settings, ...settingsOverride };
    core.settings = settings;
    const st = await core.client.status();
    const status: CoreStatus = st.ok ? st.value : null as unknown as CoreStatus;
    const onSaved = vi.fn();
    const onClose = vi.fn();
    const onBackupDone = vi.fn();
    render(
        <SettingsPanel
            client={core.client}
            settings={settings}
            status={status}
            onSaved={onSaved}
            onClose={onClose}
            onBackupDone={onBackupDone}
        />,
    );
    return { core, onSaved, onClose, onBackupDone };
}

function set(id: string, value: string) {
    fireEvent.change(document.getElementById(id)!, { target: { value } });
}

function submit() {
    return act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    });
}

describe("SettingsPanel rendering", () => {
    it("shows header info and current values", async () => {
        await renderPanel({ conn: { memosVersion: "26.11.3" } });
        expect(screen.getByRole("region", { name: "Memos Notes settings" })).toBeTruthy();
        expect(screen.getByText("Settings")).toBeTruthy();
        expect(screen.getByText("Core v1.0.0 · Memos 26.11.3 · port 5321")).toBeTruthy();
        expect((document.getElementById("mn-set-url") as HTMLInputElement).value).toBe("http://127.0.0.1:5230");
        expect((document.getElementById("mn-set-username") as HTMLInputElement).value).toBe("owner");
        expect((document.getElementById("mn-set-username") as HTMLInputElement).disabled).toBe(true);
        expect((document.getElementById("mn-set-pat") as HTMLInputElement).value).toBe("");
        expect((document.getElementById("mn-set-pat") as HTMLInputElement).placeholder).toBe("•••••••• saved");
        expect((document.getElementById("mn-set-datadir") as HTMLInputElement).value).toContain("memos-data");
        expect((document.getElementById("mn-set-binary") as HTMLInputElement).value).toContain("memos.exe");
        expect((document.getElementById("mn-set-backupdir") as HTMLInputElement).value).toBe("");
        expect((document.getElementById("mn-set-retention") as HTMLInputElement).value).toBe("14");
        expect((document.getElementById("mn-set-interval") as HTMLInputElement).value).toBe("360");
        expect((document.getElementById("mn-set-collapse") as HTMLInputElement).value).toBe("120");
        expect(screen.getByText("≈ every 6 h")).toBeTruthy();
    });

    it("unlocks username and adapts token UI when no token is saved", async () => {
        await renderPanel({ settings: { patConfigured: false } });
        const user = document.getElementById("mn-set-username") as HTMLInputElement;
        expect(user.disabled).toBe(false);
        const pat = document.getElementById("mn-set-pat") as HTMLInputElement;
        expect(pat.placeholder).toBe("memos_pat_…");
        expect(screen.queryByRole("checkbox", { name: /Clear saved access token/ })).toBeNull();
        expect(screen.getByText("Owner account created in Memos on first run.")).toBeTruthy();
        expect(screen.getByText("No token saved yet — one is created automatically on first run.")).toBeTruthy();
    });

    it("shows last backup details when status reports a configured backup", async () => {
        const core = makeFakeCore({ settings: { backupDir: "C:\\Backups" } });
        const status: CoreStatus = {
            ok: true,
            app: "MemosNotes",
            coreVersion: "1.0.0",
            time: "2026-12-24T12:00:00.000Z",
            memos: { configured: true, reachable: true, managed: true, running: true, version: "26.11.3", versionOk: true, needsSetup: false },
            backup: {
                configured: true,
                dir: "C:\\Backups",
                snapshots: 4,
                retention: 14,
                intervalMinutes: 360,
                lastRunAt: "2026-12-24T11:00:00.000Z",
                lastOk: false,
                lastError: "disk full",
            },
            notes: { total: 0, pending: 0, error: 0 },
        };
        render(
            <SettingsPanel
                client={core.client}
                settings={core.settings}
                status={status}
                onSaved={vi.fn()}
                onClose={vi.fn()}
                onBackupDone={vi.fn()}
            />,
        );
        const hint = screen.getByText(/Last backup: .*4 snapshot\(s\) kept up to 14 · last error: disk full/);
        expect(hint).toBeTruthy();
    });
});

describe("SettingsPanel validation", () => {
    it("rejects non-numeric retention, interval and collapse together without calling the core", async () => {
        const { core, onSaved, onClose } = await renderPanel();
        set("mn-set-retention", "");
        set("mn-set-interval", "1.5");
        set("mn-set-collapse", "-30");
        await submit();
        const alert = screen.getByRole("alert");
        expect(alert.textContent).toContain("Retention must be a whole number of snapshots (1-100)");
        expect(alert.textContent).toContain("Backup interval must be a whole number of minutes (5-10080)");
        expect(alert.textContent).toContain("Auto-collapse delay must be a whole number of seconds (15-3600)");
        expect(core.callsOf("saveSettings")).toEqual([]);
        expect(onSaved).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
    });

    it("accepts whitespace-padded numbers and rejects non-digits", async () => {
        const { core } = await renderPanel();
        set("mn-set-retention", " 30 ");
        await submit();
        expect(core.savedPatches[0]).toEqual({ retention: 30 });

        cleanup();
        const second = await renderPanel();
        set("mn-set-interval", "abc");
        await submit();
        expect(screen.getByRole("alert").textContent).toContain("Backup interval must be a whole number of minutes (5-10080)");
        expect(second.core.savedPatches).toEqual([]);
    });

    it("surfaces core-side range validation errors", async () => {
        const { core, onSaved } = await renderPanel();
        set("mn-set-retention", "999");
        await submit();
        expect(screen.getByRole("alert").textContent).toContain("retention must be between 1 and 100");
        expect(onSaved).not.toHaveBeenCalled();
        expect(core.savedPatches[0]).toEqual({ retention: 999 });
    });
});

describe("SettingsPanel saving", () => {
    it("closes without a core call when nothing changed", async () => {
        const { core, onClose, onSaved } = await renderPanel();
        await submit();
        expect(core.callsOf("saveSettings")).toEqual([]);
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(onSaved).not.toHaveBeenCalled();
    });

    it("sends only changed fields, trimmed", async () => {
        const { core, onSaved } = await renderPanel();
        set("mn-set-url", "  http://127.0.0.1:5999  ");
        set("mn-set-pat", "  memos_pat_new_token  ");
        set("mn-set-backupdir", "  C:\\Backups  ");
        set("mn-set-retention", "21");
        await submit();
        expect(core.savedPatches).toEqual([{
            memosUrl: "http://127.0.0.1:5999",
            pat: "memos_pat_new_token",
            backupDir: "C:\\Backups",
            retention: 21,
        }]);
        expect(onSaved).toHaveBeenCalledTimes(1);
        expect(onSaved.mock.calls[0][0].backupDir).toBe("C:\\Backups");
        expect(onSaved.mock.calls[0][0].patConfigured).toBe(true);
        // typed PAT is cleared from the field after a successful save
        expect((document.getElementById("mn-set-pat") as HTMLInputElement).value).toBe("");
    });

    it("sends username only when no token is configured", async () => {
        const { core } = await renderPanel({ settings: { patConfigured: false } });
        set("mn-set-username", "  alice ");
        await submit();
        expect(core.savedPatches[0]).toEqual({ username: "alice" });

        cleanup();
        const locked = await renderPanel();
        await submit();
        expect(locked.core.savedPatches).toEqual([]);
    });

    it("clear-token checkbox disables the token input and sends an empty pat", async () => {
        const { core, onSaved } = await renderPanel();
        const pat = document.getElementById("mn-set-pat") as HTMLInputElement;
        fireEvent.change(pat, { target: { value: "memos_pat_typed" } });
        expect(pat.value).toBe("memos_pat_typed");
        const clear = screen.getByRole("checkbox", { name: /Clear saved access token/ });
        fireEvent.click(clear);
        expect(pat.disabled).toBe(true);
        expect(pat.value).toBe("");
        await submit();
        expect(core.savedPatches[0]).toEqual({ pat: "" });
        expect(onSaved.mock.calls[0][0].patConfigured).toBe(false);
    });

    it("toggles manage checkbox and numeric fields", async () => {
        const { core } = await renderPanel();
        fireEvent.click(screen.getByRole("checkbox", { name: /Start and manage a local Memos process automatically/ }));
        set("mn-set-interval", "90");
        set("mn-set-collapse", "45");
        await submit();
        expect(core.savedPatches[0]).toEqual({ memosManage: false, backupIntervalMinutes: 90, collapseAfterSeconds: 45 });
    });

    it("shows save errors from the core and keeps the panel open", async () => {
        const { core, onSaved } = await renderPanel();
        core.saveFailure = { code: "invalid_input", message: "memosUrl must start with http:// or https://" };
        set("mn-set-url", "ftp://nope");
        await submit();
        expect(screen.getByRole("alert").textContent).toContain("memosUrl must start with http:// or https://");
        expect(onSaved).not.toHaveBeenCalled();
        expect((screen.getByRole("button", { name: "Save settings" }) as HTMLButtonElement).disabled).toBe(false);
    });

    it("shows a transport error when the core is offline", async () => {
        const { core } = await renderPanel();
        core.setOnline(false);
        set("mn-set-retention", "20");
        await submit();
        expect(screen.getByRole("alert").textContent).toContain("Memos Notes core is not running");
    });
});

describe("SettingsPanel folder browsing", () => {
    it("fills fields from the picked folder and passes the current value", async () => {
        const pick = vi.fn(async () => "C:\\Picked\\Dir");
        const { core } = await renderPanel({ pickFolder: pick });
        fireEvent.click(screen.getByLabelText("Browse Memos data folder"));
        await act(async () => {});
        expect(pick).toHaveBeenCalledWith("Choose Memos data folder", "C:\\Users\\Test\\AppData\\Roaming\\MemosNotes\\memos-data");
        expect((document.getElementById("mn-set-datadir") as HTMLInputElement).value).toBe("C:\\Picked\\Dir");

        fireEvent.click(screen.getByLabelText("Browse backup folder"));
        await act(async () => {});
        expect(pick).toHaveBeenLastCalledWith("Choose backup folder", undefined);
        expect((document.getElementById("mn-set-backupdir") as HTMLInputElement).value).toBe("C:\\Picked\\Dir");

        fireEvent.click(screen.getByLabelText("Browse Memos program"));
        await act(async () => {});
        expect(pick).toHaveBeenLastCalledWith("Choose memos.exe", "C:\\Users\\Test\\AppData\\Roaming\\MemosNotes\\memos\\memos.exe");
        expect((document.getElementById("mn-set-binary") as HTMLInputElement).value).toBe("C:\\Picked\\Dir");

        await submit();
        expect(core.savedPatches[0]).toEqual({
            memosDataDir: "C:\\Picked\\Dir",
            memosBinary: "C:\\Picked\\Dir",
            backupDir: "C:\\Picked\\Dir",
        });
    });

    it("keeps the field unchanged when the dialog is cancelled", async () => {
        const { core } = await renderPanel({ pickFolder: vi.fn(async () => null) });
        fireEvent.click(screen.getByLabelText("Browse backup folder"));
        await act(async () => {});
        expect((document.getElementById("mn-set-backupdir") as HTMLInputElement).value).toBe("");
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("ignores the unsupported picker silently but reports picker failures", async () => {
        const { core } = await renderPanel();
        fireEvent.click(screen.getByLabelText("Browse backup folder"));
        await act(async () => {});
        expect(screen.queryByRole("alert")).toBeNull();

        cleanup();
        const failing = await renderPanel({ pickFolder: vi.fn(async () => { throw new Error("dialog exploded"); }) });
        fireEvent.click(screen.getByLabelText("Browse backup folder"));
        await act(async () => {});
        expect(screen.getByRole("alert").textContent).toContain("dialog exploded");
        expect((document.getElementById("mn-set-backupdir") as HTMLInputElement).value).toBe("");
        void core;
        void failing;
    });
});

describe("SettingsPanel backup and logs", () => {
    it("disables Back up now until a backup folder is set", async () => {
        const { core } = await renderPanel();
        const btn = screen.getByRole("button", { name: "Back up now" }) as HTMLButtonElement;
        expect(btn.disabled).toBe(true);
        set("mn-set-backupdir", "C:\\Backups");
        // button still tied to saved settings until saved
        expect(btn.disabled).toBe(true);
        await submit();
        expect(core.savedPatches[0]).toEqual({ backupDir: "C:\\Backups" });
    });

    it("runs a backup now when configured and reports the snapshot", async () => {
        const { core, onBackupDone } = await renderPanel({ settings: { backupDir: "C:\\Backups" } });
        fireEvent.click(screen.getByRole("button", { name: "Back up now" }));
        await act(async () => {});
        expect(core.backupCount).toBe(1);
        const notice = screen.getByText(/^Backup saved: backup-\d{8}-\d{6}/);
        expect(notice.textContent).toMatch(/\(\d+ memos\)$/);
        expect(onBackupDone).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole("alert")).toBeNull();
    });

    it("shows backup result failures and core errors", async () => {
        const { core } = await renderPanel({ settings: { backupDir: "C:\\Backups" } });
        core.backupResult = "fail";
        fireEvent.click(screen.getByRole("button", { name: "Back up now" }));
        await act(async () => {});
        expect(screen.getByRole("alert").textContent).toContain("Disk is full");

        core.backupResult = "ok";
        core.failNext("backupNow", { code: "invalid_input", message: "backupDir is not writable" });
        fireEvent.click(screen.getByRole("button", { name: "Back up now" }));
        await act(async () => {});
        expect(screen.getByRole("alert").textContent).toContain("backupDir is not writable");
    });

    it("loads recent logs and renders them in a pre", async () => {
        const { core } = await renderPanel({ logs: ["line one", "line two"] });
        fireEvent.click(screen.getByRole("button", { name: /Show recent logs/ }));
        await screen.findByLabelText("Recent core logs");
        expect(screen.getByLabelText("Recent core logs").textContent).toBe("line one\nline two");
        expect(core.callsOf("tailLogs")).toEqual([{ lines: 200 }]);
    });

    it("shows a placeholder for empty logs and errors for failures", async () => {
        await renderPanel({ logs: [] });
        fireEvent.click(screen.getByRole("button", { name: /Show recent logs/ }));
        await screen.findByLabelText("Recent core logs");
        expect(screen.getByLabelText("Recent core logs").textContent).toBe("(no log lines yet)");

        cleanup();
        const { core } = await renderPanel();
        core.failNext("tailLogs", { code: "invalid_input", message: "lines must be a number" });
        fireEvent.click(screen.getByRole("button", { name: /Show recent logs/ }));
        await screen.findByRole("alert");
        expect(screen.getByRole("alert").textContent).toContain("lines must be a number");
        expect(screen.queryByLabelText("Recent core logs")).toBeNull();
    });

    it("Cancel closes the panel", async () => {
        const { onClose, core } = await renderPanel();
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(core.callsOf("saveSettings")).toEqual([]);
    });
});
