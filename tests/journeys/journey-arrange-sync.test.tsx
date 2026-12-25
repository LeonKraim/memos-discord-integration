// @vitest-environment jsdom
/**
 * Journey 2: free positioning (float, collision push, vertical new notes,
 * put back), offline send + retry, and settings/backups through the UI + core.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MemosChatView, { resetViewDraftForTests } from "../../src/userplugins/memosNotes/ui/MemosChatView.tsx";
import { listSnapshots } from "../../src/core/backup.ts";
import { join } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { NotePositions } from "../../src/shared/protocol.ts";
import { makeJourney, seedCoreNotes, type Journey } from "./journey-harness.ts";

const journeys: Journey[] = [];

beforeEach(() => resetViewDraftForTests());

afterEach(async () => {
    cleanup();
    while (journeys.length) await journeys.pop()!.cleanup();
});

function row(container: HTMLElement, id: string): HTMLElement {
    return container.querySelector(`.mn-bubble-row[data-note-id="${id}"]`) as HTMLElement;
}

function rowIds(container: HTMLElement): string[] {
    return [...container.querySelectorAll<HTMLElement>(".mn-bubble-row")].map(r => r.getAttribute("data-note-id")!);
}

function bubble(container: HTMLElement, id: string): HTMLElement {
    return row(container, id).querySelector(".mn-bubble") as HTMLElement;
}

function mockLayout(container: HTMLElement, id: string, box: { left: number; top: number; w: number; h: number }, inner?: { w: number; scrollH: number; clientH: number }) {
    const el = row(container, id);
    Object.defineProperty(el, "offsetLeft", { configurable: true, value: box.left });
    Object.defineProperty(el, "offsetTop", { configurable: true, value: box.top });
    Object.defineProperty(el, "offsetWidth", { configurable: true, value: box.w });
    Object.defineProperty(el, "offsetHeight", { configurable: true, value: box.h });
    if (inner) {
        const innerEl = container.querySelector(".mn-scroll-inner") as HTMLElement;
        Object.defineProperty(innerEl, "clientWidth", { configurable: true, value: inner.w });
        Object.defineProperty(innerEl, "scrollHeight", { configurable: true, value: inner.scrollH });
        const scroller = container.querySelector(".mn-scroll") as HTMLElement;
        Object.defineProperty(scroller, "clientHeight", { configurable: true, value: inner.clientH });
    }
}

async function drag(container: HTMLElement, id: string, from: { x: number; y: number }, by: { x: number; y: number }) {
    fireEvent.pointerDown(bubble(container, id), { clientX: from.x, clientY: from.y, button: 0 });
    fireEvent.pointerMove(window, { clientX: from.x + by.x, clientY: from.y + by.y });
    await act(async () => {
        fireEvent.pointerUp(window);
    });
}

async function corePositions(j: Journey): Promise<NotePositions> {
    return ((await j.app.rpc("getNotePositions", {})) as { positions: NotePositions }).positions;
}

function makeMemosDb(file: string): void {
    mkdirSync(join(file, ".."), { recursive: true });
    const db = new DatabaseSync(file);
    db.exec("CREATE TABLE memo (id TEXT PRIMARY KEY, content TEXT NOT NULL)");
    db.prepare("INSERT INTO memo (id, content) VALUES (?, ?)").run("m1", "hello from memos");
    db.close();
}

describe("journey: floaty rearrangeable notes", () => {
    it("drags a note free, spawns a new note in the lowest free point, and puts notes back", async () => {
        const j = makeJourney();
        journeys.push(j);
        const [a, b, c] = await seedCoreNotes(j, ["first note", "second note", "third note"]);
        const { container } = render(<MemosChatView client={j.client} onClose={vi.fn()} pollMs={25} />);
        await waitFor(() => expect(rowIds(container).sort()).toEqual([a, b, c].sort()), { timeout: 4000 });
        // Wait until the core-synced notes are rendered in the conversation order.
        await waitFor(() => expect(rowsInFlow(container)).toEqual([a, b, c]));

        mockLayout(container, a, { left: 16, top: 20, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });
        mockLayout(container, b, { left: 16, top: 90, w: 300, h: 60 });
        mockLayout(container, c, { left: 16, top: 220, w: 300, h: 60 });
        await drag(container, c, { x: 100, y: 500 }, { x: 320, y: -200 });

        await waitFor(() => expect(row(container, c).getAttribute("data-floating")).toBe("true"), { timeout: 4000 });
        expect(row(container, c).style.left).toBe("336px");
        expect(row(container, c).style.top).toBe("20px");
        expect(row(container, c).closest(".mn-float-notes")).not.toBeNull();
        await waitFor(async () => expect(await corePositions(j)).toEqual({ [c]: { x: 336, y: 20 } }), { timeout: 4000 });

        // With c detached, a new note spawns at the lowest free point below
        // every rendered note (b bottom 150 -> y 160), not under the timeline.
        const input = screen.getByLabelText("New note") as HTMLTextAreaElement;
        fireEvent.change(input, { target: { value: "fourth note #fresh" } });
        fireEvent.keyDown(input, { key: "Enter" });
        await waitFor(() => expect(container.textContent).toContain("fourth note"), { timeout: 4000 });
        const allNotes = ((await j.app.rpc("listNotes", {})) as { notes: Array<{ id: string; content: string }> }).notes;
        const d = allNotes.find(n => n.content === "fourth note #fresh")!.id;
        await waitFor(() => expect(row(container, d)).toBeTruthy(), { timeout: 4000 });
        expect(row(container, d).getAttribute("data-floating")).toBe("true");
        expect(row(container, d).closest(".mn-float-notes")).not.toBeNull();
        expect(row(container, d).closest(".mn-section")).toBeNull();
        expect(row(container, d).style.left).toBe("16px");
        expect(row(container, d).style.top).toBe("160px");
        expect(rowsInFlow(container)).toEqual([a, b]);
        await waitFor(() => {
            const floats = [...container.querySelectorAll(".mn-float-notes .mn-bubble-row")].map(r => r.getAttribute("data-note-id"));
            expect(floats.sort()).toEqual([c, d].sort());
        }, { timeout: 4000 });
        await waitFor(async () => expect(await corePositions(j)).toEqual({
            [c]: { x: 336, y: 20 },
            [d]: { x: 16, y: 160 },
        }), { timeout: 4000 });
        expect(row(container, d).style.left).toBe("16px");
        expect(row(container, d).style.top).toBe("160px");
        await waitFor(() => expect(j.fake.getMemoDirect(d)?.tags).toContain("fresh"), { timeout: 5000 });

        // Put c back into the conversation flow: d stays floating where it spawned.
        fireEvent.click(within(row(container, c)).getByRole("button", { name: "Put back in conversation" }));
        await waitFor(() => expect(row(container, c).getAttribute("data-floating")).toBe("false"), { timeout: 4000 });
        await waitFor(async () => expect(await corePositions(j)).toEqual({ [d]: { x: 16, y: 160 } }), { timeout: 4000 });
        expect(rowsInFlow(container)).toEqual([a, b, c]);
        expect([...container.querySelectorAll(".mn-float-notes .mn-bubble-row")].map(r => r.getAttribute("data-note-id"))).toEqual([d]);
        expect(row(container, d).style.top).toBe("160px");

        // Put d back too: the timeline is whole again and no positions remain.
        fireEvent.click(within(row(container, d)).getByRole("button", { name: "Put back in conversation" }));
        await waitFor(() => expect(row(container, d).getAttribute("data-floating")).toBe("false"), { timeout: 4000 });
        await waitFor(async () => expect(await corePositions(j)).toEqual({}), { timeout: 4000 });
        expect(rowsInFlow(container)).toEqual([a, b, c, d]);
        expect(container.querySelector(".mn-float-notes")).toBeNull();
        expect(j.fake.getMemoDirect(d)?.content).toBe("fourth note #fresh");
    });

    it("pushes another floating note away instead of overlapping", async () => {
        const j = makeJourney();
        journeys.push(j);
        const [a, b] = await seedCoreNotes(j, ["alpha", "beta"]);
        // Persist a floating position for b before opening the view.
        await j.app.rpc("saveNotePositions", { positions: { [b]: { x: 200, y: 100 } } });
        const { container } = render(<MemosChatView client={j.client} onClose={vi.fn()} pollMs={25} />);
        await waitFor(() => expect(row(container, b).getAttribute("data-floating")).toBe("true"), { timeout: 4000 });

        mockLayout(container, a, { left: 16, top: 20, w: 300, h: 60 }, { w: 800, scrollH: 900, clientH: 600 });
        mockLayout(container, b, { left: 0, top: 0, w: 300, h: 60 });
        await drag(container, a, { x: 100, y: 100 }, { x: 184, y: 80 });

        await waitFor(async () => {
            return expect(await corePositions(j)).toEqual({
                [a]: { x: 200, y: 100 },
                [b]: { x: 200, y: 180 },
            });
        }, { timeout: 4000 });
        expect(row(container, b).style.top).toBe("180px");
        expect(row(container, a).style.left).toBe("200px");
    });
});

function rowsInFlow(container: HTMLElement): string[] {
    return [...container.querySelectorAll<HTMLElement>(".mn-section .mn-bubble-row")].map(r => r.getAttribute("data-note-id")!);
}

describe("journey: offline send and retry", () => {
    it("keeps a note saved locally while Memos is down and syncs it on Retry", async () => {
        const j = makeJourney();
        journeys.push(j);
        const { container } = render(<MemosChatView client={j.client} onClose={vi.fn()} pollMs={25} />);
        const input = (await screen.findByLabelText("New note")) as HTMLTextAreaElement;
        await screen.findByText("No notes yet");

        j.fake.setOffline(true);
        fireEvent.change(input, { target: { value: "written while memos is down #offline" } });
        fireEvent.keyDown(input, { key: "Enter" });
        await waitFor(() => expect(rows(container).length).toBe(1), { timeout: 4000 });
        const noteId = rows(container)[0].getAttribute("data-note-id")!;

        // Stored locally, flagged unsaved with a Retry button.
        await waitFor(() => expect(row(container, noteId).querySelector(".mn-sync-error")).toBeTruthy(), { timeout: 5000 });
        expect(row(container, noteId).textContent).toContain("written while memos is down");
        expect(row(container, noteId).textContent).toMatch(/Not saved/);
        expect(j.fake.getMemoDirect(noteId)).toBeUndefined();
        // Still there after a UI refresh while offline.
        await new Promise(r => setTimeout(r, 120));
        expect(rows(container).map(r => r.getAttribute("data-note-id"))).toEqual([noteId]);

        j.fake.setOffline(false);
        fireEvent.click(within(row(container, noteId)).getByRole("button", { name: /Retry/i }));
        await waitFor(() => expect(row(container, noteId).getAttribute("data-sync")).toBe("synced"), { timeout: 5000 });
        expect(row(container, noteId).querySelector(".mn-sync-error")).toBeNull();
        await waitFor(() => expect(j.fake.getMemoDirect(noteId)?.content).toBe("written while memos is down #offline"), { timeout: 5000 });
        expect(j.fake.getMemoDirect(noteId)?.tags).toContain("offline");
        const listed = ((await j.app.rpc("listNotes", {})) as { notes: Array<{ id: string }> }).notes;
        expect(listed.map(n => n.id)).toEqual([noteId]);
    });
});

function rows(container: HTMLElement): HTMLElement[] {
    return [...container.querySelectorAll<HTMLElement>(".mn-bubble-row")];
}

describe("journey: settings, folder picker, backup and logs", () => {
    it("picks a backup folder, saves settings, runs backups, and shows logs", async () => {
        let backupDirToPick = "";
        const pickFolder = vi.fn(async () => backupDirToPick);
        const j = makeJourney({ pickFolder });
        journeys.push(j);
        const backupDir = join(j.home, "chosen-backups");
        makeMemosDb(join(j.app.config.memosDataDir, "memos_prod.db"));
        backupDirToPick = backupDir;

        const { container } = render(<MemosChatView client={j.client} onClose={vi.fn()} pollMs={25} />);
        await screen.findByLabelText("New note");
        await waitFor(() => expect(screen.getByTestId("mn-subtitle").textContent ?? "").toMatch(/Synced|Memos/), { timeout: 4000 });

        fireEvent.click(screen.getByLabelText("Edit Memos Notes"));
        const settings = await screen.findByRole("region", { name: "Memos Notes settings" });

        fireEvent.click(within(settings).getByLabelText("Browse backup folder"));
        await waitFor(() => expect((within(settings).getByLabelText("Backup folder") as HTMLInputElement).value).toBe(backupDir));
        expect(pickFolder).toHaveBeenCalledTimes(1);

        const retention = within(settings).getByLabelText("Keep snapshots") as HTMLInputElement;
        const interval = within(settings).getByLabelText("Back up every (minutes)") as HTMLInputElement;
        const collapse = within(settings).getByLabelText("Auto-collapse notes after (sec)") as HTMLInputElement;
        fireEvent.change(retention, { target: { value: "3" } });
        fireEvent.change(interval, { target: { value: "120" } });
        fireEvent.change(collapse, { target: { value: "90" } });
        fireEvent.click(within(settings).getByRole("button", { name: "Save settings" }));

        await waitFor(() => expect(screen.queryByRole("region", { name: "Memos Notes settings" })).toBeNull(), { timeout: 4000 });
        await waitFor(() => expect(j.app.config.backupDir).toBe(backupDir));
        expect(j.app.config.retention).toBe(3);
        expect(j.app.config.backupIntervalMinutes).toBe(120);
        expect(j.app.config.collapseAfterSeconds).toBe(90);
        const disk = JSON.parse(readFileSync(join(j.home, "config.json"), "utf-8")) as Record<string, unknown>;
        expect(disk.backupDir).toBe(backupDir);
        expect(disk.retention).toBe(3);
        await screen.findByText("Settings saved");

        // Saving a new backup folder kicks an initial backup.
        await waitFor(() => expect(listSnapshots(backupDir).length).toBeGreaterThanOrEqual(1), { timeout: 8000 });

        // Reopen settings and run a manual backup.
        fireEvent.click(screen.getByLabelText("Edit Memos Notes"));
        const settings2 = await screen.findByRole("region", { name: "Memos Notes settings" });
        const before = listSnapshots(backupDir).length;
        fireEvent.click(within(settings2).getByRole("button", { name: "Back up now" }));
        await screen.findByText(/Backup saved: backup-/, undefined, { timeout: 8000 });
        await waitFor(() => expect(listSnapshots(backupDir).length).toBeGreaterThan(before), { timeout: 4000 });
        for (const snap of listSnapshots(backupDir)) {
            const manifest = JSON.parse(readFileSync(join(snap.dir, "manifest.json"), "utf-8")) as { db: { memoCount: number } };
            expect(manifest.db.memoCount).toBe(1);
        }

        // Diagnostics logs load inside the panel, then Cancel closes it.
        fireEvent.click(within(settings2).getByRole("button", { name: /Show recent logs/ }));
        const pre = (await within(settings2).findByLabelText("Recent core logs")) as HTMLElement;
        expect(pre.textContent).toBeTruthy();
        expect(pre.textContent).not.toContain("memos_pat_journey");
        fireEvent.click(within(settings2).getByRole("button", { name: "Cancel" }));
        await waitFor(() => expect(screen.queryByRole("region", { name: "Memos Notes settings" })).toBeNull());
    });
});
