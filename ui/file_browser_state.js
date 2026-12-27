// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Monomorphic runtime state constructors, `O(1)` visible-row indexing and selection lookups,
 * tab navigation snapshots/rollback, cache trimming, and focus-path resolution for `stratomicon-files`.
 */

import {
    cloneExplorerTabState,
    createExplorerLocation,
    createExplorerTabState,
    getExplorerTabState,
    getLocationPath,
    normalizeConfigOptions,
    normalizeViewMode,
    resolveImmediateChildPath,
    resolveVaultRelativePathFromSystemPath,
} from "./file_browser_model.js";
import { createSplitWorkspace, getActiveTab } from "./file_browser_workspace.js";

/**
 * Clears pending per-pane filesystem-watch and search debounce timers on `paneState`.
 * @param {PaneRuntimeState} paneState Mutable pane runtime state.
 */
export function clearPaneTimers(paneState) {
    if (paneState.fsRefreshTimerId !== null) {
        clearTimeout(paneState.fsRefreshTimerId);
        paneState.fsRefreshTimerId = null;
    }
    if (paneState.searchTimerId !== null) {
        clearTimeout(paneState.searchTimerId);
        paneState.searchTimerId = null;
    }
}

/**
 * Clears queued refresh, session-save, memory-trim, and per-pane watcher/search timers stored on `state`.
 * @param {ExplorerRuntimeState} state Mutable explorer state.
 */
export function clearRefreshTimer(state) {
    if (state.refreshTimerId !== null) {
        clearTimeout(state.refreshTimerId);
        state.refreshTimerId = null;
    }
    if (state.sessionSaveTimerId !== null) {
        clearTimeout(state.sessionSaveTimerId);
        state.sessionSaveTimerId = null;
    }
    if (state.trimMemoryTimerId !== null) {
        clearTimeout(state.trimMemoryTimerId);
        state.trimMemoryTimerId = null;
    }
    if (state.statusMessageTimerId !== null) {
        clearTimeout(state.statusMessageTimerId);
        state.statusMessageTimerId = null;
    }
    clearPaneTimers(state.panes.left);
    clearPaneTimers(state.panes.right);
}

/**
 * Creates a clean copy of the domain `data` bag attached to a `UiWorkspaceLocation`.
 * @param {Record<string, unknown>} data Source location data bag.
 * @returns {Record<string, unknown>}
 */
export function cloneExplorerLocationData(data) {
    return { path: typeof data?.path === "string" ? data.path : "" };
}

/**
 * Clones a `UiWorkspaceLocation` including its `data` bag for navigation rollback snapshots.
 * @param {UiWorkspaceLocation} location Source location.
 * @returns {UiWorkspaceLocation}
 */
export function cloneLocationSnapshot(location) {
    return {
        ...location,
        data: location.data ? cloneExplorerLocationData(location.data) : null,
    };
}

/**
 * Returns the canonical `UiSplitWorkspaceOptions` shared by workspace creation, hydration, and reset.
 * @returns {UiSplitWorkspaceOptions}
 */
export function createExplorerWorkspaceOptions() {
    return {
        cloneLocationData: cloneExplorerLocationData,
        cloneTabState: (tabState) => cloneExplorerTabState(tabState),
        createTabState: () => createExplorerTabState(),
        defaultTitle: "Files",
        onNavigateTab: resetExplorerTabOnNavigate,
        tabIdPrefix: "sf-tab",
    };
}

/**
 * Creates the monomorphic root state object for one plugin activation lifecycle.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @returns {ExplorerRuntimeState}
 */
