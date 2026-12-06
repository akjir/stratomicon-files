// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Dual-pane split and tab workspace state manager compatible with Stratomicon's
 * pane-aware `ShellTabsState`, vertical split lifecycle, and per-tab navigation history.
 */

const MAX_HISTORY_ENTRIES = 64;
const MAX_TABS_PER_PANE = 32;

/**
 * Activates `tabId` inside `paneId` and sets `focusedPaneId` to `paneId`.
 * @param {SplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @param {string} tabId Target tab identifier.
 * @returns {boolean}
 */
export function activateTab(workspace, paneId, tabId) {
    const pane = getPane(workspace, paneId);
    if (!pane || !pane.tabs.some((tab) => tab.id === tabId)) {
        return false;
    }
    pane.activeTabId = tabId;
    workspace.focusedPaneId = paneId;
    return true;
}

/**
 * Builds the pane-aware `ShellTabsState` object expected by `shell.setTabsState(...)`.
 * @param {SplitWorkspaceState} workspace Workspace state.
 * @param {{
 *   onActivate: (paneId: ViewportPaneId, tabId: string) => void,
 *   onClose: (paneId: ViewportPaneId, tabId: string) => void,
 *   onContextMenu: (paneId: ViewportPaneId, tabId: string, event: MouseEvent) => void,
 *   onMoveTab: (moveRequest: ShellTabMoveRequest) => void,
 *   onNewTab: (paneId: ViewportPaneId) => void,
 * }} callbacks Shell tab interaction handlers.
 * @returns {ShellTabsState}
 */
export function buildShellTabsPayload(workspace, callbacks) {
    const mapTabs = (paneState) => ({
        activeTabId: paneState.activeTabId,
        tabs: paneState.tabs.map((tab) => ({
            closable: true,
            id: tab.id,
            title: tab.location.title || "Files",
            tooltip: tab.location.tooltip || tab.location.path || tab.location.title || "Files",
        })),
    });

    return {
        onActivate: callbacks.onActivate,
        onClose: callbacks.onClose,
        onContextMenu: callbacks.onContextMenu,
        onMoveTab: callbacks.onMoveTab,
        onNewTab: callbacks.onNewTab,
        panes: {
            left: mapTabs(workspace.panes.left),
            right: workspace.split ? mapTabs(workspace.panes.right) : null,
        },
    };
}

/**
 * Returns true when `tab` has a previous entry in its navigation history stack.
 * @param {WorkspaceTab | null | undefined} tab Tab entry.
 * @returns {boolean}
 */
export function canGoBack(tab) {
    return Boolean(tab && tab.historyIndex > 0);
}

/**
 * Returns true when `tab` has a forward entry in its navigation history stack.
 * @param {WorkspaceTab | null | undefined} tab Tab entry.
 * @returns {boolean}
 */
export function canGoForward(tab) {
    return Boolean(tab && tab.historyIndex >= 0 && tab.historyIndex < tab.history.length - 1);
}

/**
 * Closes the secondary split pane, optionally promoting the right pane's tabs into left.
 * @param {SplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} [keepPaneId] Pane to preserve as the remaining left pane (`"left"` default).
 * @returns {boolean}
 */
export function closeSplit(workspace, keepPaneId = "left") {
    if (!workspace.split) {
        return false;
    }
    if (keepPaneId === "right" && workspace.panes.right.tabs.length > 0) {
        workspace.panes.left.tabs = [...workspace.panes.right.tabs];
        workspace.panes.left.activeTabId = workspace.panes.right.activeTabId;
    }
    workspace.panes.right.tabs = [];
    workspace.panes.right.activeTabId = null;
    workspace.split = false;
    workspace.focusedPaneId = "left";
    return true;
}

/**
 * Closes a single tab in `paneId`, collapsing split panes cleanly or reopening a default tab when empty.
 * @param {SplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Owning pane identifier.
 * @param {string} tabId Tab identifier to close.
 * @param {WorkspaceLocation} [fallbackLocation] Replacement location if the final unsplit tab closes.
 * @returns {{ closed: boolean, splitChanged: boolean }}
 */
