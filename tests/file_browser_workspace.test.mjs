// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import {
    activateTab,
    canGoBack,
    canGoForward,
    closeOtherTabs,
    closeSplit,
    closeTab,
    createSplitWorkspace,
    getActiveTab,
    getHistoryState,
    getOppositePaneId,
    getPane,
    goBack,
    goForward,
    hydrateSplitWorkspace,
    moveTab,
    navigateTab,
    openSplit,
    openTab,
    serializeSplitWorkspace,
    setHistoryState,
} from "../ui/file_browser_workspace.js";

function dirLoc(pathValue, title = pathValue || "Home") {
    return {
        data: { path: pathValue },
        icon: "folder",
        key: `dir:${pathValue}`,
        kind: "directory",
        title,
        tooltip: pathValue || "Home",
    };
}

test("createSplitWorkspace initializes single left tab, history, and options", () => {
    const workspace = createSplitWorkspace(dirLoc("/home/alice", "Home"), {
        createTabState: () => ({ searchOpen: false, viewMode: null }),
        tabIdPrefix: "sf-tab",
    });

    assert.equal(workspace.split, false);
    assert.equal(workspace.focusedPaneId, "left");
    assert.equal(workspace.panes.left.tabs.length, 1);
    assert.equal(workspace.panes.right.tabs.length, 0);
    const leftTab = getActiveTab(workspace, "left");
    assert.ok(leftTab);
    assert.equal(leftTab.id, "sf-tab-1");
    assert.equal(leftTab.location.key, "dir:/home/alice");
    assert.deepEqual(leftTab.state, { searchOpen: false, viewMode: null });
    assert.equal(canGoBack(leftTab), false);
    assert.equal(canGoForward(leftTab), false);
    assert.equal(getOppositePaneId("left"), "right");
    assert.equal(getOppositePaneId("right"), "left");
    assert.equal(getPane(workspace, "left")?.tabs.length, 1);
});

test("navigateTab, goBack, goForward, and historyStates preserve focus paths and truncate forward stack", () => {
    const reasons = [];
    const workspace = createSplitWorkspace(dirLoc("/a", "a"), {
        onNavigateTab: (_tab, _loc, reason) => reasons.push(reason),
    });

    setHistoryState(workspace, "left", "/a/file.txt");
    navigateTab(workspace, "left", dirLoc("/b", "b"));
    assert.equal(getHistoryState(workspace, "left"), null);
    setHistoryState(workspace, "left", "/b/sub");
    navigateTab(workspace, "left", dirLoc("/c", "c"));

    const tab = getActiveTab(workspace, "left");
    assert.ok(tab);
    assert.equal(canGoBack(tab), true);
    assert.equal(canGoForward(tab), false);

    assert.equal(goBack(workspace, "left"), true);
    assert.equal(getActiveTab(workspace, "left")?.location.key, "dir:/b");
    assert.equal(getHistoryState(workspace, "left"), "/b/sub");
    assert.equal(canGoForward(getActiveTab(workspace, "left")), true);

    assert.equal(goBack(workspace, "left"), true);
    assert.equal(getActiveTab(workspace, "left")?.location.key, "dir:/a");
    assert.equal(getHistoryState(workspace, "left"), "/a/file.txt");
    assert.equal(goBack(workspace, "left"), false);

    assert.equal(goForward(workspace, "left"), true);
    assert.equal(getActiveTab(workspace, "left")?.location.key, "dir:/b");

    navigateTab(workspace, "left", dirLoc("/d", "d"));
    assert.equal(canGoForward(getActiveTab(workspace, "left")), false);
    assert.equal(getActiveTab(workspace, "left")?.history.length, 3);
    assert.deepEqual(reasons, ["navigate", "navigate", "back", "back", "forward", "navigate"]);

    navigateTab(workspace, "left", dirLoc("/d", "d-renamed"));
    assert.equal(getActiveTab(workspace, "left")?.history.length, 3, "same location does not duplicate history");
    assert.equal(getActiveTab(workspace, "left")?.location.title, "d-renamed");

    navigateTab(workspace, "left", dirLoc("/e", "e"), { replaceHistory: true });
    assert.equal(getActiveTab(workspace, "left")?.history.length, 3, "replaceHistory keeps stack length");
    assert.equal(getActiveTab(workspace, "left")?.location.key, "dir:/e");
});

