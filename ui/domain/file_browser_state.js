// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Monomorphic single-window runtime state constructors, `O(1)` visible-row indexing and selection
 * lookups, navigation rollback snapshots, cache trimming, and focus-path resolution for `stratomicon-files`.
 */

import { normalizeConfigOptions, normalizeViewMode } from "./file_browser_config.js";
import { createDefaultVaultCapabilities } from "./file_browser_constants.js";
import {
    cloneExplorerViewState,
    createExplorerLocation,
    createExplorerViewState,
    getExplorerViewState,
} from "./file_browser_model.js";
import {
    getLocationPath,
    resolveImmediateChildPath,
    resolveVaultRelativePathFromSystemPath,
} from "./file_browser_paths.js";
import { createWindowNavigation } from "./file_browser_workspace.js";

/**
 * Increments `state.entryMenuEpoch`, invalidating stale async context-menu lookups, and returns it.
 * @param {ExplorerRuntimeState} state Explorer runtime state.
 * @returns {number}
 */
export function bumpEntryMenuEpoch(state) {
    state.entryMenuEpoch += 1;
    return state.entryMenuEpoch;
}

/**
 * Clears pending per-window filesystem-watch and search debounce timers on `paneState`.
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
 * Clears queued refresh, session-save, memory-trim, status, and watcher/search timers stored on `state`.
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
    clearPaneTimers(state.pane);
}

/**
 * Creates a clean copy of the domain `data` bag attached to a `UiWorkspaceLocation`.
 * @param {Record<string, unknown>} data Source location data bag.
 * @returns {Record<string, unknown>}
 */
function cloneExplorerLocationData(data) {
    return { path: typeof data?.path === "string" ? data.path : "" };
}

/**
 * Clones a `UiWorkspaceLocation` including its `data` bag for navigation rollback snapshots.
 * @param {UiWorkspaceLocation} location Source location.
 * @returns {UiWorkspaceLocation}
 */
function cloneLocationSnapshot(location) {
    return {
        ...location,
        data: location.data ? cloneExplorerLocationData(location.data) : null,
    };
}

/**
 * Returns the canonical `UiWindowNavigationOptions` shared by navigation creation, hydration, and reset.
 * @returns {UiWindowNavigationOptions}
 */
export function createExplorerNavigationOptions() {
    return {
        cloneLocationData: cloneExplorerLocationData,
        createViewState: () => createExplorerViewState(),
        defaultTitle: "Files",
        onNavigate: resetExplorerViewOnNavigate,
    };
}

/**
 * Creates the monomorphic root state object for one mounted `files-browser` window instance.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @param {string | null} [windowId] Mounted Tile Window identifier.
 * @returns {ExplorerRuntimeState}
 */
export function createInitialExplorerState(ui, windowId = null) {
    return {
        activeOperations: [],
        activeVaultEpoch: null,
        activeVaultPath: null,
        capabilities: createDefaultVaultCapabilities(),
        clipboard: { clipboardId: null, entries: [], mode: "copy", paths: [] },
        config: normalizeConfigOptions({}),
        configEpoch: 0,
        dirtyWhileInactive: false,
        entryMenuEpoch: 0,
        hasHostSessionState: false,
        historyEpoch: 0,
        initialized: false,
        isHostSessionStateEnabled: () => false,
        launchLocationApplied: false,
        leftFooterRefs: null,
        leftRefs: null,
        mountCleanups: new Set(),
        navigation: createWindowNavigation(
            createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault"),
            createExplorerNavigationOptions()
        ),
        pane: createPaneRuntimeState(ui),
        pendingConfigWrites: 0,
        places: [],
        placesEpoch: 0,
        redoStack: [],
        refreshTimerId: null,
        restoringSession: false,
        rightInspectorRefs: null,
        sessionRestoreApplied: false,
        sessionRestoreEpoch: 0,
        sessionSaveTimerId: null,
        statusMessage: null,
        statusMessageTimerId: null,
        statusNode: null,
        statusUndoHandler: null,
        thumbnailService: null,
        trimMemoryTimerId: null,
        ui,
        undoStack: [],
        windowId,
        windowMounted: false,
        windowShell: null,
        windowSurfaceRefs: null,
    };
}

/**
 * Creates the monomorphic single-window pane runtime state.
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
        inspectorPreview: null,
        inspectorPreviewEpoch: 0,
        inspectorPreviewKey: null,
        inspectorPreviewPath: null,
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
 * @returns {import("../adapters/fs_adapter.js").ExplorerEntry | null}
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
 * Returns the currently selected entries in visible row order (`O(1)` for single selection).
 * @param {ExplorerRuntimeState} state Explorer state.
 * @returns {Array<import("../adapters/fs_adapter.js").ExplorerEntry>}
 */
