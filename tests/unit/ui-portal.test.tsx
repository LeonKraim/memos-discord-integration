// @vitest-environment jsdom
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetStoreStubsForTests, setLastMessageForTests, setReadStateLastMessageForTests } from "@webpack/common";
import { resetNotesActivityForTests, snowflakeToMs, syncNotesActivity } from "../../src/userplugins/memosNotes/dmOrder.ts";
import {
    closeNotes,
    getDmEntryForTests,
    hideNotes,
    installDmListEntry,
    isNotesMounted,
    isNotesOpen,
    resetClientForTests,
    showNotes,
    uninstallDmListEntry,
} from "../../src/userplugins/memosNotes/portal.tsx";

function buildNav() {
    document.body.innerHTML = `
        <div class="sidebar_a">
            <nav class="privateChannels_b">
                <ul>
                    <div aria-hidden="true" style="height: 8px"></div>
                    <div class="friendsButtonContainer_c"><li class="channel_d"><a data-list-item-id="private-channels-uid_0___friends">Friends</a></li></div>
                    <div class="sectionDivider_e"></div>
                    <h2 class="privateChannelsHeaderContainer_f"><span>Direct Messages</span></h2>
                    <li class="channel_d dm_d" data-list-item-id="private-channels-uid_0___dm1"><a href="/channels/@me/dm1">First DM</a></li>
                    <li class="channel_d dm_d" data-list-item-id="private-channels-uid_0___dm2"><a href="/channels/@me/dm2">Second DM</a></li>
                </ul>
            </nav>
        </div>`;
    return document.querySelector("nav ul")!;
}

beforeEach(() => {
    uninstallDmListEntry();
    resetNotesActivityForTests();
    resetStoreStubsForTests();
    document.body.innerHTML = "";
});

afterEach(() => {
    closeNotes();
    uninstallDmListEntry();
    resetNotesActivityForTests();
    resetStoreStubsForTests();
    resetClientForTests();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
});

describe("DM list entry placement", () => {
    it("sits under the Direct Messages heading, ahead of the first real DM", () => {
        const ul = buildNav();
        installDmListEntry();
        const entry = getDmEntryForTests()!;
        expect(entry).toBeTruthy();
        const slot = ul.querySelector("[data-mn-dm-slot]")!;
        const heading = [...ul.children].find(el => el.tagName === "H2")!;
        const firstDm = ul.querySelector('li[data-list-item-id$="___dm1"]')!;
        expect(slot.parentElement).toBe(ul);
        expect(heading.nextSibling).toBe(slot);
        expect(slot.nextElementSibling).toBe(firstDm);
        expect(entry.closest("li")).toBe(slot);
        expect(entry.getAttribute("href")).toBe("/channels/@me/memos-notes");
        expect(entry.getAttribute("data-list-item-id")).toBe("private-channels-uid_0___memos-notes");
        expect(entry.textContent).toBe("Memos Notes");
        // It is not placed up with the Friends button / other top-level controls.
        const friends = ul.querySelector(".friendsButtonContainer_c")!;
        expect(slot.previousElementSibling).not.toBe(friends);
        expect(ul.children[1]).toBe(friends);
    });

    it("moves itself back under the heading if Discord re-renders the list", async () => {
        const ul = buildNav();
        installDmListEntry();
        const slot = ul.querySelector("[data-mn-dm-slot]")!;
        // Simulate Discord re-rendering the heading + rows without our node, then
        // our node being reinserted at the top by a stale reconcile.
        ul.insertBefore(slot, ul.children[1]);
        await new Promise(r => setTimeout(r, 0));
        await new Promise(r => setTimeout(r, 0));
        const heading = [...ul.children].find(el => el.tagName === "H2")!;
        expect(heading.nextSibling).toBe(slot);
    });

    it("recreates the row if Discord removes it entirely", async () => {
        const ul = buildNav();
        installDmListEntry();
        const first = getDmEntryForTests()!;
        ul.querySelector("[data-mn-dm-slot]")!.remove();
        await new Promise(r => setTimeout(r, 0));
        await new Promise(r => setTimeout(r, 0));
        const entry = getDmEntryForTests()!;
        expect(entry).toBeTruthy();
        const heading = [...ul.children].find(el => el.tagName === "H2")!;
        expect(heading.nextSibling).toBe(entry.closest("li"));
        expect(entry).toBe(first);
    });

    it("cleans up its row on uninstall", () => {
        const ul = buildNav();
        installDmListEntry();
        expect(ul.querySelector(".mn-dm-entry")).toBeTruthy();
        uninstallDmListEntry();
        expect(ul.querySelector(".mn-dm-entry")).toBeNull();
        expect(ul.querySelector("[data-mn-dm-slot]")).toBeNull();
        expect(getDmEntryForTests()).toBeNull();
        expect(ul.querySelectorAll('li[class*="dm_"]').length).toBe(2);
    });

    it("does nothing when no DM list is mounted yet", () => {
        document.body.innerHTML = "";
        installDmListEntry();
        expect(getDmEntryForTests()).toBeNull();
    });
});

