import { useState } from "@webpack/common";
import type { FormEvent, ReactNode } from "react";
import type { CoreClient } from "../client";
import { FolderIcon, LogsIcon } from "../icons";
import type { CoreStatus, PublicSettings, SaveSettingsInput } from "../types";
import { humanMinutes } from "../util";

export interface SettingsPanelProps {
    client: CoreClient;
    settings: PublicSettings;
    status?: CoreStatus | null;
    onSaved: (settings: PublicSettings) => void;
    onClose: () => void;
    onBackupDone?: () => void;
}

function Field(props: { label: string; htmlFor: string; hint?: ReactNode; children: ReactNode }) {
    return (
        <div className="mn-field">
            <label className="mn-label" htmlFor={props.htmlFor}>{props.label}</label>
            {props.children}
            {props.hint && <div className="mn-hint">{props.hint}</div>}
        </div>
    );
}

function parseWholeNumber(raw: string): number | null {
    const t = raw.trim();
    if (!/^\d+$/.test(t)) return null;
    const n = Number(t);
    return Number.isSafeInteger(n) ? n : null;
}

export default function SettingsPanel({ client, settings, status, onSaved, onClose, onBackupDone }: SettingsPanelProps) {
    const [memosUrl, setMemosUrl] = useState(settings.memosUrl);
    const [username, setUsername] = useState(settings.username);
    const [memosManage, setMemosManage] = useState(settings.memosManage);
    const [memosDataDir, setMemosDataDir] = useState(settings.memosDataDir);
    const [memosBinary, setMemosBinary] = useState(settings.memosBinary);
    const [pat, setPat] = useState("");
    const [clearPat, setClearPat] = useState(false);
    const [backupDir, setBackupDir] = useState(settings.backupDir);
    const [retention, setRetention] = useState(String(settings.retention));
    const [intervalMinutes, setIntervalMinutes] = useState(String(settings.backupIntervalMinutes));
    const [collapseSeconds, setCollapseSeconds] = useState(String(settings.collapseAfterSeconds));

    const [errors, setErrors] = useState<string[]>([]);
    const [notice, setNotice] = useState("");
    const [saving, setSaving] = useState(false);
    const [backingUp, setBackingUp] = useState(false);
    const [logs, setLogs] = useState<string[] | null>(null);
    const [logsError, setLogsError] = useState("");
    const [logsBusy, setLogsBusy] = useState(false);

    async function handleBrowse(setter: (v: string) => void, title: string, current: string) {
        const res = await client.pickFolder(title, current || undefined);
        if (res.ok && res.value) setter(res.value);
        else if (!res.ok && res.error.code !== "unsupported") setErrors([res.error.message]);
    }

    function buildPatch(): { ok: true; patch: SaveSettingsInput } | { ok: false; errors: string[] } {
        const problems: string[] = [];
        const patch: SaveSettingsInput = {};
        const url = memosUrl.trim();
        if (url !== settings.memosUrl) patch.memosUrl = url;
        if (!settings.patConfigured) {
            const name = username.trim();
            if (name !== settings.username) patch.username = name;
        }
        if (memosManage !== settings.memosManage) patch.memosManage = memosManage;
        const dataDir = memosDataDir.trim();
        if (dataDir !== settings.memosDataDir) patch.memosDataDir = dataDir;
        const binary = memosBinary.trim();
        if (binary !== settings.memosBinary) patch.memosBinary = binary;
        if (clearPat) {
            patch.pat = "";
        } else if (pat.trim()) {
            patch.pat = pat.trim();
        }
        const bdir = backupDir.trim();
        if (bdir !== settings.backupDir) patch.backupDir = bdir;

        const ret = parseWholeNumber(retention);
        if (ret === null) problems.push("Retention must be a whole number of snapshots (1-100)");
        else if (ret !== settings.retention) patch.retention = ret;

        const mins = parseWholeNumber(intervalMinutes);
        if (mins === null) problems.push("Backup interval must be a whole number of minutes (5-10080)");
        else if (mins !== settings.backupIntervalMinutes) patch.backupIntervalMinutes = mins;

        const collapse = parseWholeNumber(collapseSeconds);
        if (collapse === null) problems.push("Auto-collapse delay must be a whole number of seconds (15-3600)");
        else if (collapse !== settings.collapseAfterSeconds) patch.collapseAfterSeconds = collapse;

        if (problems.length > 0) return { ok: false, errors: problems };
        return { ok: true, patch };
    }

    async function handleSubmit(e?: FormEvent) {
        e?.preventDefault();
        setErrors([]);
        setNotice("");
        const built = buildPatch();
        if (!built.ok) {
            setErrors(built.errors);
            return;
        }
        if (Object.keys(built.patch).length === 0) {
            onClose();
            return;
        }
        setSaving(true);
        const res = await client.saveSettings(built.patch);
        setSaving(false);
        if (!res.ok) {
            setErrors([res.error.message]);
            return;
        }
        setPat("");
        setClearPat(false);
        onSaved(res.value.settings);
    }

    async function handleBackupNow() {
        setErrors([]);
        setNotice("");
        setBackingUp(true);
        const res = await client.backupNow();
        setBackingUp(false);
        if (!res.ok) {
            setErrors([res.error.message]);
            return;
        }
        if (!res.value.ok) {
            setErrors([res.value.error || "Backup failed"]);
            return;
        }
        setNotice(`Backup saved: ${res.value.snapshot} (${res.value.memoCount ?? 0} memos)`);
        onBackupDone?.();
    }

    async function handleLoadLogs() {
        setLogsError("");
        setLogsBusy(true);
        const res = await client.tailLogs(200);
        setLogsBusy(false);
        if (!res.ok) {
            setLogsError(res.error.message);
            return;
        }
        setLogs(res.value.lines);
    }

    const backup = status?.backup;

    return (
        <div className="mn-settings" role="region" aria-label="Memos Notes settings">
            <div className="mn-settings-head">
                <div>
                    <div className="mn-settings-title">Settings</div>
                    <div className="mn-settings-sub">
                        Core v{status?.coreVersion ?? "?"}
                        {status?.memos.version ? ` · Memos ${status.memos.version}` : ""}
                        {settings.port ? ` · port ${settings.port}` : ""}
                    </div>
                </div>
            </div>

            <form className="mn-settings-form" onSubmit={handleSubmit} noValidate>
                {errors.length > 0 && (
                    <div className="mn-error-box" role="alert">
                        {errors.map((msg, i) => <div key={i}>{msg}</div>)}
                    </div>
                )}
                {notice && <div className="mn-notice-box" role="status">{notice}</div>}

                <div className="mn-settings-section-title">Memos</div>
                <Field label="Memos URL" htmlFor="mn-set-url" hint="Local address where Memos runs (default http://127.0.0.1:5230).">
                    <input
                        id="mn-set-url"
                        className="mn-input"
                        type="url"
                        value={memosUrl}
                        onChange={e => setMemosUrl(e.target.value)}
                        spellCheck={false}
                    />
                </Field>
                <div className="mn-row-2">
                    <Field label="Username" htmlFor="mn-set-username" hint={settings.patConfigured ? "Username is locked after the account is created." : "Owner account created in Memos on first run."}>
                        <input
                            id="mn-set-username"
                            className="mn-input"
                            type="text"
                            value={username}
                            disabled={settings.patConfigured}
                            onChange={e => setUsername(e.target.value)}
                            spellCheck={false}
                        />
                    </Field>
                    <Field label="Access token" htmlFor="mn-set-pat" hint={settings.patConfigured ? "A token is saved. Leave blank to keep it, or paste a new one." : "No token saved yet — one is created automatically on first run."}>
                        <input
                            id="mn-set-pat"
                            className="mn-input"
                            type="password"
                            value={clearPat ? "" : pat}
                            disabled={clearPat}
                            placeholder={settings.patConfigured ? "•••••••• saved" : "memos_pat_…"}
                            onChange={e => setPat(e.target.value)}
                            autoComplete="off"
                            spellCheck={false}
                        />
                    </Field>
                </div>
                {settings.patConfigured && (
                    <label className="mn-check">
                        <input
                            type="checkbox"
                            checked={clearPat}
                            onChange={e => setClearPat(e.target.checked)}
                        />
                        <span>Clear saved access token (re-runs first-time setup on the next sync if Memos has no users)</span>
                    </label>
                )}
                <label className="mn-check">
                    <input
                        type="checkbox"
                        checked={memosManage}
                        onChange={e => setMemosManage(e.target.checked)}
                    />
                    <span>Start and manage a local Memos process automatically</span>
                </label>
                <Field label="Memos data folder" htmlFor="mn-set-datadir" hint="Where Memos stores its database. Backups snapshot this folder.">
                    <div className="mn-input-row">
                        <input
                            id="mn-set-datadir"
                            className="mn-input"
                            type="text"
                            value={memosDataDir}
                            onChange={e => setMemosDataDir(e.target.value)}
                            spellCheck={false}
                        />
                        <button type="button" className="mn-btn mn-btn-ghost mn-browse" aria-label="Browse Memos data folder" onClick={() => void handleBrowse(setMemosDataDir, "Choose Memos data folder", memosDataDir)}>
                            <FolderIcon size={14} /> Browse
                        </button>
                    </div>
                </Field>
                <Field label="Memos program" htmlFor="mn-set-binary" hint="Path to memos.exe (only used when managed automatically).">
                    <div className="mn-input-row">
                        <input
                            id="mn-set-binary"
                            className="mn-input"
                            type="text"
                            value={memosBinary}
                            onChange={e => setMemosBinary(e.target.value)}
                            spellCheck={false}
                        />
                        <button type="button" className="mn-btn mn-btn-ghost mn-browse" aria-label="Browse Memos program" onClick={() => void handleBrowse(setMemosBinary, "Choose memos.exe", memosBinary)}>
                            <FolderIcon size={14} /> Browse
                        </button>
                    </div>
                </Field>

                <div className="mn-settings-section-title">Backups</div>
                <Field
                    label="Backup folder"
                    htmlFor="mn-set-backupdir"
                    hint={
                        backup?.configured
                            ? `Last backup: ${backup.lastRunAt ? new Date(backup.lastRunAt).toLocaleString() : "never"} · ${backup.snapshots} snapshot(s) kept up to ${settings.retention}${backup.lastOk === false && backup.lastError ? ` · last error: ${backup.lastError}` : ""}`
                            : "Choose a folder to enable automatic backups of your Memos database."
                    }
                >
                    <div className="mn-input-row">
                        <input
                            id="mn-set-backupdir"
                            className="mn-input"
                            type="text"
                            value={backupDir}
                            placeholder="C:\Users\you\MemosNotesBackups"
                            onChange={e => setBackupDir(e.target.value)}
                            spellCheck={false}
                        />
                        <button type="button" className="mn-btn mn-btn-ghost mn-browse" aria-label="Browse backup folder" onClick={() => void handleBrowse(setBackupDir, "Choose backup folder", backupDir)}>
                            <FolderIcon size={14} /> Browse
                        </button>
                    </div>
                </Field>
                <div className="mn-row-3">
                    <Field label="Keep snapshots" htmlFor="mn-set-retention">
                        <input id="mn-set-retention" className="mn-input" inputMode="numeric" value={retention} onChange={e => setRetention(e.target.value)} />
                    </Field>
                    <Field label="Back up every (minutes)" htmlFor="mn-set-interval" hint={humanMinutes(Number(intervalMinutes)) ? `≈ every ${humanMinutes(Number(intervalMinutes))}` : undefined}>
                        <input id="mn-set-interval" className="mn-input" inputMode="numeric" value={intervalMinutes} onChange={e => setIntervalMinutes(e.target.value)} />
                    </Field>
                    <Field label="Auto-collapse notes after (sec)" htmlFor="mn-set-collapse" hint="Long notes fold after this delay.">
                        <input id="mn-set-collapse" className="mn-input" inputMode="numeric" value={collapseSeconds} onChange={e => setCollapseSeconds(e.target.value)} />
                    </Field>
                </div>
                <div className="mn-settings-actions">
                    <button type="button" className="mn-btn mn-btn-ghost" onClick={() => void handleBackupNow()} disabled={backingUp || !settings.backupDir}>
                        {backingUp ? "Backing up…" : "Back up now"}
                    </button>
                    <div className="mn-spacer" />
                    <button type="button" className="mn-btn mn-btn-ghost" onClick={onClose}>
                        Cancel
                    </button>
                    <button type="submit" className="mn-btn mn-btn-primary" disabled={saving}>
                        {saving ? "Saving…" : "Save settings"}
                    </button>
                </div>

                <div className="mn-settings-section-title">Diagnostics</div>
                <div className="mn-settings-actions mn-logs-actions">
                    <button type="button" className="mn-btn mn-btn-ghost" onClick={() => void handleLoadLogs()} disabled={logsBusy}>
                        <LogsIcon size={14} /> {logsBusy ? "Loading…" : "Show recent logs"}
                    </button>
                </div>
                {logsError && <div className="mn-error-box" role="alert">{logsError}</div>}
                {logs && (
                    <pre className="mn-logs" aria-label="Recent core logs">
                        {logs.length === 0 ? "(no log lines yet)" : logs.join("\n")}
                    </pre>
                )}
            </form>
        </div>
    );
}