export function closeTab(workspace, paneId, tabId, fallbackLocation) {
    const pane = getPane(workspace, paneId);
    if (!pane) {
        return { closed: false, splitChanged: false };
    }
    const tabIndex = pane.tabs.findIndex((tab) => tab.id === tabId);
    if (tabIndex < 0) {
        return { closed: false, splitChanged: false };
    }
    pane.tabs.splice(tabIndex, 1);

    if (pane.tabs.length > 0) {
        if (pane.activeTabId === tabId) {
            const nextIndex = Math.min(tabIndex, pane.tabs.length - 1);
            pane.activeTabId = pane.tabs[nextIndex].id;
        }
        return { closed: true, splitChanged: false };
    }

    if (workspace.split) {
        const keepPane = paneId === "left" ? "right" : "left";
        closeSplit(workspace, keepPane);
        return { closed: true, splitChanged: true };
    }

    const replacement = cloneLocation(fallbackLocation ?? workspace.defaultLocation);
    const freshTab = createTabRecord(workspace, replacement);
    pane.tabs.push(freshTab);
    pane.activeTabId = freshTab.id;
    return { closed: true, splitChanged: false };
}

/**
 * Creates a monomorphic dual-pane workspace state seeded with one initial left tab.
 * @param {WorkspaceLocation} initialLocation Default location opened in the first tab.
 * @returns {SplitWorkspaceState}
 */
export function createSplitWorkspace(initialLocation) {
    const normalizedDefault = cloneLocation(initialLocation);
    /** @type {SplitWorkspaceState} */
    const workspace = {
        defaultLocation: normalizedDefault,
        focusedPaneId: "left",
        nextTabNumber: 1,
        panes: {
            left: { activeTabId: null, tabs: [] },
            right: { activeTabId: null, tabs: [] },
        },
        split: false,
    };
    const firstTab = createTabRecord(workspace, normalizedDefault);
    workspace.panes.left.tabs.push(firstTab);
    workspace.panes.left.activeTabId = firstTab.id;
    return workspace;
}

/**
 * Returns the active tab inside `paneId`, or `null` if none exists.
 * @param {SplitWorkspaceState} workspace Workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {WorkspaceTab | null}
 */
export function getActiveTab(workspace, paneId) {
    const pane = getPane(workspace, paneId);
    if (!pane || pane.tabs.length === 0) {
        return null;
    }
    return pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0] ?? null;
}

/**
 * Returns the opposite split pane identifier (`"right"` for `"left"`, `"left"` for `"right"`).
 * @param {ViewportPaneId} paneId Current pane identifier.
 * @returns {ViewportPaneId}
 */
export function getOppositePaneId(paneId) {
    return paneId === "left" ? "right" : "left";
}

/**
 * Returns the tab list state for `paneId`.
 * @param {SplitWorkspaceState} workspace Workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {WorkspacePaneTabState | null}
 */
export function getPane(workspace, paneId) {
    if (paneId === "left") {
        return workspace.panes.left;
    }
    if (paneId === "right") {
        return workspace.panes.right;
    }
    return null;
}

/**
 * Returns the remembered focus path for the active history entry of `paneId`, or `null`.
 * @param {SplitWorkspaceState} workspace Workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {string | null}
 */
export function getTabFocusPath(workspace, paneId) {
    const tab = getActiveTab(workspace, paneId);
    if (!tab || tab.historyIndex < 0 || tab.historyIndex >= tab.historyFocusPaths.length) {
        return null;
    }
    return tab.historyFocusPaths[tab.historyIndex] ?? null;
}

/**
 * Navigates the active tab of `paneId` one step backward in its history stack.
 * @param {SplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {boolean}
 */
export function goBack(workspace, paneId) {
    const tab = getActiveTab(workspace, paneId);
    if (!canGoBack(tab)) {
        return false;
    }
    tab.historyIndex -= 1;
    tab.location = cloneLocation(tab.history[tab.historyIndex]);
    tab.searchQuery = "";
    tab.searchOpen = false;
    tab.expandedDirs.clear();
    return true;
}