/** Mirrors the real Discord DOM captured live: DM rows are <li><div.interactive><a.link><div.layout>… */
function buildNativeNav() {
    document.body.innerHTML = `
        <div class="sidebar_a">
            <nav class="privateChannels_b">
                <ul>
                    <div aria-hidden="true" style="height: 8px"></div>
                    <div class="friendsButtonContainer_c"><li class="channel_d"><a data-list-item-id="private-channels-uid_0___friends">Friends</a></li></div>
                    <h2 class="privateChannelsHeaderContainer_f"><span>Direct Messages</span></h2>
                    <li class="channel_zln_tS container_NKPmfZ" role="listitem">
                        <div class="interactive_nl_k3a interactive_zln_tS linkButton_zln_tS">
                            <a class="link_zln_tS" data-list-item-id="private-channels-uid_12___shop" tabindex="-1" href="/shop">
                                <div class="layout_TBNqol avatarWithText_zln_tS">
                                    <div class="avatar_TBNqol"><svg width="20" height="20"></svg></div>
                                    <div class="content_TBNqol"><div class="nameAndDecorators_TBNqol"><div class="name_TBNqol body-md/medium_RAOoio">Shop</div></div></div>
                                </div>
                            </a>
                        </div>
                    </li>
                    <li class="channel_zln_tS dm_zln_tS container_NKPmfZ" role="listitem" aria-setsize="55" aria-posinset="1">
                        <div class="interactive_nl_k3a interactive_zln_tS interactiveSelected_zln_tS selected_nl_k3a">
                            <a class="link_zln_tS channelNameFade_zln_tS" aria-label="Datix_lol, BlueEntei (group message), 3 Members" data-list-item-id="private-channels-uid_12___1583304797228896326" tabindex="-1" href="/channels/@me/1583304797228896326">
                                <div class="layout_TBNqol">
                                    <div class="avatar_TBNqol"><div aria-hidden="true" class="container_pfDcF-" style="width: 32px; height: 32px;"><svg width="32" height="32" class="svg_SZ8p4i"></svg></div></div>
                                    <div class="content_TBNqol">
                                        <div class="nameAndDecorators_TBNqol">
                                            <div class="name_TBNqol body-md/medium_RAOoio"><div class="overflowTooltip_zln_tS overflow__WDjet">Datix_lol, BlueEntei </div><span style="display: none;"></span></div>
                                        </div>
                                        <div class="subText_TBNqol"><div class="body-xs/medium_RAOoio subtext_zln_tS" data-text-variant="body-xs/medium">3 Members</div></div>
                                    </div>
                                </div>
                            </a>
                            <div class="iconsContainer_zln_tS"><div class="closeButton_zln_tS" aria-label="Leave Group" role="button" tabindex="0"></div></div>
                        </div>
                    </li>
                </ul>
            </nav>
        </div>`;
    return document.querySelector("nav ul")!;
}

