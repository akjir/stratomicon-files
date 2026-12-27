// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Plugin-owned dual-pane (`left`/`right`) workspace, per-pane tabs, back/forward history,
 * per-history-entry state, and JSON snapshot serialization/hydration for `stratomicon-files`.
 */

const DEFAULT_MAX_HISTORY = 64;
const DEFAULT_MAX_TABS_PER_PANE = 32;
const DEFAULT_TAB_PREFIX = "tab";
const DEFAULT_TITLE = "Tab";
const FORBIDDEN_KEYS = Object.freeze(new Set(["__proto__", "constructor", "prototype"]));
const VALID_PANE_IDS = Object.freeze(new Set(["left", "right"]));
/** @type {WeakMap<UiSplitWorkspaceState, ResolvedWorkspaceOptions>} */
const WORKSPACE_OPTIONS = new WeakMap();

/**
 * Activates an existing tab inside `paneId` and sets `workspace.focusedPaneId` to `paneId`.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @param {string} tabId Target tab identifier.
 * @returns {boolean}
 */
export function activateTab(workspace, paneId, tabId) {
    const pane = getPane(workspace, paneId);
    if (!pane || typeof tabId !== "string" || tabId.length === 0) {
        return false;
    }
    if (!pane.tabs.some((tab) => tab.id === tabId)) {
        return false;
    }
    const changed = pane.activeTabId !== tabId || workspace.focusedPaneId !== paneId;
    pane.activeTabId = tabId;
    workspace.focusedPaneId = paneId;
    return changed;
}

/**
 * Returns true when `tab` has at least one prior history entry.
 * @param {UiWorkspaceTab | null | undefined} tab Target tab.
 * @returns {boolean}
 */
export function canGoBack(tab) {
    return Boolean(tab && Array.isArray(tab.history) && tab.historyIndex > 0);
}

/**
 * Returns true when `tab` has at least one forward history entry.
 * @param {UiWorkspaceTab | null | undefined} tab Target tab.
 * @returns {boolean}
 */
export function canGoForward(tab) {
    return Boolean(tab && Array.isArray(tab.history) && tab.historyIndex < tab.history.length - 1);
}

/**
 * Closes every tab in `paneId` except `keepTabId`.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @param {string} keepTabId Tab identifier to retain.
 * @returns {boolean}
 */
export function closeOtherTabs(workspace, paneId, keepTabId) {
    const pane = getPane(workspace, paneId);
    if (!pane || pane.tabs.length <= 1) {
        return false;
    }
    const kept = pane.tabs.find((tab) => tab.id === keepTabId);
    if (!kept) {
        return false;
    }
    pane.tabs = [kept];
    pane.activeTabId = kept.id;
    return true;
}

/**
 * Collapses split mode, keeping either the left pane or promoting the right pane into left.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} [keepPaneId] Pane whose tabs survive collapse.
 * @returns {boolean}
 */
export function closeSplit(workspace, keepPaneId = "left") {
    if (!workspace?.split) {
        return false;
    }
    if (keepPaneId === "right" && workspace.panes.right.tabs.length > 0) {
        workspace.panes.left = {
            activeTabId: workspace.panes.right.activeTabId,
            tabs: workspace.panes.right.tabs,
        };
    }
    workspace.panes.right = { activeTabId: null, tabs: [] };
    workspace.split = false;
    workspace.focusedPaneId = "left";
    return true;
}

/**
 * Closes one tab in `paneId`, collapsing split mode when closing the final tab of a split pane,
 * or resetting the final unsplit tab to `fallbackLocation`.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Owning pane identifier.
 * @param {string} tabId Target tab identifier.
 * @param {UiWorkspaceLocationInput} [fallbackLocation] Replacement location when resetting sole tab.
 * @returns {{ closed: boolean, splitChanged: boolean }}
 */
export function closeTab(workspace, paneId, tabId, fallbackLocation = undefined) {
    const pane = getPane(workspace, paneId);
    if (!pane) {
        return { closed: false, splitChanged: false };
    }
    const index = pane.tabs.findIndex((tab) => tab.id === tabId);
    if (index < 0) {
        return { closed: false, splitChanged: false };
    }
    if (pane.tabs.length > 1) {
        pane.tabs.splice(index, 1);
        if (pane.activeTabId === tabId) {
            const nextIndex = Math.min(index, pane.tabs.length - 1);
            pane.activeTabId = pane.tabs[nextIndex]?.id ?? null;
        }
        return { closed: true, splitChanged: false };
    }
    if (workspace.split) {
        closeSplit(workspace, getOppositePaneId(paneId));
        return { closed: true, splitChanged: true };
    }
    const options = resolveWorkspaceOptions(workspace);
    const targetLocation = normalizeLocation(
        fallbackLocation ?? workspace.defaultLocation,
        options.defaultTitle,
        options.cloneLocationData
    );
    const soleTab = pane.tabs[0];
    soleTab.location = cloneLocation(targetLocation, options.cloneLocationData);
    soleTab.history = [cloneLocation(targetLocation, options.cloneLocationData)];
    soleTab.historyIndex = 0;
    soleTab.historyStates = [null];
    options.onNavigateTab?.(soleTab, soleTab.location, "reuse");
    return { closed: true, splitChanged: false };
}