export function createInitialExplorerState(ui) {
    return {
        activeVaultEpoch: null,
        activeVaultPath: null,
        capabilities: {
            canChmod: false,
            canCompress: false,
            canCopy: false,
            canDeleteNonNom: false,
            canMoveFolder: false,
            canOpenExternally: false,
            canOpenSystemFile: false,
            canOpenTerminal: false,
            canOpenVaultFile: false,
            canOpenWith: false,
            canRecents: true,
            canReveal: false,
            canTrash: false,
            canWatch: false,
            canWrite: false,
            homeLabel: "Vault",
            homePath: "",
            mode: "vault",
            pathSeparator: "/",
            platform: "linux",
        },
        clipboard: { entries: [], mode: "copy" },
        config: normalizeConfigOptions({}),
        configEpoch: 0,
        dirtyWhileInactive: false,
        entryMenuEpoch: 0,
        hasHostSessionState: false,
        historyEpoch: 0,
        isHostSessionStateEnabled: () => false,
        leftFooterRefs: null,
        leftRefs: null,
        mountCleanups: new Set(),
        panes: {
            left: createPaneRuntimeState(ui),
            right: createPaneRuntimeState(ui),
        },
        places: [],
        placesEpoch: 0,
        redoStack: [],
        refreshTimerId: null,
        restoringSession: false,
        rightInspectorRefs: null,
        sessionRestoreApplied: false,
        sessionRestoreEpoch: 0,
        sessionSaveTimerId: null,
        settingsRefs: null,
        splitRatio: 0.5,
        startSplitApplied: false,
        statusMessage: null,
        statusMessageTimerId: null,
        statusNode: null,
        statusUndoHandler: null,
        trimMemoryTimerId: null,
        ui,
        undoStack: [],
        windowMounted: false,
        windowShell: null,
        windowSurfaceRefs: null,
        workspace: createSplitWorkspace(
            createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault"),
            createExplorerWorkspaceOptions()
        ),
    };
}

/**
 * Creates the monomorphic per-pane runtime state.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @returns {PaneRuntimeState}
 */
export function createPaneRuntimeState(ui) {
    return {
        activeSearchJobId: null,
        addressCompletion: createAddressCompletionState(),
        editingAddress: false,
        entries: [],
        expandedChildren: new Map(),
        fsRefreshTimerId: null,
        openWithApps: [],
        openWithAppsEpoch: 0,
        openWithAppsPath: null,
        pendingFocusPath: null,
        refs: null,
        refreshEpoch: 0,
        searchTimerId: null,
        selectedOpenWithAppId: null,
        selection: ui.selection.createSelectionState(),
        truncated: false,
        visibleEntryByPath: new Map(),
        visibleRowIds: [],
        visibleRows: [],
        visibleRowsIndexSource: null,
        watchId: null,
        watchedPath: null,
    };
}

/**
 * Resolves a visible entry by `entryPath` in `O(1)` when the pane index is current, falling back to a linear scan.
 * @param {PaneRuntimeState | null | undefined} paneState Pane runtime state.
 * @param {string | null | undefined} entryPath Entry path identifier.
 * @returns {import("./fs_adapter.js").ExplorerEntry | null}
 */
export function findVisibleEntry(paneState, entryPath) {
    if (!paneState || typeof entryPath !== "string" || entryPath.length === 0) {
        return null;
    }
    if (isVisibleRowIndexCurrent(paneState)) {
        return paneState.visibleEntryByPath.get(entryPath) ?? null;
    }
    for (const row of paneState.visibleRows) {
        if (row.entry.path === entryPath) {
            return row.entry;
        }
    }
    return null;
}

/**
 * Returns the currently selected entries for `paneId` in visible row order (`O(1)` for single selection).
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {Array<import("./fs_adapter.js").ExplorerEntry>}
 */
export function getSelectedEntries(state, paneId) {
    const paneState = state.panes[paneId];
    if (!paneState || paneState.selection.selectedIds.size === 0) {
        return [];
    }
    if (paneState.selection.selectedIds.size === 1) {
        const onlyPath = paneState.selection.selectedIds.values().next().value;
        const entry = typeof onlyPath === "string" ? findVisibleEntry(paneState, onlyPath) : null;
        return entry ? [entry] : [];
    }
    /** @type {Array<import("./fs_adapter.js").ExplorerEntry>} */
    const selected = [];
    for (const row of paneState.visibleRows) {
        if (paneState.selection.selectedIds.has(row.entry.path)) {
            selected.push(row.entry);
        }
    }
    return selected;
}

/**
 * Returns the ordered visible entry path list in `O(1)` when indexed, falling back to mapping `visibleRows`.
 * @param {PaneRuntimeState} paneState Pane runtime state.
 * @returns {ReadonlyArray<string>}
 */
