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
} from "../ui/domain/file_browser_workspace.js";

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

test("serializeWindowNavigation and hydrateWindowNavigation round-trip v2 state and reject legacy v1 split or malformed input", () => {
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

    // Retired pre-0.10.0 v1 split-workspace payload fails closed without hydrating.
    const legacyV1 = {
        focusedPaneId: "right",
        panes: {
            left: {
                activeTabIndex: 0,
                tabs: [{ history: [dirLoc("/left", "left")], historyIndex: 0, state: { viewMode: "list" } }],
            },
            right: {
                activeTabIndex: 0,
                tabs: [{ history: [dirLoc("/right", "right")], historyIndex: 0, state: { viewMode: "grid" } }],
            },
        },
        split: true,
        version: 1,
    };
    assert.equal(hydrateWindowNavigation(legacyV1, dirLoc("/home", "Home")), null);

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

test("reconcileHistory clamps negative historyIndex, slices oversized tail/active window, and collapses adjacent duplicates", () => {
    // Negative historyIndex clamps to 0 instead of jumping to tail.
    const negativeHydrated = hydrateWindowNavigation(
        {
            history: [dirLoc("/a", "a"), dirLoc("/b", "b"), dirLoc("/c", "c")],
            historyIndex: -1,
            location: dirLoc("/a", "a"),
            state: {},
            version: 1,
        },
        dirLoc("/home", "Home")
    );
    assert.ok(negativeHydrated);
    assert.equal(negativeHydrated.historyIndex, 0);
    assert.deepEqual(
        negativeHydrated.history.map((loc) => loc.key),
        ["dir:/a", "dir:/b", "dir:/c"]
    );
    assert.equal(negativeHydrated.location.key, "dir:/a");
    assert.equal(canGoBack(negativeHydrated), false);
    assert.equal(canGoForward(negativeHydrated), true);

    // Oversized history slices tail/active region instead of 0..maxHistoryEntries.
    const oversizedTail = hydrateWindowNavigation(
        {
            history: [dirLoc("/1"), dirLoc("/2"), dirLoc("/3"), dirLoc("/4"), dirLoc("/5")],
            historyIndex: 4,
            location: dirLoc("/5"),
            state: {},
            version: 1,
        },
        dirLoc("/home"),
        { maxHistoryEntries: 3 }
    );
    assert.ok(oversizedTail);
    assert.deepEqual(
        oversizedTail.history.map((loc) => loc.key),
        ["dir:/3", "dir:/4", "dir:/5"]
    );
    assert.equal(oversizedTail.historyIndex, 2);
    assert.equal(oversizedTail.location.key, "dir:/5");

    const oversizedMidTail = hydrateWindowNavigation(
        {
            history: [dirLoc("/1"), dirLoc("/2"), dirLoc("/3"), dirLoc("/4"), dirLoc("/5")],
            historyIndex: 3,
            location: dirLoc("/4"),
            state: {},
            version: 1,
        },
        dirLoc("/home"),
        { maxHistoryEntries: 3 }
    );
    assert.ok(oversizedMidTail);
    assert.deepEqual(
        oversizedMidTail.history.map((loc) => loc.key),
        ["dir:/3", "dir:/4", "dir:/5"]
    );
    assert.equal(oversizedMidTail.historyIndex, 1);
    assert.equal(oversizedMidTail.location.key, "dir:/4");

    const oversizedHead = hydrateWindowNavigation(
        {
            history: [dirLoc("/1"), dirLoc("/2"), dirLoc("/3"), dirLoc("/4"), dirLoc("/5")],
            historyIndex: 0,
            location: dirLoc("/1"),
            state: {},
            version: 1,
        },
        dirLoc("/home"),
        { maxHistoryEntries: 3 }
    );
    assert.ok(oversizedHead);
    assert.deepEqual(
        oversizedHead.history.map((loc) => loc.key),
        ["dir:/1", "dir:/2", "dir:/3"]
    );
    assert.equal(oversizedHead.historyIndex, 0);
    assert.equal(oversizedHead.location.key, "dir:/1");

    // Placing activeLocation at clampedIndex collapses left, right, and double-sided adjacent duplicates.
    const leftDup = hydrateWindowNavigation(
        {
            history: [dirLoc("/a"), dirLoc("/b"), dirLoc("/c")],
            historyIndex: 1,
            location: dirLoc("/a"),
            state: {},
            version: 1,
        },
        dirLoc("/home")
    );
    assert.ok(leftDup);
    assert.deepEqual(leftDup.history.map((loc) => loc.key), ["dir:/a", "dir:/c"]);
    assert.equal(leftDup.historyIndex, 0);
    assert.equal(leftDup.historyStates.length, 2);

    const rightDup = hydrateWindowNavigation(
        {
            history: [dirLoc("/a"), dirLoc("/b"), dirLoc("/c")],
            historyIndex: 1,
            location: dirLoc("/c"),
            state: {},
            version: 1,
        },
        dirLoc("/home")
    );
    assert.ok(rightDup);
    assert.deepEqual(rightDup.history.map((loc) => loc.key), ["dir:/a", "dir:/c"]);
    assert.equal(rightDup.historyIndex, 1);
    assert.equal(rightDup.historyStates.length, 2);

    const bothDup = hydrateWindowNavigation(
        {
            history: [dirLoc("/a"), dirLoc("/b"), dirLoc("/a")],
            historyIndex: 1,
            location: dirLoc("/a"),
            state: {},
            version: 1,
        },
        dirLoc("/home")
    );
    assert.ok(bothDup);
    assert.deepEqual(bothDup.history.map((loc) => loc.key), ["dir:/a"]);
    assert.equal(bothDup.historyIndex, 0);
    assert.equal(bothDup.historyStates.length, 1);
});

test("navigateLocation with replaceHistory collapses adjacent duplicates and keeps historyStates synchronized", () => {
    // Collapse left duplicate while preserving forward historyState.
    const leftNav = createWindowNavigation(dirLoc("/a", "a"));
    setHistoryState(leftNav, "focus-a");
    navigateLocation(leftNav, dirLoc("/b", "b"));
    setHistoryState(leftNav, "focus-b");
    navigateLocation(leftNav, dirLoc("/c", "c"));
    setHistoryState(leftNav, "focus-c");
    assert.equal(goBack(leftNav), true);
    navigateLocation(leftNav, dirLoc("/a", "a-replaced"), { replaceHistory: true });
    assert.deepEqual(leftNav.history.map((loc) => loc.key), ["dir:/a", "dir:/c"]);
    assert.equal(leftNav.historyIndex, 0);
    assert.equal(leftNav.location.title, "a-replaced");
    assert.equal(getHistoryState(leftNav), null);
    assert.equal(goForward(leftNav), true);
    assert.equal(getHistoryState(leftNav), "focus-c");

    // Collapse right duplicate while preserving back historyState.
    const rightNav = createWindowNavigation(dirLoc("/a", "a"));
    setHistoryState(rightNav, "focus-a");
    navigateLocation(rightNav, dirLoc("/b", "b"));
    setHistoryState(rightNav, "focus-b");
    navigateLocation(rightNav, dirLoc("/c", "c"));
    setHistoryState(rightNav, "focus-c");
    assert.equal(goBack(rightNav), true);
    navigateLocation(rightNav, dirLoc("/c", "c-replaced"), { replaceHistory: true });
    assert.deepEqual(rightNav.history.map((loc) => loc.key), ["dir:/a", "dir:/c"]);
    assert.equal(rightNav.historyIndex, 1);
    assert.equal(rightNav.location.title, "c-replaced");
    assert.equal(getHistoryState(rightNav), null);
    assert.equal(goBack(rightNav), true);
    assert.equal(getHistoryState(rightNav), "focus-a");

    // Collapse both neighbors simultaneously on [A, B, A] -> replace B with A.
    const bothNav = createWindowNavigation(dirLoc("/a", "a1"));
    setHistoryState(bothNav, "focus-a1");
    navigateLocation(bothNav, dirLoc("/b", "b"));
    setHistoryState(bothNav, "focus-b");
    navigateLocation(bothNav, dirLoc("/a", "a2"));
    setHistoryState(bothNav, "focus-a2");
    assert.equal(goBack(bothNav), true);
    navigateLocation(bothNav, dirLoc("/a", "a-merged"), { replaceHistory: true });
    assert.deepEqual(bothNav.history.map((loc) => loc.key), ["dir:/a"]);
    assert.equal(bothNav.historyIndex, 0);
    assert.deepEqual(bothNav.historyStates, [null]);
    assert.equal(bothNav.location.title, "a-merged");
    assert.equal(canGoBack(bothNav), false);
    assert.equal(canGoForward(bothNav), false);
});

test("reconcileHistory preserves back history when active slot fails to reconcile and serializeWindowNavigation guards non-finite historyIndex", () => {
    // 1. [A, B_deleted, C] at index 1 with reconciled activeLocation X -> inserts X between A and C (preserving A!).
    const midPruned = hydrateWindowNavigation(
        {
            history: [dirLoc("/a"), dirLoc("/deleted"), dirLoc("/c")],
            historyIndex: 1,
            location: dirLoc("/fallback"),
            state: {},
            version: 1,
        },
        dirLoc("/home"),
        {
            reconcileLocation: (loc) => (loc.data?.path === "/deleted" ? null : loc),
        }
    );
    assert.ok(midPruned);
    assert.deepEqual(
        midPruned.history.map((loc) => loc.key),
        ["dir:/a", "dir:/fallback", "dir:/c"]
    );
    assert.equal(midPruned.historyIndex, 1);
    assert.equal(midPruned.location.key, "dir:/fallback");
    assert.equal(canGoBack(midPruned), true);
    assert.equal(canGoForward(midPruned), true);

    // 2. [B_deleted, C] at index 0 with activeLocation X -> inserts X before C (preserving C!).
    const headPruned = hydrateWindowNavigation(
        {
            history: [dirLoc("/deleted"), dirLoc("/c")],
            historyIndex: 0,
            location: dirLoc("/fallback"),
            state: {},
            version: 1,
        },
        dirLoc("/home"),
        {
            reconcileLocation: (loc) => (loc.data?.path === "/deleted" ? null : loc),
        }
    );
    assert.ok(headPruned);
    assert.deepEqual(
        headPruned.history.map((loc) => loc.key),
        ["dir:/fallback", "dir:/c"]
    );
    assert.equal(headPruned.historyIndex, 0);

    // 3. [A, B_deleted] at index 1 with activeLocation X -> appends X after A.
    const tailPruned = hydrateWindowNavigation(
        {
            history: [dirLoc("/a"), dirLoc("/deleted")],
            historyIndex: 1,
            location: dirLoc("/fallback"),
            state: {},
            version: 1,
        },
        dirLoc("/home"),
        {
            reconcileLocation: (loc) => (loc.data?.path === "/deleted" ? null : loc),
        }
    );
    assert.ok(tailPruned);
    assert.deepEqual(
        tailPruned.history.map((loc) => loc.key),
        ["dir:/a", "dir:/fallback"]
    );
    assert.equal(tailPruned.historyIndex, 1);

    // 4. [A, B_deleted, A] at index 1 with activeLocation A -> collapses consecutive duplicates cleanly to [A].
    const dupPruned = hydrateWindowNavigation(
        {
            history: [dirLoc("/a"), dirLoc("/deleted"), dirLoc("/a")],
            historyIndex: 1,
            location: dirLoc("/a"),
            state: {},
            version: 1,
        },
        dirLoc("/home"),
        {
            reconcileLocation: (loc) => (loc.data?.path === "/deleted" ? null : loc),
        }
    );
    assert.ok(dupPruned);
    assert.deepEqual(
        dupPruned.history.map((loc) => loc.key),
        ["dir:/a"]
    );
    assert.equal(dupPruned.historyIndex, 0);

    // 5. serializeWindowNavigation clamps non-finite historyIndex values to 0.
    const nav = createWindowNavigation(dirLoc("/a"));
    navigateLocation(nav, dirLoc("/b"));
    for (const invalidIndex of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, undefined]) {
        nav.historyIndex = /** @type {any} */ (invalidIndex);
        const serialized = serializeWindowNavigation(nav);
        assert.equal(serialized.historyIndex, 0, `expected non-finite historyIndex ${String(invalidIndex)} to default to 0`);
    }
});