/**
 * Creates a fresh dual-pane workspace initialized with one tab in the left pane.
 * @param {UiWorkspaceLocationInput} initialLocation Initial directory or view location.
 * @param {UiSplitWorkspaceOptions | null} [rawOptions] Optional workspace configuration.
 * @returns {UiSplitWorkspaceState}
 */
export function createSplitWorkspace(initialLocation, rawOptions = null) {
    const options = normalizeWorkspaceOptions(rawOptions);
    const defaultLocation = normalizeLocation(
        initialLocation,
        options.defaultTitle,
        options.cloneLocationData
    );
    /** @type {UiSplitWorkspaceState} */
    const workspace = {
        defaultLocation,
        focusedPaneId: "left",
        nextTabNumber: 1,
        panes: {
            left: { activeTabId: null, tabs: [] },
            right: { activeTabId: null, tabs: [] },
        },
        split: false,
        tabIdPrefix: options.tabIdPrefix,
    };
    WORKSPACE_OPTIONS.set(workspace, options);
    const initialTab = createWorkspaceTab(workspace, defaultLocation, options);
    workspace.panes.left.tabs.push(initialTab);
    workspace.panes.left.activeTabId = initialTab.id;
    return workspace;
}

/**
 * Returns the active tab for `paneId`, or `null` when the pane is empty or invalid.
 * @param {UiSplitWorkspaceState | null | undefined} workspace Workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {UiWorkspaceTab | null}
 */
export function getActiveTab(workspace, paneId) {
    const pane = getPane(workspace, paneId);
    if (!pane || pane.tabs.length === 0) {
        return null;
    }
    const matched = pane.tabs.find((tab) => tab.id === pane.activeTabId);
    return matched ?? pane.tabs[0] ?? null;
}

/**
 * Reads the opaque per-history-entry state stored at the active tab's current history index.
 * @param {UiSplitWorkspaceState} workspace Workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {unknown}
 */
export function getHistoryState(workspace, paneId) {
    const tab = getActiveTab(workspace, paneId);
    if (!tab || !Array.isArray(tab.historyStates)) {
        return null;
    }
    return tab.historyStates[tab.historyIndex] ?? null;
}

/**
 * Returns the sibling pane identifier (`"left"` <-> `"right"`).
 * @param {ViewportPaneId} paneId Current pane identifier.
 * @returns {ViewportPaneId}
 */
export function getOppositePaneId(paneId) {
    return paneId === "left" ? "right" : "left";
}

/**
 * Returns the mutable pane tab container for `paneId`, or `null` when invalid or inactive.
 * @param {UiSplitWorkspaceState | null | undefined} workspace Workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {UiWorkspacePaneTabState | null}
 */
export function getPane(workspace, paneId) {
    if (!workspace || !VALID_PANE_IDS.has(paneId)) {
        return null;
    }
    if (paneId === "right" && !workspace.split) {
        return null;
    }
    return workspace.panes[paneId] ?? null;
}

/**
 * Steps one entry backward in the active tab history for `paneId`.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {boolean}
 */
export function goBack(workspace, paneId) {
    return stepTabHistory(workspace, paneId, -1, "back");
}

/**
 * Steps one entry forward in the active tab history for `paneId`.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {boolean}
 */
export function goForward(workspace, paneId) {
    return stepTabHistory(workspace, paneId, 1, "forward");
}

/**
 * Validates and hydrates a serialized `version: 1` split workspace snapshot.
 * Returns `null` when the payload is malformed or yields zero valid left-pane tabs.
 * @param {unknown} rawSnapshot Raw persisted snapshot.
 * @param {UiWorkspaceLocationInput} defaultLocation Fallback default location.
 * @param {(UiSplitWorkspaceOptions & {
 *   hydrateTabState?: (rawState: Record<string, unknown>, location: UiWorkspaceLocation) => Record<string, unknown>,
 *   reconcileLocation?: (location: UiWorkspaceLocation) => UiWorkspaceLocation | null,
 * }) | null} [rawOptions] Hydration options.
 * @returns {UiSplitWorkspaceState | null}
 */