export function getVisibleRowIds(paneState) {
    if (isVisibleRowIndexCurrent(paneState)) {
        return paneState.visibleRowIds;
    }
    return paneState.visibleRows.map((row) => row.entry.path);
}

/**
 * Stores `rows` on `paneState` and builds its `O(1)` `visibleEntryByPath` map and `visibleRowIds` array in one pass.
 * @param {PaneRuntimeState} paneState Mutable pane runtime state.
 * @param {Array<import("./file_browser_pane_view.js").VisiblePaneRow>} rows Rebuilt visible rows.
 * @returns {Array<string>}
 */
export function indexVisibleRows(paneState, rows) {
    /** @type {Array<string>} */
    const rowIds = new Array(rows.length);
    /** @type {Map<string, import("./fs_adapter.js").ExplorerEntry>} */
    const entryByPath = new Map();
    for (let index = 0; index < rows.length; index += 1) {
        const entry = rows[index].entry;
        rowIds[index] = entry.path;
        entryByPath.set(entry.path, entry);
    }
    paneState.visibleRows = rows;
    paneState.visibleRowIds = rowIds;
    paneState.visibleEntryByPath = entryByPath;
    paneState.visibleRowsIndexSource = rows;
    return rowIds;
}

/**
 * Clears address-bar tab-completion candidates and bumps the completion epoch for `paneState`.
 * @param {PaneRuntimeState} paneState Mutable pane runtime state.
 */
export function resetAddressCompletionState(paneState) {
    paneState.addressCompletion.epoch += 1;
    paneState.addressCompletion.candidates = [];
    paneState.addressCompletion.index = -1;
    paneState.addressCompletion.seedInput = null;
}

/**
 * Resets transient explorer tab state when `file_browser_workspace` navigates, steps history, or reuses a tab.
 * @param {UiWorkspaceTab} tab Mutated workspace tab.
 * @param {UiWorkspaceLocation} _location Target location.
 * @param {"back" | "forward" | "navigate" | "reuse"} reason Navigation reason.
 */
export function resetExplorerTabOnNavigate(tab, _location, reason) {
    const tabState = getExplorerTabState(tab);
    tabState.searchQuery = "";
    tabState.searchOpen = false;
    tabState.expandedDirs.clear();
    if (reason === "reuse") {
        tabState.viewMode = null;
    }
}

/**
 * Clears mutable directory/selection/app caches on one pane while bumping async epochs.
 * @param {PaneRuntimeState} paneState Mutable pane runtime state.
 * @param {StratomiconUiSelectionApi["clearSelection"]} clearSelection Host selection helper.
 */
export function resetPaneRuntimeState(paneState, clearSelection) {
    clearPaneTimers(paneState);
    paneState.refreshEpoch += 1;
    paneState.openWithAppsEpoch += 1;
    paneState.editingAddress = false;
    paneState.entries = [];
    paneState.visibleRows = [];
    paneState.visibleRowIds = [];
    paneState.visibleEntryByPath.clear();
    paneState.visibleRowsIndexSource = paneState.visibleRows;
    paneState.expandedChildren.clear();
    paneState.openWithApps = [];
    paneState.openWithAppsPath = null;
    paneState.pendingFocusPath = null;
    paneState.selectedOpenWithAppId = null;
    paneState.truncated = false;
    resetAddressCompletionState(paneState);
    clearSelection(paneState.selection);
}

/**
 * Returns the active cursor path, or the first selected entry path when no cursor is set.
 * @param {UiSelectionState} selection Pane selection state.
 * @returns {string | null}
 */
export function resolveCurrentFocusPath(selection) {
    if (selection.cursorId !== null) {
        return selection.cursorId;
    }
    for (const id of selection.selectedIds) {
        return id;
    }
    return null;
}

/**
 * Resolves the effective view mode for `paneId` (per-tab override or persisted default).
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {"columns" | "grid" | "list"}
 */
export function resolvePaneViewMode(state, paneId) {
    const tab = getActiveTab(state.workspace, paneId);
    const tabViewMode = tab ? getExplorerTabState(tab).viewMode : null;
    return tabViewMode ? normalizeViewMode(tabViewMode) : normalizeViewMode(state.config?.viewMode);
}