/**
 * Navigates the active tab of `paneId` one step forward in its history stack.
 * @param {SplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {boolean}
 */
export function goForward(workspace, paneId) {
    const tab = getActiveTab(workspace, paneId);
    if (!canGoForward(tab)) {
        return false;
    }
    tab.historyIndex += 1;
    tab.location = cloneLocation(tab.history[tab.historyIndex]);
    tab.searchQuery = "";
    tab.searchOpen = false;
    tab.expandedDirs.clear();
    return true;
}

/**
 * Reorders a tab within a pane, moves it across panes, or opens a split when dropped on `"right"`.
 * @param {SplitWorkspaceState} workspace Mutable workspace state.
 * @param {ShellTabMoveRequest} moveRequest Shell drag-and-drop move descriptor.
 * @returns {{ moved: boolean, splitChanged: boolean }}
 */
export function moveTab(workspace, moveRequest) {
    if (!moveRequest || typeof moveRequest !== "object") {
        return { moved: false, splitChanged: false };
    }
    const { sourcePaneId, tabId, targetIndex, targetPaneId } = moveRequest;
    const sourcePane = getPane(workspace, sourcePaneId);
    const targetPane = getPane(workspace, targetPaneId);
    if (!sourcePane || !targetPane) {
        return { moved: false, splitChanged: false };
    }

    const sourceIndex = sourcePane.tabs.findIndex((tab) => tab.id === tabId);
    if (sourceIndex < 0) {
        return { moved: false, splitChanged: false };
    }

    if (sourcePaneId === targetPaneId) {
        return reorderTabInPane(sourcePane, sourceIndex, targetIndex);
    }

    if (targetPane.tabs.length >= MAX_TABS_PER_PANE) {
        return { moved: false, splitChanged: false };
    }

    // Prevent emptying the sole unsplit left pane by dragging its only tab into right.
    if (!workspace.split && sourcePaneId === "left" && sourcePane.tabs.length <= 1) {
        const cloned = cloneTabRecord(workspace, sourcePane.tabs[0]);
        workspace.split = true;
        workspace.panes.right.tabs = [cloned];
        workspace.panes.right.activeTabId = cloned.id;
        workspace.focusedPaneId = "right";
        return { moved: true, splitChanged: true };
    }

    const [movingTab] = sourcePane.tabs.splice(sourceIndex, 1);
    let splitChanged = false;
    if (targetPaneId === "right" && !workspace.split) {
        workspace.split = true;
        splitChanged = true;
    }

    const normalizedIndex = Number.isFinite(targetIndex)
        ? Math.trunc(targetIndex)
        : targetPane.tabs.length;
    const clampedIndex = Math.max(0, Math.min(normalizedIndex, targetPane.tabs.length));
    targetPane.tabs.splice(clampedIndex, 0, movingTab);
    targetPane.activeTabId = movingTab.id;
    workspace.focusedPaneId = targetPaneId;

    if (sourcePane.tabs.length === 0) {
        splitChanged = closeSplit(workspace, targetPaneId) || splitChanged;
    } else if (sourcePane.activeTabId === tabId) {
        sourcePane.activeTabId = sourcePane.tabs[Math.min(sourceIndex, sourcePane.tabs.length - 1)].id;
    }

    return { moved: true, splitChanged };
}

/**
 * Navigates the active tab in `paneId` to `nextLocation`, pushing a bounded history entry.
 * @param {SplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @param {WorkspaceLocation} nextLocation Target location descriptor.
 * @param {{ replaceHistory?: boolean }} [options] Optional navigation behavior.
 * @returns {WorkspaceTab | null}
 */