export function hydrateSplitWorkspace(rawSnapshot, defaultLocation, rawOptions = null) {
    if (!isPlainObject(rawSnapshot) || rawSnapshot.version !== 1 || !isPlainObject(rawSnapshot.panes)) {
        return null;
    }
    const options = normalizeWorkspaceOptions(rawOptions);
    const hydrateTabState =
        typeof rawOptions?.hydrateTabState === "function" ? rawOptions.hydrateTabState : null;
    const reconcileLocation =
        typeof rawOptions?.reconcileLocation === "function" ? rawOptions.reconcileLocation : null;
    const normalizedDefault = normalizeLocation(
        defaultLocation,
        options.defaultTitle,
        options.cloneLocationData
    );
    const counter = { nextTabNumber: 1 };
    const leftPane = hydratePaneSnapshot(rawSnapshot.panes.left, counter, {
        hydrateTabState,
        options,
        reconcileLocation,
    });
    const wantsSplit = rawSnapshot.split === true;
    const rightPane = wantsSplit
        ? hydratePaneSnapshot(rawSnapshot.panes.right, counter, {
              hydrateTabState,
              options,
              reconcileLocation,
          })
        : null;
    const hasLeftTabs = Boolean(leftPane && leftPane.tabs.length > 0);
    const hasRightTabs = Boolean(wantsSplit && rightPane && rightPane.tabs.length > 0);
    if (!hasLeftTabs && !hasRightTabs) {
        return null;
    }
    const promotedRight = !hasLeftTabs && hasRightTabs;
    const isSplit = Boolean(hasLeftTabs && hasRightTabs);
    const resolvedLeftPane = promotedRight
        ? /** @type {UiWorkspacePaneTabState} */ (rightPane)
        : /** @type {UiWorkspacePaneTabState} */ (leftPane);
    const focusedPaneId =
        isSplit && rawSnapshot.focusedPaneId === "right" ? "right" : "left";
    /** @type {UiSplitWorkspaceState} */
    const workspace = {
        defaultLocation: normalizedDefault,
        focusedPaneId,
        nextTabNumber: counter.nextTabNumber,
        panes: {
            left: resolvedLeftPane,
            right: isSplit && rightPane ? rightPane : { activeTabId: null, tabs: [] },
        },
        split: isSplit,
        tabIdPrefix: options.tabIdPrefix,
    };
    WORKSPACE_OPTIONS.set(workspace, options);
    return workspace;
}

/**
 * Reorders a tab within a pane or moves a tab across panes, opening or collapsing split as needed.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {ShellTabMoveRequest} moveRequest Tab move descriptor.
 * @returns {{ moved: boolean, splitChanged: boolean }}
 */
export function moveTab(workspace, moveRequest) {
    if (!workspace || !moveRequest) {
        return { moved: false, splitChanged: false };
    }
    const { sourcePaneId, tabId, targetIndex, targetPaneId } = moveRequest;
    if (!VALID_PANE_IDS.has(sourcePaneId) || !VALID_PANE_IDS.has(targetPaneId)) {
        return { moved: false, splitChanged: false };
    }
    const sourcePane = getPane(workspace, sourcePaneId);
    if (!sourcePane) {
        return { moved: false, splitChanged: false };
    }
    const sourceIndex = sourcePane.tabs.findIndex((tab) => tab.id === tabId);
    if (sourceIndex < 0) {
        return { moved: false, splitChanged: false };
    }
    if (sourcePaneId === targetPaneId) {
        return reorderTabWithinPane(sourcePane, sourceIndex, targetIndex);
    }
    return moveTabAcrossPanes(workspace, sourcePaneId, targetPaneId, sourceIndex, targetIndex);
}

/**
 * Navigates the active tab in `paneId` to `nextLocation`, pushing or replacing history.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @param {UiWorkspaceLocationInput} nextLocation Destination location.
 * @param {{ replaceHistory?: boolean }} [navOptions] Navigation flags.
 * @returns {UiWorkspaceTab | null}
 */
export function navigateTab(workspace, paneId, nextLocation, navOptions = {}) {
    const tab = getActiveTab(workspace, paneId);
    if (!tab) {
        return null;
    }
    const options = resolveWorkspaceOptions(workspace);
    const normalized = normalizeLocation(nextLocation, options.defaultTitle, options.cloneLocationData);
    if (navOptions.replaceHistory) {
        tab.location = cloneLocation(normalized, options.cloneLocationData);
        tab.history[tab.historyIndex] = cloneLocation(normalized, options.cloneLocationData);
        tab.historyStates[tab.historyIndex] = null;
        options.onNavigateTab?.(tab, tab.location, "navigate");
        return tab;
    }
    if (options.isSameLocation(tab.location, normalized)) {
        tab.location = cloneLocation(normalized, options.cloneLocationData);
        tab.history[tab.historyIndex] = cloneLocation(normalized, options.cloneLocationData);
        return tab;
    }
    const retainedHistory = tab.history.slice(0, tab.historyIndex + 1);
    const retainedStates = tab.historyStates.slice(0, tab.historyIndex + 1);
    retainedHistory.push(cloneLocation(normalized, options.cloneLocationData));
    retainedStates.push(null);
    while (retainedHistory.length > options.maxHistoryEntries) {
        retainedHistory.shift();
        retainedStates.shift();
    }
    tab.history = retainedHistory;
    tab.historyStates = retainedStates;
    tab.historyIndex = retainedHistory.length - 1;
    tab.location = cloneLocation(normalized, options.cloneLocationData);
    options.onNavigateTab?.(tab, tab.location, "navigate");
    return tab;
}