/**
 * Determines which entry should receive focus when navigating from `previousLocation` to `targetLocation`.
 * @param {UiWorkspaceLocation | null} previousLocation Departed location.
 * @param {UiWorkspaceLocation | null} targetLocation Destination location.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active filesystem capabilities.
 * @param {string | null} fallbackFocusPath Remembered history focus path when not leaving a child folder.
 * @returns {string | null}
 */
export function resolveReturnFocusPath(previousLocation, targetLocation, capabilities, fallbackFocusPath) {
    if (previousLocation?.kind === "directory" && targetLocation?.kind === "directory") {
        const childPath = resolveImmediateChildPath(
            getLocationPath(previousLocation),
            getLocationPath(targetLocation),
            capabilities.mode,
            capabilities.pathSeparator
        );
        if (childPath !== null) {
            return childPath;
        }
    }
    return fallbackFocusPath;
}

/**
 * Restores a previously captured tab and selection snapshot after a failed directory fetch.
 * @param {UiWorkspaceTab | null} tab Target tab.
 * @param {PaneRuntimeState} paneState Target pane state.
 * @param {NavigationSnapshot | null} snapshot Captured pre-navigation snapshot.
 */
export function restoreTabAndSelection(tab, paneState, snapshot) {
    if (!tab || !snapshot) {
        return;
    }
    tab.location = cloneLocationSnapshot(snapshot.location);
    tab.history = snapshot.history.map(cloneLocationSnapshot);
    tab.historyIndex = snapshot.historyIndex;
    tab.historyStates = [...snapshot.historyStates];
    tab.state = cloneExplorerTabState(snapshot.tabState);
    paneState.pendingFocusPath = null;
    paneState.selection.selectedIds = new Set(snapshot.selectedIds);
    paneState.selection.anchorId = snapshot.anchorId;
    paneState.selection.cursorId = snapshot.cursorId;
}

/**
 * Captures a lightweight snapshot of tab history and pane selection for navigation rollback.
 * @param {UiWorkspaceTab | null} tab Active tab.
 * @param {PaneRuntimeState} paneState Active pane state.
 * @returns {NavigationSnapshot | null}
 */
export function snapshotTabAndSelection(tab, paneState) {
    if (!tab) {
        return null;
    }
    return {
        anchorId: paneState.selection.anchorId,
        cursorId: paneState.selection.cursorId,
        history: tab.history.map(cloneLocationSnapshot),
        historyIndex: tab.historyIndex,
        historyStates: [...tab.historyStates],
        location: cloneLocationSnapshot(tab.location),
        selectedIds: new Set(paneState.selection.selectedIds),
        tabState: cloneExplorerTabState(getExplorerTabState(tab)),
    };
}

/**
 * Snapshots workspace split flags and pane tab lists before attempting a tab move.
 * @param {UiSplitWorkspaceState} workspace Workspace state.
 * @returns {WorkspaceMoveSnapshot}
 */
export function snapshotWorkspaceForMove(workspace) {
    return {
        focusedPaneId: workspace.focusedPaneId,
        leftActiveTabId: workspace.panes.left.activeTabId,
        leftTabs: [...workspace.panes.left.tabs],
        rightActiveTabId: workspace.panes.right.activeTabId,
        rightTabs: [...workspace.panes.right.tabs],
        split: workspace.split,
    };
}

/**
 * Trims transient pane caches on idle or viewport hide while keeping visible active-pane state intact.
 * @param {PaneRuntimeState} paneState Mutable pane runtime state.
 * @param {UiWorkspaceTab | null | undefined} tab Active tab for `paneState`, if any.
 * @param {boolean} isActivePane Whether the plugin currently owns the visible pane.
 * @returns {boolean}
 */