describe("Native cloned DM row", () => {
    it("clones Discord's own DM row and adapts it into the Memos Notes channel", () => {
        const ul = buildNativeNav();
        installDmListEntry();
        const entry = getDmEntryForTests()!;
        const slot = entry.closest("li")!;
        expect(slot.classList.contains("mn-dm-native")).toBe(true);
        expect(slot.classList.contains("mn-dm-li")).toBe(true);
        expect(entry.classList.contains("mn-dm-entry")).toBe(true);
        expect(entry.classList.contains("mn-dm-entry-native")).toBe(true);
        expect(entry.getAttribute("href")).toBe("/channels/@me/memos-notes");
        expect(entry.getAttribute("aria-label")).toBe("Memos Notes");
        expect(entry.getAttribute("data-list-item-id")).toBe("private-channels-uid_0___memos-notes");
        expect(entry.hasAttribute("id")).toBe(false);
        expect(slot.hasAttribute("aria-setsize")).toBe(false);
        expect(slot.hasAttribute("aria-posinset")).toBe(false);
        expect(entry.getAttribute("tabindex")).toBe("0");
        expect(entry.textContent).toBe("Memos Notes");
        expect(entry.querySelector('.overflowTooltip_zln_tS')!.textContent).toBe("Memos Notes");
        expect(slot.querySelector('[class*="subText_"]')).toBeNull();
        expect(slot.querySelector('[class*="iconsContainer"]')).toBeNull();
        expect(slot.querySelector('[class*="closeButton"]')).toBeNull();
        expect(entry.querySelector(".mn-dm-avatar")).toBeTruthy();
        expect(entry.querySelector(".mn-dm-avatar svg")).toBeTruthy();
        // The cloned row starts unselected; the real selected DM stays untouched.
        expect(slot.querySelector('[class*="interactiveSelected"], [class*="selected_"]')).toBeNull();
        const selectedDm = ul.querySelector('li[class*="dm_"]:not([data-mn-dm-slot])')!;
        expect(selectedDm.querySelector('[class*="interactiveSelected"]')).toBeTruthy();
        // Placed directly under the Direct Messages heading, ahead of Shop/first DM.
        const heading = [...ul.children].find(el => el.tagName === "H2")!;
        expect(heading.nextSibling).toBe(slot);
        expect(slot.nextElementSibling!.textContent).toContain("Shop");
        // Every element keeps Discord's own class tokens for styling.
        expect(entry.querySelector('[class*="layout_"]')).toBeTruthy();
        expect(entry.querySelector('[class*="avatar_"]')).toBeTruthy();
    });

    it("restores the real DM selection after notes close", () => {
        const ul = buildNativeNav();
        vi.stubGlobal("VencordNative", {
            pluginHelpers: {
                MemosNotes: {
                    rpc: vi.fn(async () => ({ ok: false, error: { code: "core_offline", message: "Core offline" } })),
                    pickFolder: vi.fn(async () => null),
                },
            },
        });
        installDmListEntry();
        const entry = getDmEntryForTests()!;
        const slot = entry.closest("li")!;
        const wrap = entry.closest("div")!;
        const realWrap = ul.querySelector('li[class*="dm_"]:not([data-mn-dm-slot]) > div')!;

        act(() => { entry.click(); });
        expect(isNotesOpen()).toBe(true);
        expect(entry.classList.contains("mn-dm-entry-selected")).toBe(true);
        expect(entry.getAttribute("aria-current")).toBe("page");
        // Native selected classes learned from the real DM row are applied to ours.
        expect(wrap.className).toContain("interactiveSelected_zln_tS");
        expect(wrap.className).toContain("selected_nl_k3a");
        expect(realWrap.className).not.toContain("interactiveSelected_zln_tS");
        expect(realWrap.className).not.toContain("selected_nl_k3a");

        act(() => { entry.click(); });
        expect(isNotesOpen()).toBe(false);
        expect(entry.classList.contains("mn-dm-entry-selected")).toBe(false);
        expect(entry.hasAttribute("aria-current")).toBe(false);
        expect(wrap.className).not.toContain("interactiveSelected_zln_tS");
        expect(wrap.className).not.toContain("selected_nl_k3a");
        expect(wrap.className).toContain("interactive_zln_tS");
        expect(realWrap.className).toContain("interactiveSelected_zln_tS");
        expect(realWrap.className).toContain("selected_nl_k3a");
        expect(slot.isConnected).toBe(true);
    });

    it("upgrades the fallback row to the native clone once Discord renders real rows", async () => {
        const ul = buildNav();
        installDmListEntry();
        const fallbackEntry = getDmEntryForTests()!;
        const fallbackSlot = fallbackEntry.closest("li")!;
        expect(fallbackSlot.classList.contains("mn-dm-native")).toBe(false);

        // Discord finishes rendering its real DM rows (with native markup).
        const nativeLi = document.createElement("li");
        nativeLi.className = "channel_zln_tS dm_zln_tS container_NKPmfZ";
        nativeLi.innerHTML =
            `<div class="interactive_nl_k3a interactive_zln_tS">` +
            `<a class="link_zln_tS" href="/channels/@me/42"><div class="layout_TBNqol">` +
            `<div class="avatar_TBNqol"><div class="container_pfDcF-"></div></div>` +
            `<div class="content_TBNqol"><div class="nameAndDecorators_TBNqol"><div class="name_TBNqol"><div class="overflowTooltip_zln_tS overflow__WDjet">Real DM</div></div></div>` +
            `<div class="subText_TBNqol"><div class="subtext_zln_tS">Online</div></div></div>` +
            `</div></a><div class="iconsContainer_zln_tS"></div></div>`;
        ul.appendChild(nativeLi);
        await new Promise(r => setTimeout(r, 0));
        await new Promise(r => setTimeout(r, 0));

        const upgraded = getDmEntryForTests()!;
        expect(upgraded).not.toBe(fallbackEntry);
        expect(upgraded.closest("li")!.classList.contains("mn-dm-native")).toBe(true);
        expect(upgraded.textContent).toBe("Memos Notes");
        expect(fallbackSlot.isConnected).toBe(false);
        const heading = [...ul.children].find(el => el.tagName === "H2")!;
        expect(heading.nextSibling).toBe(upgraded.closest("li"));
        // Original fixture rows are untouched.
        expect(ul.querySelectorAll('li[class*="dm_"]:not([data-mn-dm-slot])').length).toBe(3);
        uninstallDmListEntry();
        expect(ul.querySelector("[data-mn-dm-slot]")).toBeNull();
        expect(ul.querySelectorAll('li[class*="dm_"]:not([data-mn-dm-slot])').length).toBe(3);
    });

    it("falls back to the simple row when a native template cannot be adapted", () => {
        document.body.innerHTML = `
            <nav class="privateChannels_b"><ul>
                <h2><span>Direct Messages</span></h2>
                <li class="channel_d dm_d"><a href="/channels/@me/x"><div class="layout_bad"><div class="avatar_bad"></div></div></a></li>
            </ul></nav>`;
        installDmListEntry();
        const entry = getDmEntryForTests()!;
        expect(entry.classList.contains("mn-dm-entry-native")).toBe(false);
        expect(entry.textContent).toBe("Memos Notes");
        expect(entry.closest("li")!.classList.contains("mn-dm-native")).toBe(false);
    });
});