export function getSelectedEntries(state) {
    const paneState = state.pane;
    if (!paneState || paneState.selection.selectedIds.size === 0) {
        return [];
    }
    if (paneState.selection.selectedIds.size === 1) {
        const onlyPath = paneState.selection.selectedIds.values().next().value;
        const entry = typeof onlyPath === "string" ? findVisibleEntry(paneState, onlyPath) : null;
        return entry ? [entry] : [];
    }
    /** @type {Array<import("../adapters/fs_adapter.js").ExplorerEntry>} */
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
 * @param {Array<import("../views/file_browser_pane_view.js").VisiblePaneRow>} rows Rebuilt visible rows.
 * @returns {Array<string>}
 */
export function indexVisibleRows(paneState, rows) {
    /** @type {Array<string>} */
    const rowIds = new Array(rows.length);
    /** @type {Map<string, import("../adapters/fs_adapter.js").ExplorerEntry>} */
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
 * Marks `state.dirtyWhileInactive = true` so the window refreshes upon returning to visible.
 * @param {ExplorerRuntimeState} state Explorer runtime state.
 */
export function markDirtyWhileInactive(state) {
    state.dirtyWhileInactive = true;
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
 * Resets transient explorer view state when `file_browser_workspace` navigates, steps history, or resets.
 * @param {UiWindowNavigationState} navigation Mutated navigation state.
 * @param {UiWorkspaceLocation} _location Target location.
 * @param {"back" | "forward" | "navigate" | "reset"} reason Navigation reason.
 */
function resetExplorerViewOnNavigate(navigation, _location, reason) {
    const viewState = getExplorerViewState(navigation);
    viewState.searchQuery = "";
    viewState.searchOpen = false;
    viewState.expandedDirs.clear();
    if (reason === "reset") {
        viewState.viewMode = null;
    }
}

/**
 * Clears mutable directory/selection/app caches on `paneState` while bumping async epochs.
 * @param {PaneRuntimeState} paneState Mutable pane runtime state.
 * @param {StratomiconUiSelectionApi["clearSelection"]} clearSelection Host selection helper.
 */
export function resetPaneRuntimeState(paneState, clearSelection) {
    clearPaneTimers(paneState);
    paneState.refreshEpoch += 1;
    paneState.openWithAppsEpoch += 1;
    paneState.inspectorPreviewEpoch += 1;
    paneState.editingAddress = false;
    paneState.entries = [];
    paneState.visibleRows = [];
    paneState.visibleRowIds = [];
    paneState.visibleEntryByPath.clear();
    paneState.visibleRowsIndexSource = paneState.visibleRows;
    paneState.expandedChildren.clear();
    paneState.inspectorPreview = null;
    paneState.inspectorPreviewKey = null;
    paneState.inspectorPreviewPath = null;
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
 * Resolves the effective view mode for this window (per-window override or persisted default).
 * @param {ExplorerRuntimeState} state Explorer state.
 * @returns {"grid" | "list"}
 */
export function resolvePaneViewMode(state) {
    const viewModeOverride = getExplorerViewState(state.navigation).viewMode;
    return viewModeOverride ? normalizeViewMode(viewModeOverride) : normalizeViewMode(state.config?.viewMode);
}

/**
 * Determines which entry should receive focus when navigating from `previousLocation` to `targetLocation`.
 * @param {UiWorkspaceLocation | null} previousLocation Departed location.
 * @param {UiWorkspaceLocation | null} targetLocation Destination location.
 * @param {import("../adapters/fs_adapter.js").ExplorerCapabilities} capabilities Active filesystem capabilities.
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
 * Restores a previously captured navigation and selection snapshot after a failed directory fetch.
 * @param {UiWindowNavigationState | null} navigation Target navigation state.
 * @param {PaneRuntimeState} paneState Target pane state.
 * @param {NavigationSnapshot | null} snapshot Captured pre-navigation snapshot.
 */
export function restoreNavigationAndSelection(navigation, paneState, snapshot) {
    if (!navigation || !snapshot) {
        return;
    }
    navigation.location = cloneLocationSnapshot(snapshot.location);
    navigation.history = snapshot.history.map(cloneLocationSnapshot);
    navigation.historyIndex = snapshot.historyIndex;
    navigation.historyStates = [...snapshot.historyStates];
    navigation.state = cloneExplorerViewState(snapshot.viewState);
    paneState.pendingFocusPath = null;
    paneState.selection.selectedIds = new Set(snapshot.selectedIds);
    paneState.selection.anchorId = snapshot.anchorId;
    paneState.selection.cursorId = snapshot.cursorId;
}

/**
 * Updates the active vault identity (`activeVaultPath` and optionally `activeVaultEpoch`) on `state`.
 * @param {ExplorerRuntimeState} state Explorer runtime state.
 * @param {string | null} vaultPath Active vault filesystem path or `null`.
 * @param {number | null | undefined} [vaultEpoch] Optional monotonic vault epoch (`undefined` keeps existing).
 */
export function setActiveVaultIdentity(state, vaultPath, vaultEpoch = undefined) {
    state.activeVaultPath = typeof vaultPath === "string" && vaultPath.length > 0 ? vaultPath : null;
    if (vaultEpoch !== undefined) {
        state.activeVaultEpoch = vaultEpoch;
    }
}

/**
 * Records the next entry path to focus and select after the upcoming pane render.
 * @param {ExplorerRuntimeState} state Explorer runtime state.
 * @param {string | null} focusPath Target entry path or `null` to clear.
 */
export function setPendingFocusPath(state, focusPath) {
    state.pane.pendingFocusPath = typeof focusPath === "string" && focusPath.length > 0 ? focusPath : null;
}

/**
 * Captures a lightweight snapshot of navigation history and selection for rollback.
 * @param {UiWindowNavigationState | null} navigation Active navigation state.
 * @param {PaneRuntimeState} paneState Active pane state.
 * @returns {NavigationSnapshot | null}
 */
export function snapshotNavigationAndSelection(navigation, paneState) {
    if (!navigation) {
        return null;
    }
    return {
        anchorId: paneState.selection.anchorId,
        cursorId: paneState.selection.cursorId,
        history: navigation.history.map(cloneLocationSnapshot),
        historyIndex: navigation.historyIndex,
        historyStates: [...navigation.historyStates],
        location: cloneLocationSnapshot(navigation.location),
        selectedIds: new Set(paneState.selection.selectedIds),
        viewState: cloneExplorerViewState(getExplorerViewState(navigation)),
    };
}

/**
 * Trims transient pane caches on idle or window hide while keeping visible active-window state intact.
 * @param {PaneRuntimeState} paneState Mutable pane runtime state.
 * @param {UiWindowNavigationState | null | undefined} navigation Active navigation state.
 * @param {boolean} isActiveWindow Whether this window is currently visible and mounted.
 * @returns {boolean}
 */
export function trimPaneRuntimeCaches(paneState, navigation, isActiveWindow) {
    let cleared =
        paneState.addressCompletion.candidates.length > 0 ||
        paneState.addressCompletion.seedInput !== null ||
        paneState.addressCompletion.index !== -1;
    resetAddressCompletionState(paneState);
    if (!isActiveWindow) {
        const hadAppsCache = clearOpenWithAppsCache(paneState);
        const hadPreviewCache = clearInspectorPreviewCache(paneState);
        const hadExpandedCache = paneState.expandedChildren.size > 0;
        paneState.expandedChildren.clear();
        return cleared || hadAppsCache || hadPreviewCache || hadExpandedCache;
    }
    const expandedDirs = getExplorerViewState(navigation).expandedDirs;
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
    const previewMismatch =
        paneState.selection.selectedIds.size !== 1 ||
        (paneState.inspectorPreviewPath !== null &&
            !paneState.selection.selectedIds.has(paneState.inspectorPreviewPath));
    if (previewMismatch && clearInspectorPreviewCache(paneState)) {
        cleared = true;
    }
    return cleared;
}

/**
 * Returns true when opening `entry` with the default action (`appId = null`) should route through
 * Stratomicon File handling (Vault mode, host `shell.openSystemFile`, or non-symlink in-vault desktop file).
 * @param {import("../adapters/fs_adapter.js").ExplorerEntry | null | undefined} entry Target entry.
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
    if (entry.isSymlink) {
        return false;
    }
    if (
        state.capabilities.canOpenSystemFile === true ||
        (state.capabilities.canOpenSystemFile !== false && typeof shell?.openSystemFile === "function")
    ) {
        return true;
    }
    if (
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
 * Clears cached Tier B inspector preview data on `paneState`, bumping its async epoch.
 * @param {PaneRuntimeState} paneState Mutable pane runtime state.
 * @returns {boolean}
 */
function clearInspectorPreviewCache(paneState) {
    const hadPreview =
        paneState.inspectorPreview !== null ||
        paneState.inspectorPreviewPath !== null ||
        paneState.inspectorPreviewKey !== null;
    paneState.inspectorPreviewEpoch += 1;
    paneState.inspectorPreview = null;
    paneState.inspectorPreviewPath = null;
    paneState.inspectorPreviewKey = null;
    return hadPreview;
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
 * Creates the monomorphic address-bar tab-completion state for the window.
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
 *   viewState: import("./file_browser_model.js").ExplorerViewState,
 * }} NavigationSnapshot
 */

/**
 * @typedef {{
 *   activeSearchJobId: string | null,
 *   addressCompletion: AddressCompletionState,
 *   editingAddress: boolean,
 *   entries: Array<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *   expandedChildren: Map<string, Array<import("../adapters/fs_adapter.js").ExplorerEntry>>,
 *   fsRefreshTimerId: ReturnType<typeof setTimeout> | null,
 *   inspectorPreview: FilePreview | null,
 *   inspectorPreviewEpoch: number,
 *   inspectorPreviewKey: string | null,
 *   inspectorPreviewPath: string | null,
 *   openWithApps: Array<SystemAppInfo>,
 *   openWithAppsEpoch: number,
 *   openWithAppsPath: string | null,
 *   pendingFocusPath: string | null,
 *   refs: import("../views/file_browser_pane_view.js").PaneDomRefs | null,
 *   refreshEpoch: number,
 *   searchTimerId: ReturnType<typeof setTimeout> | null,
 *   selectedOpenWithAppId: string | null,
 *   selection: UiSelectionState,
 *   truncated: boolean,
 *   visibleEntryByPath: Map<string, import("../adapters/fs_adapter.js").ExplorerEntry>,
 *   visibleRowIds: Array<string>,
 *   visibleRows: Array<import("../views/file_browser_pane_view.js").VisiblePaneRow>,
 *   visibleRowsIndexSource: ReadonlyArray<import("../views/file_browser_pane_view.js").VisiblePaneRow> | null,
 *   watchId: string | null,
 *   watchedPath: string | null,
 * }} PaneRuntimeState
 */

/**
 * @typedef {{
 *   activeOperations: Array<import("../ops/file_browser_jobs.js").ActiveOperationRecord>,
 *   activeVaultEpoch: number | null,
 *   activeVaultPath: string | null,
 *   capabilities: import("../adapters/fs_adapter.js").ExplorerCapabilities,
 *   clipboard: {
 *       clipboardId: string | null,
 *       entries: Array<import("../adapters/fs_adapter.js").ExplorerEntry>,
 *       mode: "copy" | "cut",
 *       paths: Array<string>,
 *   },
 *   config: import("./file_browser_config.js").NormalizedPluginConfig,
 *   configEpoch: number,
 *   dirtyWhileInactive: boolean,
 *   entryMenuEpoch: number,
 *   hasHostSessionState: boolean,
 *   historyEpoch: number,
 *   initialized: boolean,
 *   isHostSessionStateEnabled: () => boolean,
 *   launchLocationApplied: boolean,
 *   leftFooterRefs: import("../views/file_browser_chrome_view.js").LeftFooterRefs | null,
 *   leftRefs: import("../views/file_browser_chrome_view.js").LeftPanelRefs | null,
 *   mountCleanups: Set<() => void>,
 *   navigation: UiWindowNavigationState,
 *   pane: PaneRuntimeState,
 *   pendingConfigWrites: number,
 *   places: Array<SystemPlaceEntry>,
 *   placesEpoch: number,
 *   redoStack: Array<{ label: string, redo: () => Promise<void>, undo: () => Promise<void> }>,
 *   refreshTimerId: ReturnType<typeof setTimeout> | null,
 *   restoringSession: boolean,
 *   rightInspectorRefs: { body: HTMLElement, root: HTMLElement } | null,
 *   sessionRestoreApplied: boolean,
 *   sessionRestoreEpoch: number,
 *   sessionSaveTimerId: ReturnType<typeof setTimeout> | null,
 *   statusMessage: { text: string, tone: string } | null,
 *   statusMessageTimerId: ReturnType<typeof setTimeout> | null,
 *   statusNode: HTMLElement | null,
 *   statusUndoHandler: (() => void) | null,
 *   thumbnailService: import("../ops/file_browser_thumbnails.js").ExplorerThumbnailService | null,
 *   trimMemoryTimerId: ReturnType<typeof setTimeout> | null,
 *   ui: Readonly<StratomiconUiApi>,
 *   undoStack: Array<{ label: string, redo: () => Promise<void>, undo: () => Promise<void> }>,
 *   windowId: string | null,
 *   windowMounted: boolean,
 *   windowShell: Readonly<WindowShellApi> | null,
 *   windowSurfaceRefs: import("../shell/file_browser_shell_surfaces.js").WindowSurfaceRefs | null,
 * }} ExplorerRuntimeState
 */