export function trimPaneRuntimeCaches(paneState, tab, isActivePane) {
    let cleared =
        paneState.addressCompletion.candidates.length > 0 ||
        paneState.addressCompletion.seedInput !== null ||
        paneState.addressCompletion.index !== -1;
    resetAddressCompletionState(paneState);
    if (!isActivePane) {
        const hadAppsCache = clearOpenWithAppsCache(paneState);
        const hadExpandedCache = paneState.expandedChildren.size > 0;
        paneState.expandedChildren.clear();
        return cleared || hadAppsCache || hadExpandedCache;
    }
    const expandedDirs = getExplorerTabState(tab).expandedDirs;
    for (const dirPath of paneState.expandedChildren.keys()) {
        if (!expandedDirs.has(dirPath)) {
            paneState.expandedChildren.delete(dirPath);
            cleared = true;
        }
    }
    const selectionMismatch =
        paneState.selection.selectedIds.size !== 1 ||
        (paneState.openWithAppsPath !== null &&
            !paneState.selection.selectedIds.has(paneState.openWithAppsPath));
    if (selectionMismatch && clearOpenWithAppsCache(paneState)) {
        cleared = true;
    }
    return cleared;
}

/**
 * Returns true when opening `entry` with the default action (`appId = null`) should route through
 * Stratomicon File handling (Vault mode, host `shell.openSystemFile`, or non-symlink in-vault desktop file).
 * @param {import("./fs_adapter.js").ExplorerEntry | null | undefined} entry Target entry.
 * @param {ExplorerRuntimeState} state Current explorer state.
 * @param {Partial<ShellPluginApi> | null} [shell] Optional host Shell API.
 * @returns {boolean}
 */
export function usesStratomiconFileHandling(entry, state, shell = null) {
    if (!entry || entry.isDir || (entry.trashId !== null && entry.trashId !== undefined)) {
        return false;
    }
    if (state.capabilities.mode === "vault") {
        return true;
    }
    if (state.capabilities.canOpenSystemFile || typeof shell?.openSystemFile === "function") {
        return true;
    }
    if (
        entry.isSymlink ||
        state.capabilities.canOpenVaultFile === false ||
        typeof state.activeVaultPath !== "string" ||
        state.activeVaultPath.length === 0 ||
        (shell !== null && typeof shell?.openVaultFile !== "function")
    ) {
        return false;
    }
    return resolveVaultRelativePathFromSystemPath(entry.path, state.activeVaultPath) !== null;
}

/**
 * Clears cached Open With apps for `paneState`, bumps its async epoch, and reports whether cached state existed.
 * @param {PaneRuntimeState} paneState Mutable pane runtime state.
 * @returns {boolean}
 */
function clearOpenWithAppsCache(paneState) {
    const hadApps =
        paneState.openWithApps.length > 0 ||
        paneState.openWithAppsPath !== null ||
        paneState.selectedOpenWithAppId !== null;
    paneState.openWithAppsEpoch += 1;
    paneState.openWithApps = [];
    paneState.openWithAppsPath = null;
    paneState.selectedOpenWithAppId = null;
    return hadApps;
}

/**
 * Creates the monomorphic address-bar tab-completion state for one pane.
 * @returns {AddressCompletionState}
 */
function createAddressCompletionState() {
    return {
        candidates: [],
        epoch: 0,
        index: -1,
        seedInput: null,
    };
}

/**
 * Returns true when `paneState`'s cached visible-row index matches its current `visibleRows` array.
 * @param {PaneRuntimeState} paneState Candidate pane state.
 * @returns {boolean}
 */
function isVisibleRowIndexCurrent(paneState) {
    return (
        paneState.visibleRowsIndexSource === paneState.visibleRows &&
        paneState.visibleEntryByPath instanceof Map &&
        Array.isArray(paneState.visibleRowIds) &&
        paneState.visibleRowIds.length === paneState.visibleRows.length
    );
}

/**
 * @typedef {{
 *   candidates: Array<string>,
 *   epoch: number,
 *   index: number,
 *   seedInput: string | null,
 * }} AddressCompletionState
 */

/**
 * @typedef {{
 *   anchorId: string | null,
 *   cursorId: string | null,
 *   history: Array<UiWorkspaceLocation>,
 *   historyIndex: number,
 *   historyStates: Array<unknown>,
 *   location: UiWorkspaceLocation,
 *   selectedIds: Set<string>,
 *   tabState: import("./file_browser_model.js").ExplorerTabState,
 * }} NavigationSnapshot
 */