describe("DM list recency ordering (goes under more recent conversations)", () => {
    const T0 = 1_700_000_000_000;
    /** Discord snowflake with the given creation time in ms. */
    function sf(ms: number, seq = 0): string {
        return ((BigInt(ms - 1420070400000) << 22n) + BigInt(seq)).toString();
    }
    function buildDmNav(rows: Array<{ id: string; name: string }>) {
        document.body.innerHTML = `
            <div class="sidebar_a"><nav class="privateChannels_b"><ul>
                <div aria-hidden="true" style="height: 8px"></div>
                <h2 class="privateChannelsHeaderContainer_f"><span>Direct Messages</span></h2>
                ${rows.map(r => `
                <li class="channel_zln_tS dm_zln_tS container_NKPmfZ" role="listitem">
                    <div class="interactive_nl_k3a interactive_zln_tS">
                        <a class="link_zln_tS" href="/channels/@me/${r.id}" data-list-item-id="private-channels-uid_12___${r.id}">
                            <div class="layout_TBNqol"><div class="avatar_TBNqol"><svg></svg></div>
                                <div class="content_TBNqol"><div class="nameAndDecorators_TBNqol"><div class="name_TBNqol">
                                    <div class="overflowTooltip_zln_tS">${r.name}</div>
                                </div></div></div>
                            </div>
                        </a>
                    </div>
                </li>`).join("")}
            </ul></nav></div>`;
        return document.querySelector("nav ul") as HTMLElement;
    }
    function dmOrder(ul: HTMLElement): string[] {
        return [...ul.children]
            .filter((el): el is HTMLLIElement => el.tagName === "LI")
            .map(el => (el.hasAttribute("data-mn-dm-slot") ? "Memos Notes" : (el.textContent ?? "").trim()));
    }

    it("sits at the top when the latest note is newer than every conversation", () => {
        const ul = buildDmNav([{ id: "1001", name: "Older DM" }, { id: "1002", name: "Even Older" }]);
        setLastMessageForTests("1001", sf(T0 + 1000));
        setLastMessageForTests("1002", sf(T0 + 500));
        syncNotesActivity([{ createdAt: new Date(T0 + 5000).toISOString() }]);
        installDmListEntry();
        const heading = [...ul.children].find(el => el.tagName === "H2")!;
        const slot = ul.querySelector("[data-mn-dm-slot]")!;
        expect(heading.nextElementSibling).toBe(slot);
        expect(dmOrder(ul)).toEqual(["Memos Notes", "Older DM", "Even Older"]);
    });

    it("sinks below conversations with newer messages and stays above older ones", () => {
        const ul = buildDmNav([
            { id: "1001", name: "Newest DM" },
            { id: "1002", name: "Middle DM" },
            { id: "1003", name: "Oldest DM" },
        ]);
        setLastMessageForTests("1001", sf(T0 + 4000));
        setLastMessageForTests("1002", sf(T0 + 3000));
        setLastMessageForTests("1003", sf(T0 + 1000));
        syncNotesActivity([{ createdAt: new Date(T0 + 2000).toISOString() }]);
        installDmListEntry();
        expect(dmOrder(ul)).toEqual(["Newest DM", "Middle DM", "Memos Notes", "Oldest DM"]);
    });

    it("goes to the bottom when every conversation is more recent than the latest note", () => {
        const ul = buildDmNav([{ id: "1001", name: "DM A" }, { id: "1002", name: "DM B" }]);
        setLastMessageForTests("1001", sf(T0 + 9000));
        setLastMessageForTests("1002", sf(T0 + 8000));
        syncNotesActivity([{ createdAt: new Date(T0 + 1000).toISOString() }]);
        installDmListEntry();
        const lis = [...ul.children].filter(el => el.tagName === "LI");
        expect(lis[lis.length - 1].hasAttribute("data-mn-dm-slot")).toBe(true);
        expect(dmOrder(ul)).toEqual(["DM A", "DM B", "Memos Notes"]);
    });

    it("sinks under a conversation as soon as the user texts in it", async () => {
        const ul = buildDmNav([{ id: "1001", name: "Friend" }, { id: "1002", name: "Other" }]);
        setLastMessageForTests("1001", sf(T0 + 1000));
        setLastMessageForTests("1002", sf(T0 + 500));
        syncNotesActivity([{ createdAt: new Date(T0 + 5000).toISOString() }]);
        installDmListEntry();
        const heading = [...ul.children].find(el => el.tagName === "H2")!;
        expect(heading.nextElementSibling).toBe(ul.querySelector("[data-mn-dm-slot]"));
        expect(dmOrder(ul)[0]).toBe("Memos Notes");

        // The user sends a message in "Friend": Discord updates its last message
        // and moves it to the top of the DM list.
        setLastMessageForTests("1001", sf(T0 + 9000));
        const friendRow = [...ul.children].find(el => (el.textContent ?? "").includes("Friend"))!;
        ul.insertBefore(friendRow, heading.nextSibling);
        await new Promise(r => setTimeout(r, 0));
        await new Promise(r => setTimeout(r, 0));
        expect(dmOrder(ul)).toEqual(["Friend", "Memos Notes", "Other"]);
    });

    it("rises back to the top when a new note is sent", () => {
        const ul = buildDmNav([{ id: "1001", name: "Busy DM" }]);
        setLastMessageForTests("1001", sf(T0 + 9000));
        syncNotesActivity([{ createdAt: new Date(T0 + 1000).toISOString() }]);
        installDmListEntry();
        expect(dmOrder(ul)).toEqual(["Busy DM", "Memos Notes"]);

        syncNotesActivity([
            { createdAt: new Date(T0 + 1000).toISOString() },
            { createdAt: new Date(T0 + 12000).toISOString() },
        ]);
        const heading = [...ul.children].find(el => el.tagName === "H2")!;
        expect(heading.nextElementSibling).toBe(ul.querySelector("[data-mn-dm-slot]"));
    });

    it("reads the last message from ReadStateStore when ChannelStore has none", () => {
        const ul = buildDmNav([{ id: "1001", name: "Read-state DM" }]);
        setReadStateLastMessageForTests("1001", sf(T0 + 9000));
        syncNotesActivity([{ createdAt: new Date(T0 + 1000).toISOString() }]);
        installDmListEntry();
        expect(dmOrder(ul)).toEqual(["Read-state DM", "Memos Notes"]);
    });

    it("sinks under a conversation whose newest message is only in ReadStateStore (stale ChannelStore)", () => {
        // Live Discord can leave ChannelStore.lastMessageId months behind while
        // ReadStateStore already has the message the user just sent.
        const ul = buildDmNav([
            { id: "1001", name: "Just Texted" },
            { id: "1002", name: "Also Newer" },
        ]);
        setLastMessageForTests("1001", sf(T0 + 500)); // stale ChannelStore
        setReadStateLastMessageForTests("1001", sf(T0 + 9000)); // just sent
        setLastMessageForTests("1002", sf(T0 + 8000)); // newer only in ChannelStore
        setReadStateLastMessageForTests("1002", sf(T0 + 400)); // stale read state
        syncNotesActivity([{ createdAt: new Date(T0 + 1000).toISOString() }]);
        installDmListEntry();
        expect(dmOrder(ul)).toEqual(["Just Texted", "Also Newer", "Memos Notes"]);
    });

    it("sinks below a conversation that becomes newer via ReadStateStore on reorder", async () => {
        const ul = buildDmNav([{ id: "1001", name: "Friend" }]);
        setLastMessageForTests("1001", sf(T0 + 500));
        syncNotesActivity([{ createdAt: new Date(T0 + 5000).toISOString() }]);
        installDmListEntry();
        expect(dmOrder(ul)).toEqual(["Memos Notes", "Friend"]);

        // User sends a message: only ReadStateStore gets the new snowflake and
        // Discord moves the row above where our notes row sat.
        setReadStateLastMessageForTests("1001", sf(T0 + 9000));
        const friendRow = ul.querySelector('li:not([data-mn-dm-slot])')!;
        const heading = [...ul.children].find(el => el.tagName === "H2")!;
        ul.insertBefore(friendRow, heading.nextSibling);
        await new Promise(r => setTimeout(r, 0));
        await new Promise(r => setTimeout(r, 0));
        expect(dmOrder(ul)).toEqual(["Friend", "Memos Notes"]);
    });

    it("stays under the heading when there are no notes yet", () => {
        const ul = buildDmNav([{ id: "1001", name: "DM A" }]);
        setLastMessageForTests("1001", sf(T0 + 9000));
        installDmListEntry();
        const heading = [...ul.children].find(el => el.tagName === "H2")!;
        expect(heading.nextSibling).toBe(ul.querySelector("[data-mn-dm-slot]"));
    });

    it("ignores non-DM rows such as Shop and rows without numeric ids", () => {
        const ul = buildNav();
        syncNotesActivity([{ createdAt: new Date(T0).toISOString() }]);
        installDmListEntry();
        const heading = [...ul.children].find(el => el.tagName === "H2")!;
        expect(heading.nextElementSibling).toBe(ul.querySelector("[data-mn-dm-slot]"));
    });

    it("decodes snowflakes to creation timestamps", () => {
        expect(snowflakeToMs(sf(T0 + 1234))).toBe(T0 + 1234);
        expect(snowflakeToMs("not-a-snowflake")).toBe(0);
        expect(snowflakeToMs(null)).toBe(0);
    });
});