/**
 * Opens split mode by initializing the right pane from `rightLocation` or cloning the active left tab.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {UiWorkspaceLocationInput | null} [rightLocation] Optional initial location for right pane.
 * @returns {boolean}
 */
export function openSplit(workspace, rightLocation = null) {
    if (!workspace || workspace.split) {
        return false;
    }
    const options = resolveWorkspaceOptions(workspace);
    const activeLeft = getActiveTab(workspace, "left");
    const targetLocation = rightLocation
        ? normalizeLocation(rightLocation, options.defaultTitle, options.cloneLocationData)
        : cloneLocation(activeLeft?.location ?? workspace.defaultLocation, options.cloneLocationData);
    const rightTab = createWorkspaceTab(workspace, targetLocation, options);
    if (!rightLocation && activeLeft) {
        rightTab.state = options.cloneTabState(activeLeft.state, rightTab.location);
    }
    workspace.split = true;
    workspace.panes.right = { activeTabId: rightTab.id, tabs: [rightTab] };
    workspace.focusedPaneId = "right";
    return true;
}

/**
 * Opens and activates a new tab inside `paneId`, bounded by `maxTabsPerPane`.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @param {UiWorkspaceLocationInput | null} [location] Optional initial location.
 * @returns {UiWorkspaceTab}
 */
export function openTab(workspace, paneId, location = null) {
    const pane = getPane(workspace, paneId) ?? workspace.panes.left;
    const resolvedPaneId = pane === workspace.panes.right ? "right" : "left";
    const options = resolveWorkspaceOptions(workspace);
    const activeTab = getActiveTab(workspace, resolvedPaneId);
    const targetLocation = location
        ? normalizeLocation(location, options.defaultTitle, options.cloneLocationData)
        : cloneLocation(activeTab?.location ?? workspace.defaultLocation, options.cloneLocationData);
    if (pane.tabs.length >= options.maxTabsPerPane && activeTab) {
        pane.activeTabId = activeTab.id;
        workspace.focusedPaneId = resolvedPaneId;
        navigateTab(workspace, resolvedPaneId, targetLocation);
        return activeTab;
    }
    const created = createWorkspaceTab(workspace, targetLocation, options);
    pane.tabs.push(created);
    pane.activeTabId = created.id;
    workspace.focusedPaneId = resolvedPaneId;
    return created;
}

/**
 * Serializes `workspace` into a clean JSON-safe `version: 1` snapshot.
 * @param {UiSplitWorkspaceState} workspace Workspace state.
 * @param {{
 *   serializeLocationData?: (data: Record<string, unknown>, location: UiWorkspaceLocation) => Record<string, unknown>,
 *   serializeTabState?: (state: Record<string, unknown>, location: UiWorkspaceLocation) => Record<string, unknown>,
 * } | null} [serializeOptions] Optional serializers for location data and per-tab state.
 * @returns {UiSerializedSplitWorkspace}
 */
export function serializeSplitWorkspace(workspace, serializeOptions = null) {
    const serializeLocationData =
        typeof serializeOptions?.serializeLocationData === "function"
            ? serializeOptions.serializeLocationData
            : null;
    const serializeTabState =
        typeof serializeOptions?.serializeTabState === "function"
            ? serializeOptions.serializeTabState
            : null;
    return {
        focusedPaneId: workspace.split && workspace.focusedPaneId === "right" ? "right" : "left",
        panes: {
            left: serializePane(workspace.panes.left, serializeLocationData, serializeTabState),
            right: workspace.split
                ? serializePane(workspace.panes.right, serializeLocationData, serializeTabState)
                : { activeTabIndex: 0, tabs: [] },
        },
        split: Boolean(workspace.split),
        version: 1,
    };
}

/**
 * Stores opaque per-history-entry state at the active tab's current history index.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @param {unknown} nextState Value to associate with the active history slot.
 */
export function setHistoryState(workspace, paneId, nextState) {
    const tab = getActiveTab(workspace, paneId);
    if (!tab) {
        return;
    }
    if (!Array.isArray(tab.historyStates)) {
        tab.historyStates = new Array(tab.history.length).fill(null);
    }
    tab.historyStates[tab.historyIndex] = nextState;
}