export function navigateTab(workspace, paneId, nextLocation, options = {}) {
    const resolvedPaneId = paneId === "right" && workspace.split ? "right" : "left";
    const safeOptions = options ?? {};
    const tab = getActiveTab(workspace, resolvedPaneId);
    if (!tab) {
        return openTab(workspace, resolvedPaneId, nextLocation);
    }
    const normalized = cloneLocation(nextLocation);
    const sameLocation =
        tab.location.kind === normalized.kind && tab.location.path === normalized.path;
    tab.location = normalized;
    tab.searchQuery = "";
    tab.searchOpen = false;
    if (sameLocation && !safeOptions.replaceHistory) {
        tab.history[tab.historyIndex] = normalized;
        return tab;
    }
    if (!sameLocation) {
        tab.expandedDirs.clear();
    }

    if (safeOptions.replaceHistory) {
        tab.history[tab.historyIndex] = normalized;
        if (!sameLocation) {
            tab.historyFocusPaths[tab.historyIndex] = null;
        }
    } else {
        tab.history.splice(tab.historyIndex + 1);
        tab.historyFocusPaths.splice(tab.historyIndex + 1);
        tab.history.push(normalized);
        tab.historyFocusPaths.push(null);
        if (tab.history.length > MAX_HISTORY_ENTRIES) {
            tab.history.shift();
            tab.historyFocusPaths.shift();
        }
        tab.historyIndex = tab.history.length - 1;
    }
    return tab;
}

/**
 * Opens the right split pane with `rightLocation` (or a clone of the left active location).
 * @param {SplitWorkspaceState} workspace Mutable workspace state.
 * @param {WorkspaceLocation | null} [rightLocation] Optional starting location for right pane.
 * @returns {boolean}
 */
export function openSplit(workspace, rightLocation = null) {
    if (workspace.split) {
        workspace.focusedPaneId = "right";
        return false;
    }
    const baseLocation =
        rightLocation ?? getActiveTab(workspace, "left")?.location ?? workspace.defaultLocation;
    const tab = createTabRecord(workspace, cloneLocation(baseLocation));
    workspace.panes.right.tabs = [tab];
    workspace.panes.right.activeTabId = tab.id;
    workspace.split = true;
    workspace.focusedPaneId = "right";
    return true;
}

/**
 * Opens and activates a new tab in `paneId` up to `MAX_TABS_PER_PANE`.
 * @param {SplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @param {WorkspaceLocation | null} [location] Optional location (defaults to active or default location).
 * @returns {WorkspaceTab}
 */
export function openTab(workspace, paneId, location = null) {
    const resolvedPaneId = paneId === "right" && workspace.split ? "right" : "left";
    const pane = workspace.panes[resolvedPaneId];
    const resolvedLocation = cloneLocation(
        location ?? getActiveTab(workspace, resolvedPaneId)?.location ?? workspace.defaultLocation
    );
    if (pane.tabs.length >= MAX_TABS_PER_PANE) {
        const reused = pane.tabs[pane.tabs.length - 1];
        reused.expandedDirs.clear();
        reused.location = resolvedLocation;
        reused.history = [resolvedLocation];
        reused.historyFocusPaths = [null];
        reused.historyIndex = 0;
        reused.searchOpen = false;
        reused.searchQuery = "";
        reused.viewMode = null;
        pane.activeTabId = reused.id;
        workspace.focusedPaneId = resolvedPaneId;
        return reused;
    }
    const tab = createTabRecord(workspace, resolvedLocation);
    pane.tabs.push(tab);
    pane.activeTabId = tab.id;
    workspace.focusedPaneId = resolvedPaneId;
    return tab;
}

/**
 * Records the remembered focus path on the active history entry of `paneId`.
 * @param {SplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @param {string | null} focusPath Focused item path to remember, or `null` to clear.
 */
export function setTabFocusPath(workspace, paneId, focusPath) {
    const tab = getActiveTab(workspace, paneId);
    if (!tab || tab.historyIndex < 0 || tab.historyIndex >= tab.historyFocusPaths.length) {
        return;
    }
    tab.historyFocusPaths[tab.historyIndex] =
        typeof focusPath === "string" && focusPath.length > 0 ? focusPath : null;
}

/**
 * Returns a clean defensive copy of a workspace location object.
 * @param {WorkspaceLocation} rawLocation Source location descriptor.
 * @returns {WorkspaceLocation}
 */