test("openTab, activateTab, closeOtherTabs, openSplit, closeSplit, closeTab, and moveTab handle split transitions", () => {
    const workspace = createSplitWorkspace(dirLoc("/left1", "left1"), { tabIdPrefix: "sf-tab" });
    const tab2 = openTab(workspace, "left", dirLoc("/left2", "left2"));
    const tab3 = openTab(workspace, "left", dirLoc("/left3", "left3"));
    assert.equal(workspace.panes.left.tabs.length, 3);
    assert.equal(getActiveTab(workspace, "left")?.id, tab3.id);

    assert.equal(activateTab(workspace, "left", tab2.id), true);
    assert.equal(getActiveTab(workspace, "left")?.id, tab2.id);

    assert.equal(closeOtherTabs(workspace, "left", tab2.id), true);
    assert.equal(workspace.panes.left.tabs.length, 1);
    assert.equal(closeOtherTabs(workspace, "left", tab2.id), false);

    assert.equal(openSplit(workspace, dirLoc("/right1", "right1")), true);
    assert.equal(workspace.split, true);
    assert.equal(workspace.focusedPaneId, "right");
    assert.equal(getActiveTab(workspace, "right")?.location.key, "dir:/right1");

    const rightOnlyTab = getActiveTab(workspace, "right");
    assert.ok(rightOnlyTab);
    const closeOutcome = closeTab(workspace, "right", rightOnlyTab.id, dirLoc("/home", "Home"));
    assert.deepEqual(closeOutcome, { closed: true, splitChanged: true });
    assert.equal(workspace.split, false);
    assert.equal(workspace.focusedPaneId, "left");

    const movedTab = openTab(workspace, "left", dirLoc("/move-me", "move-me"));
    const splitMove = moveTab(workspace, {
        sourcePaneId: "left",
        tabId: movedTab.id,
        targetIndex: 0,
        targetPaneId: "right",
    });
    assert.deepEqual(splitMove, { moved: true, splitChanged: true });
    assert.equal(workspace.split, true);
    assert.equal(getActiveTab(workspace, "right")?.id, movedTab.id);

    assert.equal(closeSplit(workspace, "right"), true);
    assert.equal(workspace.split, false);
    assert.equal(workspace.focusedPaneId, "left");
    assert.equal(getActiveTab(workspace, "left")?.id, movedTab.id, "keeping right pane promotes its tabs to left");

    const lastClose = closeTab(workspace, "left", movedTab.id, dirLoc("/fallback", "Fallback"));
    assert.deepEqual(lastClose, { closed: true, splitChanged: false });
    assert.equal(getActiveTab(workspace, "left")?.location.key, "dir:/fallback");
});

test("serializeSplitWorkspace and hydrateSplitWorkspace round-trip split state and reject malformed or polluted payloads", () => {
    const workspace = createSplitWorkspace(dirLoc("/a", "a"), {
        createTabState: () => ({ searchOpen: false, viewMode: "list" }),
        tabIdPrefix: "sf-tab",
    });
    navigateTab(workspace, "left", dirLoc("/b", "b"));
    openSplit(workspace, dirLoc("/c", "c"));
    const rightTab = getActiveTab(workspace, "right");
    assert.ok(rightTab);
    rightTab.state.viewMode = "grid";

    const serialized = serializeSplitWorkspace(workspace, {
        serializeTabState: (tabState) => ({ viewMode: tabState.viewMode }),
    });
    assert.equal(serialized.version, 1);
    assert.equal(serialized.split, true);
    assert.equal(serialized.panes.left.tabs[0].history.length, 2);

    const hydrated = hydrateSplitWorkspace(serialized, dirLoc("/home", "Home"), {
        createTabState: () => ({ searchOpen: false, viewMode: null }),
        hydrateTabState: (raw) => ({ searchOpen: false, viewMode: raw.viewMode ?? null }),
        reconcileLocation: (loc) => (loc.data?.path === "/a" ? null : loc),
        tabIdPrefix: "sf-tab",
    });
    assert.ok(hydrated);
    assert.equal(hydrated.split, true);
    assert.equal(getActiveTab(hydrated, "left")?.location.key, "dir:/b");
    assert.equal(getActiveTab(hydrated, "left")?.history.length, 1, "unverified history entry pruned");
    assert.equal(getActiveTab(hydrated, "right")?.state.viewMode, "grid");

    assert.equal(hydrateSplitWorkspace(null, dirLoc("/home")), null);
    assert.equal(hydrateSplitWorkspace({ version: 2 }, dirLoc("/home")), null);
    assert.equal(
        hydrateSplitWorkspace(
            JSON.parse('{"version":1,"split":false,"focusedPaneId":"left","panes":{"left":{"activeTabIndex":0,"tabs":[]},"right":{"activeTabIndex":0,"tabs":[]}}}'),
            dirLoc("/home")
        ),
        null
    );
});