/**
 * Clones a normalized `UiWorkspaceLocation` without aliasing `data`.
 * @param {UiWorkspaceLocation} location Source location.
 * @param {(data: Record<string, unknown>) => Record<string, unknown>} cloneData Location data cloner.
 * @returns {UiWorkspaceLocation}
 */
function cloneLocation(location, cloneData) {
    return {
        data: location.data ? cloneData(location.data) : null,
        icon: location.icon,
        key: location.key,
        kind: location.kind,
        title: location.title,
        tooltip: location.tooltip,
    };
}

/**
 * Shallow-clones a plain record while rejecting prototype-polluting keys.
 * @param {Record<string, unknown>} source Source record.
 * @returns {Record<string, unknown>}
 */
function cloneSafeRecord(source) {
    /** @type {Record<string, unknown>} */
    const result = {};
    for (const [key, value] of Object.entries(source)) {
        if (!FORBIDDEN_KEYS.has(key)) {
            result[key] = value;
        }
    }
    return result;
}

/**
 * Allocates a new `UiWorkspaceTab` with a monotonic identifier and single-entry history.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {UiWorkspaceLocation} location Initial normalized location.
 * @param {ResolvedWorkspaceOptions} options Resolved workspace options.
 * @returns {UiWorkspaceTab}
 */
function createWorkspaceTab(workspace, location, options) {
    const tabId = `${workspace.tabIdPrefix}-${workspace.nextTabNumber}`;
    workspace.nextTabNumber += 1;
    const cloned = cloneLocation(location, options.cloneLocationData);
    return {
        history: [cloneLocation(cloned, options.cloneLocationData)],
        historyIndex: 0,
        historyStates: [null],
        id: tabId,
        location: cloned,
        state: options.createTabState(cloned),
    };
}

/**
 * Hydrates a single serialized pane snapshot into a bounded `UiWorkspacePaneTabState`.
 * @param {unknown} rawPane Raw serialized pane record.
 * @param {{ nextTabNumber: number }} counter Monotonic tab ID counter.
 * @param {{
 *   hydrateTabState: ((rawState: Record<string, unknown>, location: UiWorkspaceLocation) => Record<string, unknown>) | null,
 *   options: ResolvedWorkspaceOptions,
 *   reconcileLocation: ((location: UiWorkspaceLocation) => UiWorkspaceLocation | null) | null,
 * }} helpers Hydration helpers.
 * @returns {UiWorkspacePaneTabState | null}
 */
function hydratePaneSnapshot(rawPane, counter, helpers) {
    if (!isPlainObject(rawPane) || !Array.isArray(rawPane.tabs)) {
        return null;
    }
    const { options } = helpers;
    /** @type {Array<UiWorkspaceTab>} */
    const tabs = [];
    for (const rawTab of rawPane.tabs) {
        if (tabs.length >= options.maxTabsPerPane) {
            break;
        }
        const hydratedTab = hydrateTabSnapshot(rawTab, counter, helpers);
        if (hydratedTab) {
            tabs.push(hydratedTab);
        }
    }
    if (tabs.length === 0) {
        return { activeTabId: null, tabs: [] };
    }
    const rawIndex = typeof rawPane.activeTabIndex === "number" && Number.isInteger(rawPane.activeTabIndex)
        ? rawPane.activeTabIndex
        : 0;
    const clampedIndex = Math.max(0, Math.min(tabs.length - 1, rawIndex));
    return {
        activeTabId: tabs[clampedIndex].id,
        tabs,
    };
}

/**
 * Hydrates one serialized tab snapshot, reconciling history entries and active location.
 * @param {unknown} rawTab Raw serialized tab record.
 * @param {{ nextTabNumber: number }} counter Monotonic tab ID counter.
 * @param {{
 *   hydrateTabState: ((rawState: Record<string, unknown>, location: UiWorkspaceLocation) => Record<string, unknown>) | null,
 *   options: ResolvedWorkspaceOptions,
 *   reconcileLocation: ((location: UiWorkspaceLocation) => UiWorkspaceLocation | null) | null,
 * }} helpers Hydration helpers.
 * @returns {UiWorkspaceTab | null}
 */