describe("notes pane goes under other channels", () => {
    function stubNative() {
        vi.stubGlobal("VencordNative", {
            pluginHelpers: {
                MemosNotes: {
                    rpc: vi.fn(async () => ({ ok: false, error: { code: "core_offline", message: "Core offline" } })),
                    pickFolder: vi.fn(async () => null),
                },
            },
        });
    }

    it("hides the mounted pane instead of destroying it, and the DM row brings it back", () => {
        stubNative();
        buildNav();
        installDmListEntry();
        const entry = getDmEntryForTests()!;

        act(() => { entry.click(); });
        expect(isNotesOpen()).toBe(true);
        expect(isNotesMounted()).toBe(true);
        const host = document.querySelector<HTMLElement>("#memos-notes-portal")!;
        const rootEl = host.querySelector(".mn-root");
        expect(host.style.visibility).toBe("");
        expect(host.style.pointerEvents).toBe("");
        expect(entry.classList.contains("mn-dm-entry-selected")).toBe(true);

        // Switching to another channel calls hideNotes(): the pane is still
        // mounted (state preserved) but invisible and click-through.
        act(() => { hideNotes(); });
        expect(isNotesOpen()).toBe(false);
        expect(isNotesMounted()).toBe(true);
        expect(document.querySelector("#memos-notes-portal")).toBe(host);
        expect(host.querySelector(".mn-root")).toBe(rootEl);
        expect(host.style.visibility).toBe("hidden");
        expect(host.style.pointerEvents).toBe("none");
        expect(entry.classList.contains("mn-dm-entry-selected")).toBe(false);
        expect(entry.hasAttribute("aria-current")).toBe(false);

        // Clicking the Memos Notes DM row brings the same mounted pane back.
        act(() => { entry.click(); });
        expect(isNotesOpen()).toBe(true);
        expect(isNotesMounted()).toBe(true);
        expect(host.style.visibility).toBe("");
        expect(host.style.pointerEvents).toBe("");
        expect(host.querySelector(".mn-root")).toBe(rootEl);
        expect(entry.classList.contains("mn-dm-entry-selected")).toBe(true);
        expect(entry.getAttribute("aria-current")).toBe("page");

        // Hiding again restores the native channel selection highlight.
        const nativeRow = document.querySelector('a[href="/channels/@me/dm1"]')!.closest("li")!;
        nativeRow.className = "channel_d dm_d interactive_dm selected_dm interactiveSelected_dm";
        act(() => { hideNotes(); });
        expect(nativeRow.className).toContain("selected_dm");
    });

    it("does not clobber a channel row Discord re-rendered while the pane was hidden", () => {
        stubNative();
        buildNav();
        installDmListEntry();
        const entry = getDmEntryForTests()!;
        const nativeRow = document.querySelector('a[href="/channels/@me/dm1"]')!.closest("li")!;
        nativeRow.className = "channel_d dm_d interactive_x selected_x interactiveSelected_x";

        act(() => { entry.click(); });
        expect(nativeRow.className).toBe("channel_d dm_d interactive_x");
        // Discord's own re-render marks another row before/after the switch.
        nativeRow.className = "channel_d dm_d interactive_x other_state";
        act(() => { hideNotes(); });
        expect(nativeRow.className).toBe("channel_d dm_d interactive_x other_state");
    });
});
