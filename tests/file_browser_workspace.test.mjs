// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

import assert from "node:assert/strict";
import test from "node:test";

import {
    canGoBack,
    canGoForward,
    createWindowNavigation,
    getHistoryState,
    goBack,
    goForward,
    hydrateWindowNavigation,
    navigateLocation,
    resetWindowNavigation,
    serializeWindowNavigation,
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

test("createWindowNavigation initializes single-window history, state, and navigation bounds", () => {
    const navigation = createWindowNavigation(dirLoc("/home/alice", "Home"), {
        createViewState: () => ({ searchOpen: false, viewMode: null }),
    });

    assert.equal(navigation.location.key, "dir:/home/alice");
    assert.equal(navigation.defaultLocation.key, "dir:/home/alice");
    assert.equal(navigation.history.length, 1);
    assert.equal(navigation.historyIndex, 0);
    assert.deepEqual(navigation.state, { searchOpen: false, viewMode: null });
    assert.equal(canGoBack(navigation), false);
    assert.equal(canGoForward(navigation), false);
});

test("navigateLocation, goBack, goForward, resetWindowNavigation, and historyStates preserve focus paths", () => {
    const reasons = [];
    const navigation = createWindowNavigation(dirLoc("/a", "a"), {
        onNavigate: (_nav, _loc, reason) => reasons.push(reason),
    });

    setHistoryState(navigation, "/a/file.txt");
    navigateLocation(navigation, dirLoc("/b", "b"));
    assert.equal(getHistoryState(navigation), null);
    setHistoryState(navigation, "/b/sub");
    navigateLocation(navigation, dirLoc("/c", "c"));

    assert.equal(canGoBack(navigation), true);
    assert.equal(canGoForward(navigation), false);

    assert.equal(goBack(navigation), true);
    assert.equal(navigation.location.key, "dir:/b");
    assert.equal(getHistoryState(navigation), "/b/sub");
    assert.equal(canGoForward(navigation), true);

    assert.equal(goBack(navigation), true);
    assert.equal(navigation.location.key, "dir:/a");
    assert.equal(getHistoryState(navigation), "/a/file.txt");
    assert.equal(goBack(navigation), false);

    assert.equal(goForward(navigation), true);
    assert.equal(navigation.location.key, "dir:/b");

    navigateLocation(navigation, dirLoc("/d", "d"));
    assert.equal(canGoForward(navigation), false);
    assert.equal(navigation.history.length, 3);
    assert.deepEqual(reasons, ["navigate", "navigate", "back", "back", "forward", "navigate"]);

    navigateLocation(navigation, dirLoc("/d", "d-renamed"));
    assert.equal(navigation.history.length, 3, "same location does not duplicate history");
    assert.equal(navigation.location.title, "d-renamed");

    navigateLocation(navigation, dirLoc("/e", "e"), { replaceHistory: true });
    assert.equal(navigation.history.length, 3, "replaceHistory keeps stack length");
    assert.equal(navigation.location.key, "dir:/e");

    resetWindowNavigation(navigation, dirLoc("/root", "Root"));
    assert.equal(navigation.history.length, 1);
    assert.equal(navigation.historyIndex, 0);
    assert.equal(navigation.location.key, "dir:/root");
});

test("serializeWindowNavigation and hydrateWindowNavigation round-trip v2 state, migrate legacy v1 split payloads, and reject malformed input", () => {
    const navigation = createWindowNavigation(dirLoc("/a", "a"), {
        createViewState: () => ({ searchOpen: false, viewMode: "list" }),
    });
    navigateLocation(navigation, dirLoc("/b", "b"));
    navigation.state.viewMode = "grid";

    const serialized = serializeWindowNavigation(navigation, {
        serializeViewState: (viewState) => ({ viewMode: viewState.viewMode }),
    });
    assert.equal(serialized.version, 1);
    assert.equal(serialized.history.length, 2);
    assert.equal(serialized.historyIndex, 1);

    const hydrated = hydrateWindowNavigation(serialized, dirLoc("/home", "Home"), {
        createViewState: () => ({ searchOpen: false, viewMode: null }),
        hydrateViewState: (raw) => ({ searchOpen: false, viewMode: raw.viewMode ?? null }),
        reconcileLocation: (loc) => (loc.data?.path === "/a" ? null : loc),
    });
    assert.ok(hydrated);
    assert.equal(hydrated.location.key, "dir:/b");
    assert.equal(hydrated.history.length, 1, "unverified history entry pruned");
    assert.equal(hydrated.state.viewMode, "grid");

    // Legacy v1 split-workspace payload migrates cleanly from its focused pane's active tab.
    const legacyV1 = {
        focusedPaneId: "right",
        panes: {
            left: {
                activeTabIndex: 0,
                tabs: [{ history: [dirLoc("/left", "left")], historyIndex: 0, state: { viewMode: "list" } }],
            },
            right: {
                activeTabIndex: 0,
                tabs: [{ history: [dirLoc("/right", "right")], historyIndex: 0, state: { viewMode: "columns" } }],
            },
        },
        split: true,
        version: 1,
    };
    const migrated = hydrateWindowNavigation(legacyV1, dirLoc("/home", "Home"), {
        createViewState: () => ({ searchOpen: false, viewMode: null }),
        hydrateViewState: (raw) => ({ searchOpen: false, viewMode: raw.viewMode ?? null }),
    });
    assert.ok(migrated);
    assert.equal(migrated.location.key, "dir:/right");
    assert.equal(migrated.state.viewMode, "columns");

    assert.equal(hydrateWindowNavigation(null, dirLoc("/home")), null);
    assert.equal(hydrateWindowNavigation({ version: 99 }, dirLoc("/home")), null);
    assert.equal(
        hydrateWindowNavigation(
            JSON.parse('{"version":1,"history":[],"historyIndex":0}'),
            dirLoc("/home")
        ),
        null
    );
});