function hydrateTabSnapshot(rawTab, counter, helpers) {
    if (!isPlainObject(rawTab) || !isPlainObject(rawTab.location)) {
        return null;
    }
    const { hydrateTabState, options, reconcileLocation } = helpers;
    const activeCandidate = reconcileSingleLocation(rawTab.location, options, reconcileLocation);
    if (!activeCandidate) {
        return null;
    }
    const rawHistory = Array.isArray(rawTab.history) ? rawTab.history : [rawTab.location];
    const rawIndex = typeof rawTab.historyIndex === "number" && Number.isInteger(rawTab.historyIndex)
        ? rawTab.historyIndex
        : rawHistory.length - 1;
    const historyResult = reconcileTabHistory(rawHistory, rawIndex, activeCandidate, options, reconcileLocation);
    const tabId = `${options.tabIdPrefix}-${counter.nextTabNumber}`;
    counter.nextTabNumber += 1;
    const rawState = isPlainObject(rawTab.state) ? cloneSafeRecord(rawTab.state) : {};
    const state = hydrateTabState ? hydrateTabState(rawState, historyResult.location) : options.createTabState(historyResult.location);
    return {
        history: historyResult.history,
        historyIndex: historyResult.historyIndex,
        historyStates: new Array(historyResult.history.length).fill(null),
        id: tabId,
        location: historyResult.location,
        state,
    };
}

/**
 * Returns true when `value` is a non-null, non-array object.
 * @param {unknown} value Candidate value.
 * @returns {value is Record<string, any>}
 */
function isPlainObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Moves a tab across panes, opening split when moving into an inactive right pane
 * or collapsing split when emptying the source pane.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} sourcePaneId Source pane identifier.
 * @param {ViewportPaneId} targetPaneId Destination pane identifier.
 * @param {number} sourceIndex Tab index in source pane.
 * @param {number} targetIndex Target insertion index in destination pane.
 * @returns {{ moved: boolean, splitChanged: boolean }}
 */
function moveTabAcrossPanes(workspace, sourcePaneId, targetPaneId, sourceIndex, targetIndex) {
    const sourcePane = workspace.panes[sourcePaneId];
    const options = resolveWorkspaceOptions(workspace);
    if (!workspace.split) {
        if (targetPaneId !== "right" || sourcePane.tabs.length <= 1) {
            return { moved: false, splitChanged: false };
        }
        const [movedTab] = sourcePane.tabs.splice(sourceIndex, 1);
        if (sourcePane.activeTabId === movedTab.id) {
            sourcePane.activeTabId = sourcePane.tabs[Math.min(sourceIndex, sourcePane.tabs.length - 1)]?.id ?? null;
        }
        workspace.split = true;
        workspace.panes.right = { activeTabId: movedTab.id, tabs: [movedTab] };
        workspace.focusedPaneId = "right";
        return { moved: true, splitChanged: true };
    }
    const targetPane = workspace.panes[targetPaneId];
    if (targetPane.tabs.length >= options.maxTabsPerPane) {
        return { moved: false, splitChanged: false };
    }
    const [movedTab] = sourcePane.tabs.splice(sourceIndex, 1);
    const clampedTarget = Math.max(0, Math.min(targetPane.tabs.length, Math.trunc(targetIndex)));
    targetPane.tabs.splice(clampedTarget, 0, movedTab);
    targetPane.activeTabId = movedTab.id;
    if (sourcePane.tabs.length === 0) {
        closeSplit(workspace, targetPaneId);
        return { moved: true, splitChanged: true };
    }
    if (sourcePane.activeTabId === movedTab.id) {
        sourcePane.activeTabId = sourcePane.tabs[Math.min(sourceIndex, sourcePane.tabs.length - 1)]?.id ?? null;
    }
    workspace.focusedPaneId = targetPaneId;
    return { moved: true, splitChanged: false };
}

/**
 * Normalizes a raw `UiWorkspaceLocationInput` into a monomorphic `UiWorkspaceLocation`.
 * @param {UiWorkspaceLocationInput | Record<string, any>} rawLocation Raw location input.
 * @param {string} defaultTitle Fallback title when omitted.
 * @param {(data: Record<string, unknown>) => Record<string, unknown>} cloneData Data cloner.
 * @returns {UiWorkspaceLocation}
 */
function normalizeLocation(rawLocation, defaultTitle, cloneData) {
    const kind = typeof rawLocation?.kind === "string" && rawLocation.kind.length > 0
        ? rawLocation.kind
        : "directory";
    const key = typeof rawLocation?.key === "string" ? rawLocation.key : "";
    const title = typeof rawLocation?.title === "string" && rawLocation.title.length > 0
        ? rawLocation.title
        : defaultTitle;
    const tooltip = typeof rawLocation?.tooltip === "string" ? rawLocation.tooltip : title;
    const icon = typeof rawLocation?.icon === "string" && rawLocation.icon.length > 0
        ? rawLocation.icon
        : null;
    const data = isPlainObject(rawLocation?.data) ? cloneData(rawLocation.data) : null;
    return { data, icon, key, kind, title, tooltip };
}

/**
 * Normalizes caller options into complete defaults for a workspace instance.
 * @param {UiSplitWorkspaceOptions | null | undefined} rawOptions Optional caller config.
 * @returns {ResolvedWorkspaceOptions}
 */