function cloneLocation(rawLocation) {
    const kind = rawLocation?.kind === "recents" || rawLocation?.kind === "trash"
        ? rawLocation.kind
        : "directory";
    const path = typeof rawLocation?.path === "string" ? rawLocation.path : "";
    const title = typeof rawLocation?.title === "string" && rawLocation.title.length > 0
        ? rawLocation.title
        : path || "Home";
    const tooltip = typeof rawLocation?.tooltip === "string" && rawLocation.tooltip.length > 0
        ? rawLocation.tooltip
        : path || title;
    return { kind, path, title, tooltip };
}

/**
 * Duplicates a tab with a fresh ID and independent history and expanded-folder state.
 * @param {SplitWorkspaceState} workspace Mutable workspace state.
 * @param {WorkspaceTab} sourceTab Tab to clone.
 * @returns {WorkspaceTab}
 */
function cloneTabRecord(workspace, sourceTab) {
    const nextTab = createTabRecord(workspace, cloneLocation(sourceTab.location));
    nextTab.historyFocusPaths = [sourceTab.historyFocusPaths[sourceTab.historyIndex] ?? null];
    nextTab.viewMode = sourceTab.viewMode;
    nextTab.expandedDirs = new Set(sourceTab.expandedDirs);
    return nextTab;
}

/**
 * Creates a monomorphic tab record with initialized history and view fields.
 * @param {SplitWorkspaceState} workspace Mutable workspace state.
 * @param {WorkspaceLocation} location Initial normalized location.
 * @returns {WorkspaceTab}
 */
function createTabRecord(workspace, location) {
    const id = `sf-tab-${workspace.nextTabNumber}`;
    workspace.nextTabNumber += 1;
    return {
        expandedDirs: new Set(),
        history: [location],
        historyFocusPaths: [null],
        historyIndex: 0,
        id,
        location,
        searchOpen: false,
        searchQuery: "",
        viewMode: null,
    };
}

/**
 * Reorders a tab inside the same pane without changing split state.
 * @param {WorkspacePaneTabState} pane Target pane tab state.
 * @param {number} sourceIndex Existing index.
 * @param {number} targetIndex Requested insertion index.
 * @returns {{ moved: boolean, splitChanged: boolean }}
 */
function reorderTabInPane(pane, sourceIndex, targetIndex) {
    const normalizedIndex = Number.isFinite(targetIndex)
        ? Math.trunc(targetIndex)
        : pane.tabs.length;
    const [movingTab] = pane.tabs.splice(sourceIndex, 1);
    const adjustedIndex = sourceIndex < normalizedIndex ? normalizedIndex - 1 : normalizedIndex;
    const clampedIndex = Math.max(0, Math.min(adjustedIndex, pane.tabs.length));
    pane.tabs.splice(clampedIndex, 0, movingTab);
    pane.activeTabId = movingTab.id;
    return { moved: true, splitChanged: false };
}

/**
 * @typedef {{
 *   kind?: "directory" | "recents" | "trash",
 *   path: string,
 *   title: string,
 *   tooltip?: string,
 * }} WorkspaceLocation
 */

/**
 * @typedef {{
 *   expandedDirs: Set<string>,
 *   history: Array<WorkspaceLocation>,
 *   historyFocusPaths: Array<string | null>,
 *   historyIndex: number,
 *   id: string,
 *   location: WorkspaceLocation,
 *   searchOpen: boolean,
 *   searchQuery: string,
 *   viewMode: string | null,
 * }} WorkspaceTab
 */

/**
 * @typedef {{
 *   activeTabId: string | null,
 *   tabs: Array<WorkspaceTab>,
 * }} WorkspacePaneTabState
 */

/**
 * @typedef {{
 *   defaultLocation: WorkspaceLocation,
 *   focusedPaneId: ViewportPaneId,
 *   nextTabNumber: number,
 *   panes: { left: WorkspacePaneTabState, right: WorkspacePaneTabState },
 *   split: boolean,
 * }} SplitWorkspaceState
 */