/**
 * @typedef {{
 *   activeSearchJobId: string | null,
 *   addressCompletion: AddressCompletionState,
 *   editingAddress: boolean,
 *   entries: Array<import("./fs_adapter.js").ExplorerEntry>,
 *   expandedChildren: Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>,
 *   fsRefreshTimerId: ReturnType<typeof setTimeout> | null,
 *   openWithApps: Array<SystemAppInfo>,
 *   openWithAppsEpoch: number,
 *   openWithAppsPath: string | null,
 *   pendingFocusPath: string | null,
 *   refs: import("./file_browser_pane_view.js").PaneDomRefs | null,
 *   refreshEpoch: number,
 *   searchTimerId: ReturnType<typeof setTimeout> | null,
 *   selectedOpenWithAppId: string | null,
 *   selection: UiSelectionState,
 *   truncated: boolean,
 *   visibleEntryByPath: Map<string, import("./fs_adapter.js").ExplorerEntry>,
 *   visibleRowIds: Array<string>,
 *   visibleRows: Array<import("./file_browser_pane_view.js").VisiblePaneRow>,
 *   visibleRowsIndexSource: ReadonlyArray<import("./file_browser_pane_view.js").VisiblePaneRow> | null,
 *   watchId: string | null,
 *   watchedPath: string | null,
 * }} PaneRuntimeState
 */

/**
 * @typedef {{
 *   focusedPaneId: ViewportPaneId,
 *   leftActiveTabId: string | null,
 *   leftTabs: Array<UiWorkspaceTab>,
 *   rightActiveTabId: string | null,
 *   rightTabs: Array<UiWorkspaceTab>,
 *   split: boolean,
 * }} WorkspaceMoveSnapshot
 */

/**
 * @typedef {{
 *   activeVaultEpoch: number | null,
 *   activeVaultPath: string | null,
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   clipboard: { entries: Array<import("./fs_adapter.js").ExplorerEntry>, mode: "copy" | "cut" },
 *   config: import("./file_browser_model.js").NormalizedPluginConfig,
 *   configEpoch: number,
 *   dirtyWhileInactive: boolean,
 *   entryMenuEpoch: number,
 *   hasHostSessionState: boolean,
 *   historyEpoch: number,
 *   isHostSessionStateEnabled: () => boolean,
 *   leftFooterRefs: import("./file_browser_chrome_view.js").LeftFooterRefs | null,
 *   leftRefs: import("./file_browser_chrome_view.js").LeftPanelRefs | null,
 *   mountCleanups: Set<() => void>,
 *   panes: { left: PaneRuntimeState, right: PaneRuntimeState },
 *   places: Array<SystemPlaceEntry>,
 *   placesEpoch: number,
 *   redoStack: Array<{ label: string, redo: () => Promise<void>, undo: () => Promise<void> }>,
 *   refreshTimerId: ReturnType<typeof setTimeout> | null,
 *   restoringSession: boolean,
 *   rightInspectorRefs: { body: HTMLElement, root: HTMLElement } | null,
 *   sessionRestoreApplied: boolean,
 *   sessionRestoreEpoch: number,
 *   sessionSaveTimerId: ReturnType<typeof setTimeout> | null,
 *   settingsRefs: import("./file_browser_chrome_view.js").SettingsRefs | null,
 *   splitRatio: number,
 *   startSplitApplied: boolean,
 *   statusMessage: { text: string, tone: string } | null,
 *   statusMessageTimerId: ReturnType<typeof setTimeout> | null,
 *   statusNode: HTMLElement | null,
 *   statusUndoHandler: (() => void) | null,
 *   trimMemoryTimerId: ReturnType<typeof setTimeout> | null,
 *   ui: Readonly<StratomiconUiApi>,
 *   undoStack: Array<{ label: string, redo: () => Promise<void>, undo: () => Promise<void> }>,
 *   windowMounted: boolean,
 *   windowShell: Readonly<WindowShellApi> | null,
 *   windowSurfaceRefs: import("./file_browser_shell_surfaces.js").WindowSurfaceRefs | null,
 *   workspace: UiSplitWorkspaceState,
 * }} ExplorerRuntimeState
 */