function normalizeWorkspaceOptions(rawOptions) {
    const cloneLocationData =
        typeof rawOptions?.cloneLocationData === "function"
            ? rawOptions.cloneLocationData
            : cloneSafeRecord;
    const createTabState =
        typeof rawOptions?.createTabState === "function"
            ? rawOptions.createTabState
            : () => ({});
    const cloneTabState =
        typeof rawOptions?.cloneTabState === "function"
            ? rawOptions.cloneTabState
            : (state) => (isPlainObject(state) ? cloneSafeRecord(state) : {});
    const isSameLocation =
        typeof rawOptions?.isSameLocation === "function"
            ? rawOptions.isSameLocation
            : (first, second) => first.kind === second.kind && first.key === second.key;
    const maxHistoryEntries =
        typeof rawOptions?.maxHistoryEntries === "number" &&
        Number.isInteger(rawOptions.maxHistoryEntries) &&
        rawOptions.maxHistoryEntries > 0
            ? rawOptions.maxHistoryEntries
            : DEFAULT_MAX_HISTORY;
    const maxTabsPerPane =
        typeof rawOptions?.maxTabsPerPane === "number" &&
        Number.isInteger(rawOptions.maxTabsPerPane) &&
        rawOptions.maxTabsPerPane > 0
            ? rawOptions.maxTabsPerPane
            : DEFAULT_MAX_TABS_PER_PANE;
    const defaultTitle =
        typeof rawOptions?.defaultTitle === "string" && rawOptions.defaultTitle.length > 0
            ? rawOptions.defaultTitle
            : DEFAULT_TITLE;
    const tabIdPrefix =
        typeof rawOptions?.tabIdPrefix === "string" && rawOptions.tabIdPrefix.length > 0
            ? rawOptions.tabIdPrefix
            : DEFAULT_TAB_PREFIX;
    const onNavigateTab =
        typeof rawOptions?.onNavigateTab === "function" ? rawOptions.onNavigateTab : null;
    return {
        cloneLocationData,
        cloneTabState,
        createTabState,
        defaultTitle,
        isSameLocation,
        maxHistoryEntries,
        maxTabsPerPane,
        onNavigateTab,
        tabIdPrefix,
    };
}

/**
 * Normalizes and optionally reconciles one serialized location candidate.
 * @param {unknown} rawLocation Serialized location candidate.
 * @param {ResolvedWorkspaceOptions} options Workspace options.
 * @param {((location: UiWorkspaceLocation) => UiWorkspaceLocation | null) | null} reconcileLocation Optional reconciler.
 * @returns {UiWorkspaceLocation | null}
 */
function reconcileSingleLocation(rawLocation, options, reconcileLocation) {
    if (!isPlainObject(rawLocation) || typeof rawLocation.key !== "string") {
        return null;
    }
    const normalized = normalizeLocation(rawLocation, options.defaultTitle, options.cloneLocationData);
    if (!reconcileLocation) {
        return normalized;
    }
    const reconciled = reconcileLocation(normalized);
    if (!reconciled) {
        return null;
    }
    return normalizeLocation(reconciled, options.defaultTitle, options.cloneLocationData);
}

/**
 * Reconciles a tab's serialized history stack, deduplicating adjacent matches and clamping `historyIndex`.
 * @param {Array<unknown>} rawHistory Raw serialized history array.
 * @param {number} rawIndex Serialized active history index.
 * @param {UiWorkspaceLocation} activeLocation Reconciled active location.
 * @param {ResolvedWorkspaceOptions} options Workspace options.
 * @param {((location: UiWorkspaceLocation) => UiWorkspaceLocation | null) | null} reconcileLocation Optional reconciler.
 * @returns {{ history: Array<UiWorkspaceLocation>, historyIndex: number, location: UiWorkspaceLocation }}
 */
function reconcileTabHistory(rawHistory, rawIndex, activeLocation, options, reconcileLocation) {
    /** @type {Array<UiWorkspaceLocation>} */
    const history = [];
    let resolvedIndex = -1;
    const limit = Math.min(rawHistory.length, options.maxHistoryEntries);
    for (let index = 0; index < limit; index += 1) {
        const reconciled = reconcileSingleLocation(rawHistory[index], options, reconcileLocation);
        if (!reconciled) {
            continue;
        }
        const previous = history[history.length - 1];
        if (!previous || !options.isSameLocation(previous, reconciled)) {
            history.push(reconciled);
        }
        if (index <= rawIndex) {
            resolvedIndex = history.length - 1;
        }
    }
    if (history.length === 0) {
        const cloned = cloneLocation(activeLocation, options.cloneLocationData);
        return { history: [cloned], historyIndex: 0, location: cloneLocation(cloned, options.cloneLocationData) };
    }
    const clampedIndex = Math.max(0, Math.min(history.length - 1, resolvedIndex < 0 ? history.length - 1 : resolvedIndex));
    if (!options.isSameLocation(history[clampedIndex], activeLocation)) {
        history[clampedIndex] = cloneLocation(activeLocation, options.cloneLocationData);
    }
    return {
        history,
        historyIndex: clampedIndex,
        location: cloneLocation(history[clampedIndex], options.cloneLocationData),
    };
}

/**
 * Reorders one tab inside its current pane without modifying split state.
 * @param {UiWorkspacePaneTabState} pane Mutable pane state.
 * @param {number} sourceIndex Current index.
 * @param {number} targetIndex Desired insertion index.
 * @returns {{ moved: boolean, splitChanged: boolean }}
 */
function reorderTabWithinPane(pane, sourceIndex, targetIndex) {
    const clampedTarget = Math.max(0, Math.min(pane.tabs.length - 1, Math.trunc(targetIndex)));
    if (clampedTarget === sourceIndex) {
        return { moved: false, splitChanged: false };
    }
    const [tab] = pane.tabs.splice(sourceIndex, 1);
    pane.tabs.splice(clampedTarget, 0, tab);
    return { moved: true, splitChanged: false };
}

/**
 * Resolves the stored option table for `workspace`, returning normalized defaults if absent.
 * @param {UiSplitWorkspaceState} workspace Workspace state.
 * @returns {ResolvedWorkspaceOptions}
 */
function resolveWorkspaceOptions(workspace) {
    return WORKSPACE_OPTIONS.get(workspace) ?? normalizeWorkspaceOptions({ tabIdPrefix: workspace?.tabIdPrefix });
}

/**
 * Serializes one pane's tabs and active tab index into a JSON-safe snapshot.
 * @param {UiWorkspacePaneTabState} pane Source pane.
 * @param {((data: Record<string, unknown>, location: UiWorkspaceLocation) => Record<string, unknown>) | null} serializeLocationData Optional data serializer.
 * @param {((state: Record<string, unknown>, location: UiWorkspaceLocation) => Record<string, unknown>) | null} serializeTabState Optional tab-state serializer.
 * @returns {{ activeTabIndex: number, tabs: Array<UiSerializedWorkspaceTab> }}
 */
function serializePane(pane, serializeLocationData, serializeTabState) {
    const mapLocation = (loc) => ({
        data: loc.data
            ? serializeLocationData
                ? serializeLocationData(loc.data, loc)
                : cloneSafeRecord(loc.data)
            : null,
        icon: loc.icon,
        key: loc.key,
        kind: loc.kind,
        title: loc.title,
        tooltip: loc.tooltip,
    });
    const tabs = pane.tabs.map((tab) => ({
        history: tab.history.map(mapLocation),
        historyIndex: tab.historyIndex,
        location: mapLocation(tab.location),
        state: serializeTabState
            ? serializeTabState(tab.state, tab.location)
            : cloneSafeRecord(tab.state),
    }));
    const rawActiveIndex = pane.tabs.findIndex((tab) => tab.id === pane.activeTabId);
    return {
        activeTabIndex: rawActiveIndex >= 0 ? rawActiveIndex : 0,
        tabs,
    };
}

/**
 * Steps the active tab history index by `delta` (`-1` or `+1`) and notifies `onNavigateTab`.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @param {-1 | 1} delta History step direction.
 * @param {"back" | "forward"} reason Navigation reason.
 * @returns {boolean}
 */
function stepTabHistory(workspace, paneId, delta, reason) {
    const tab = getActiveTab(workspace, paneId);
    if (!tab) {
        return false;
    }
    const nextIndex = tab.historyIndex + delta;
    if (nextIndex < 0 || nextIndex >= tab.history.length) {
        return false;
    }
    const options = resolveWorkspaceOptions(workspace);
    tab.historyIndex = nextIndex;
    tab.location = cloneLocation(tab.history[nextIndex], options.cloneLocationData);
    options.onNavigateTab?.(tab, tab.location, reason);
    return true;
}

/**
 * @typedef {{
 *   cloneLocationData: (data: Record<string, unknown>) => Record<string, unknown>,
 *   cloneTabState: (state: Record<string, unknown>, location: UiWorkspaceLocation) => Record<string, unknown>,
 *   createTabState: (location: UiWorkspaceLocation) => Record<string, unknown>,
 *   defaultTitle: string,
 *   isSameLocation: (first: UiWorkspaceLocation, second: UiWorkspaceLocation) => boolean,
 *   maxHistoryEntries: number,
 *   maxTabsPerPane: number,
 *   onNavigateTab: ((tab: UiWorkspaceTab, location: UiWorkspaceLocation, reason: "back" | "forward" | "navigate" | "reuse") => void) | null,
 *   tabIdPrefix: string,
 * }} ResolvedWorkspaceOptions
 */
