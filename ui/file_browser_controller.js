// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Core workspace controller for `stratomicon-files` managing monomorphic runtime state,
 * directory/tree loading, split/tab lifecycle, directory watches, and persisted options.
 */

import { buildExplorerActions } from "./file_browser_actions.js";
import {
    extractLocationTitle,
    formatPluginError,
    getParentPath,
    normalizeConfigOptions,
    normalizeViewMode,
    OPTION_HIDDEN_PLACES,
    OPTION_PINNED_PATHS,
    sortEntries,
    VIEWPORT_ID,
} from "./file_browser_model.js";
import { createFileOperations } from "./file_browser_ops.js";
import { createFsAdapter } from "./fs_adapter.js";
import { clearSelection, createSelectionState, reconcileSelection } from "./kit/selection_engine.js";
import {
    activateTab,
    buildShellTabsPayload,
    canGoBack,
    canGoForward,
    closeSplit,
    closeTab,
    createSplitWorkspace,
    getActiveTab,
    getPane,
    moveTab,
    navigateTab,
    openSplit,
    openTab,
} from "./kit/split_workspace.js";

const REFRESH_DEBOUNCE_MS = 60;
const SEARCH_DEBOUNCE_MS = 80;

/**
 * Clears any queued coalesced reactive refresh timer stored on `state`.
 * @param {ExplorerRuntimeState} state Mutable explorer state.
 */
export function clearRefreshTimer(state) {
    if (state.refreshTimerId !== null) {
        clearTimeout(state.refreshTimerId);
        state.refreshTimerId = null;
    }
}

/**
 * Creates the monomorphic root state object for one plugin activation lifecycle.
 * @returns {ExplorerRuntimeState}
 */
export function createInitialExplorerState() {
    return {
        capabilities: {
            canChmod: false,
            canCompress: false,
            canCopy: false,
            canDeleteNonNom: false,
            canMoveFolder: false,
            canOpenTerminal: false,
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
        leftFooterRefs: null,
        leftRefs: null,
        mountCleanups: new Set(),
        panes: {
            left: createPaneRuntimeState(),
            right: createPaneRuntimeState(),
        },
        places: [],
        redoStack: [],
        refreshTimerId: null,
        rightInspectorRefs: null,
        settingsRefs: null,
        statusNode: null,
        undoStack: [],
        workspace: createSplitWorkspace({ kind: "directory", path: "", title: "Vault" }),
    };
}

/**
 * Creates the monomorphic per-pane runtime state.
 * @returns {PaneRuntimeState}
 */
export function createPaneRuntimeState() {
    return {
        activeSearchJobId: null,
        editingAddress: false,
        entries: [],
        expandedChildren: new Map(),
        openWithApps: [],
        openWithAppsEpoch: 0,
        openWithAppsPath: null,
        refs: null,
        refreshEpoch: 0,
        searchTimerId: null,
        selection: createSelectionState(),
        truncated: false,
        visibleRows: [],
        watchId: null,
        watchedPath: null,
    };
}

/**
 * Returns the currently selected entries for `paneId` in visible row order.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {Array<import("./fs_adapter.js").ExplorerEntry>}
 */
export function getSelectedEntries(state, paneId) {
    const paneState = state.panes[paneId];
    if (!paneState || paneState.selection.selectedIds.size === 0) {
        return [];
    }
    return paneState.visibleRows
        .filter((row) => paneState.selection.selectedIds.has(row.entry.path))
        .map((row) => row.entry);
}

/**
 * Resolves the effective view mode for `paneId` (per-tab override or persisted default).
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {"columns" | "grid" | "list"}
 */
export function resolvePaneViewMode(state, paneId) {
    const tab = getActiveTab(state.workspace, paneId);
    return tab?.viewMode ? normalizeViewMode(tab.viewMode) : state.config.viewMode;
}

/**
 * Creates the explorer controller coordinating `fsAdapter`, `workspace`, `fileOps`, and `shell`.
 * @param {{
 *   context: ShellPluginContext,
 *   documentObject: Document,
 *   lifecycleSignal: AbortSignal,
 *   overlays: import("./kit/overlay_service.js").OverlayService,
 *   pluginId: string,
 *   renderAll: () => void,
 *   renderChromeOnly: () => void,
 *   renderSelectionOnly?: (paneId?: ViewportPaneId | null) => void,
 *   state: ExplorerRuntimeState,
 * }} options Controller dependencies.
 * @returns {FileExplorerController}
 */
export function createFileExplorerController(options) {
    const {
        context,
        documentObject,
        lifecycleSignal,
        overlays,
        pluginId,
        renderAll,
        renderChromeOnly,
        renderSelectionOnly,
        state,
    } = options;
    const { config, globalObject, log, shell } = context;
    const adapter = createFsAdapter(context);

    /** @type {(paneId: ViewportPaneId, tabId: string, event: MouseEvent) => void} */
    let tabContextMenuHandler = () => {};

    const isActiveOwner = () => shell.getActiveViewportId() === VIEWPORT_ID;

    const isInteractionBlocked = () =>
        !isActiveOwner() || Boolean(shell.isModalOpen?.()) || overlays.isModalOpen();

    const notifyStatus = (message, tone = "info", undoHandler = null) => {
        if (!lifecycleSignal.aborted && isActiveOwner()) {
            shell.setStatus(message, tone, undoHandler);
        }
    };

    const logWarning = (eventName, error) => {
        if (typeof log?.warn === "function") {
            void log.warn(eventName, { reason: formatPluginError(error) }).catch(() => {});
        }
    };

    const syncShellTabs = () => {
        if (lifecycleSignal.aborted || !isActiveOwner() || typeof shell.setTabsState !== "function") {
            return;
        }
        shell.setTabsState(
            buildShellTabsPayload(state.workspace, {
                onActivate: (paneId, tabId) => void handleActivateTab(paneId, tabId),
                onClose: (paneId, tabId) => void handleCloseTab(paneId, tabId),
                onContextMenu: (paneId, tabId, event) => tabContextMenuHandler(paneId, tabId, event),
                onMoveTab: (moveRequest) => void handleMoveTab(moveRequest),
                onNewTab: (paneId) => void handleNewTab(paneId),
            })
        );
    };

    const syncAllViews = () => {
        syncShellTabs();
        renderAll();
    };

    /** @param {ViewportPaneId | null} [paneId] */
    const syncSelectionView = (paneId = null) => {
        if (lifecycleSignal.aborted) {
            return;
        }
        if (typeof renderSelectionOnly === "function") {
            renderSelectionOnly(paneId);
            return;
        }
        syncAllViews();
    };

    const persistOption = async (key, value) => {
        if (typeof config?.setOption !== "function") {
            return;
        }
        try {
            if (Array.isArray(value) && value.length === 0) {
                if (typeof config.removeOption === "function") {
                    await config.removeOption(key);
                }
            } else {
                await config.setOption(key, value);
            }
        } catch (error) {
            logWarning("files.config_write_failed", error);
        }
    };

    const loadConfigOptions = async () => {
        if (typeof config?.get !== "function") {
            return;
        }
        const epoch = state.configEpoch + 1;
        state.configEpoch = epoch;
        try {
            const rawSection = await config.get({ kind: "plugin", name: pluginId });
            if (!lifecycleSignal.aborted && state.configEpoch === epoch) {
                state.config = normalizeConfigOptions(rawSection);
            }
        } catch (error) {
            logWarning("files.config_read_failed", error);
        }
    };

    const refreshPlaces = async () => {
        try {
            const rawPlaces = await adapter.listPlaces();
            if (lifecycleSignal.aborted) {
                return;
            }
            const hiddenSet = new Set(state.config.hiddenPlaces);
            const visible = rawPlaces.filter(
                (place) => place.kind === "home" || !hiddenSet.has(place.path)
            );
            const seenPaths = new Set(visible.map((place) => place.path));
            for (const pinnedPath of state.config.pinnedPaths) {
                if (!seenPaths.has(pinnedPath)) {
                    visible.push({
                        icon: "pin",
                        id: `pinned:${pinnedPath}`,
                        kind: "pinned",
                        label: extractLocationTitle({ path: pinnedPath }, state.capabilities.homeLabel),
                        path: pinnedPath,
                    });
                }
            }
            state.places = visible;
        } catch (error) {
            logWarning("files.places_failed", error);
        }
    };

    const cancelPaneSearchJob = (paneId) => {
        const paneState = state.panes[paneId];
        if (paneState.searchTimerId !== null) {
            clearTimeout(paneState.searchTimerId);
            paneState.searchTimerId = null;
        }
        if (paneState.activeSearchJobId !== null) {
            const jobId = paneState.activeSearchJobId;
            paneState.activeSearchJobId = null;
            void adapter.cancelJob(jobId).catch(() => {});
        }
    };

    const schedulePaneSearch = (paneId) => {
        cancelPaneSearchJob(paneId);
        if (lifecycleSignal.aborted) {
            return;
        }
        state.panes[paneId].searchTimerId = setTimeout(() => {
            state.panes[paneId].searchTimerId = null;
            void refreshPane(paneId);
        }, SEARCH_DEBOUNCE_MS);
    };

    const syncDirectoryWatch = async (paneId, location, expectedEpoch = null) => {
        const paneState = state.panes[paneId];
        const wantsWatch =
            location.kind === "directory" &&
            state.capabilities.canWatch &&
            !lifecycleSignal.aborted &&
            (paneId === "left" || state.workspace.split);
        if (wantsWatch && paneState.watchId !== null && paneState.watchedPath === location.path) {
            return;
        }
        if (paneState.watchId !== null) {
            const oldWatch = paneState.watchId;
            paneState.watchId = null;
            paneState.watchedPath = null;
            await adapter.unwatchDirectory(oldWatch).catch(() => {});
        }
        if (wantsWatch) {
            const nextWatchId = await adapter.watchDirectory(location.path).catch(() => null);
            const stillCurrent =
                !lifecycleSignal.aborted &&
                (expectedEpoch === null || paneState.refreshEpoch === expectedEpoch) &&
                (paneId === "left" || state.workspace.split) &&
                paneState.watchId === null;
            if (stillCurrent && nextWatchId) {
                paneState.watchId = nextWatchId;
                paneState.watchedPath = location.path;
            } else if (nextWatchId) {
                await adapter.unwatchDirectory(nextWatchId).catch(() => {});
            }
        }
    };

    const releaseRightPaneResources = async () => {
        cancelPaneSearchJob("right");
        await syncDirectoryWatch("right", { kind: "recents", path: "", title: "" });
    };

    const refreshInspectorApps = async (paneId) => {
        const paneState = state.panes[paneId];
        const selected = getSelectedEntries(state, paneId);
        if (
            selected.length !== 1 ||
            selected[0].isDir ||
            selected[0].trashId !== null ||
            !state.capabilities.canOpenWith
        ) {
            paneState.openWithAppsEpoch += 1;
            paneState.openWithApps = [];
            paneState.openWithAppsPath = null;
            return;
        }
        const targetPath = selected[0].path;
        if (paneState.openWithAppsPath === targetPath) {
            return;
        }
        const epoch = paneState.openWithAppsEpoch + 1;
        paneState.openWithAppsEpoch = epoch;
        paneState.openWithApps = [];
        paneState.openWithAppsPath = null;
        const apps = await adapter.listOpenWithApps(targetPath).catch(() => []);
        const currentSelected = getSelectedEntries(state, paneId);
        if (
            !lifecycleSignal.aborted &&
            paneState.openWithAppsEpoch === epoch &&
            currentSelected.length === 1 &&
            currentSelected[0].path === targetPath
        ) {
            paneState.openWithApps = apps;
            paneState.openWithAppsPath = targetPath;
        }
    };

    const loadExpandedSubtrees = async (paneState, tab) => {
        paneState.expandedChildren.clear();
        if (tab.location.kind !== "directory" || tab.searchQuery) {
            return;
        }
        for (const dirPath of [...tab.expandedDirs]) {
            try {
                const sub = await adapter.listDirectory(dirPath, {
                    includeHidden: state.config.showHidden,
                });
                paneState.expandedChildren.set(
                    dirPath,
                    sortEntries(sub.entries, {
                        foldersFirst: state.config.foldersFirst,
                        sortBy: state.config.sortBy,
                    })
                );
            } catch {
                tab.expandedDirs.delete(dirPath);
            }
        }
    };

    const rebuildVisibleRows = (paneId) => {
        const paneState = state.panes[paneId];
        const tab = getActiveTab(state.workspace, paneId);
        if (!tab) {
            paneState.visibleRows = [];
            return;
        }
        const sortedRoot = sortEntries(paneState.entries, {
            foldersFirst: state.config.foldersFirst,
            sortBy: state.config.sortBy,
        });
        const allowTree =
            resolvePaneViewMode(state, paneId) === "list" &&
            tab.location.kind === "directory" &&
            !tab.searchQuery;
        const rows = [];
        for (const entry of sortedRoot) {
            const expanded = allowTree && entry.isDir && tab.expandedDirs.has(entry.path);
            rows.push({ depth: 0, entry, expanded });
            if (expanded) {
                appendExpandedDescendants(paneState.expandedChildren, tab.expandedDirs, entry.path, 1, rows);
            }
        }
        paneState.visibleRows = rows;
        reconcileSelection(
            paneState.selection,
            rows.map((row) => row.entry.path)
        );
    };

    const rebuildAllRows = () => {
        rebuildVisibleRows("left");
        if (state.workspace.split) {
            rebuildVisibleRows("right");
        }
    };

    const refreshPane = async (paneId) => {
        if (lifecycleSignal.aborted || (paneId === "right" && !state.workspace.split)) {
            return;
        }
        const tab = getActiveTab(state.workspace, paneId);
        if (!tab) {
            return;
        }
        const paneState = state.panes[paneId];
        const epoch = paneState.refreshEpoch + 1;
        paneState.refreshEpoch = epoch;
        const isSearch = tab.location.kind === "directory" && tab.searchQuery.trim().length > 0;
        const searchJobId = isSearch ? `sf-search-${paneId}-${epoch}` : null;
        if (paneState.activeSearchJobId !== null && paneState.activeSearchJobId !== searchJobId) {
            const previousJobId = paneState.activeSearchJobId;
            paneState.activeSearchJobId = null;
            void adapter.cancelJob(previousJobId).catch(() => {});
        }
        if (searchJobId !== null) {
            paneState.activeSearchJobId = searchJobId;
        }
        try {
            const fetched = await fetchTabEntries(adapter, tab, state.config.showHidden, searchJobId);
            if (lifecycleSignal.aborted || paneState.refreshEpoch !== epoch) {
                return;
            }
            paneState.entries = fetched.entries;
            paneState.truncated = fetched.truncated;
            await loadExpandedSubtrees(paneState, tab);
            if (lifecycleSignal.aborted || paneState.refreshEpoch !== epoch) {
                return;
            }
            rebuildVisibleRows(paneId);
            await refreshInspectorApps(paneId);
            if (lifecycleSignal.aborted || paneState.refreshEpoch !== epoch) {
                return;
            }
            await syncDirectoryWatch(paneId, tab.location, epoch);
            syncAllViews();
        } catch (error) {
            if (!lifecycleSignal.aborted && paneState.refreshEpoch === epoch && !isJobCancelledError(error)) {
                notifyStatus(formatPluginError(error), "error");
            }
        } finally {
            if (searchJobId !== null && paneState.activeSearchJobId === searchJobId) {
                paneState.activeSearchJobId = null;
            }
        }
    };

    const refreshAllPanes = async () => {
        await refreshPlaces();
        const tasks = [refreshPane("left")];
        if (state.workspace.split) {
            tasks.push(refreshPane("right"));
        }
        await Promise.all(tasks);
    };

    const scheduleRefresh = () => {
        if (lifecycleSignal.aborted || state.refreshTimerId !== null) {
            return;
        }
        state.refreshTimerId = setTimeout(() => {
            state.refreshTimerId = null;
            void refreshAllPanes();
        }, REFRESH_DEBOUNCE_MS);
    };

    const handleFsChangedEvent = (rawEnvelope) => {
        if (lifecycleSignal.aborted) {
            return;
        }
        const envelope = /** @type {{ event?: { watchId?: string } } | null} */ (rawEnvelope);
        const watchId = typeof envelope?.event?.watchId === "string" ? envelope.event.watchId : null;
        if (!watchId) {
            scheduleRefresh();
            return;
        }
        for (const paneId of /** @type {Array<ViewportPaneId>} */ (["left", "right"])) {
            if (state.panes[paneId].watchId === watchId) {
                void refreshPane(paneId);
            }
        }
    };

    const navigatePane = async (paneId, nextLocation) => {
        cancelPaneSearchJob(paneId);
        const targetLocation = normalizeTargetLocation(nextLocation, state.capabilities.homeLabel);
        state.panes[paneId].editingAddress = false;
        navigateTab(state.workspace, paneId, targetLocation);
        clearSelection(state.panes[paneId].selection);
        await refreshPane(paneId);
    };

    /** @param {boolean} desiredSplit @param {ViewportPaneId} [focusTarget] */
    const syncSplitWithShell = (desiredSplit, focusTarget = "right") => {
        if (typeof shell.setViewportSplit === "function") {
            shell.setViewportSplit(desiredSplit, { focusPane: focusTarget });
        }
    };

    const focusPane = (paneId) => {
        if (paneId === "right" && !state.workspace.split) {
            return;
        }
        if (state.workspace.focusedPaneId === paneId) {
            return;
        }
        state.workspace.focusedPaneId = paneId;
        shell.setFocusedViewportPane?.(paneId);
        renderChromeOnly();
    };

    const handleToggleSplit = async (optionalRightLocation = null) => {
        if (state.workspace.split) {
            closeSplit(state.workspace, "left");
            await releaseRightPaneResources();
            syncSplitWithShell(false, "left");
            syncAllViews();
            return;
        }
        const rightLoc = optionalRightLocation
            ? normalizeTargetLocation(optionalRightLocation, state.capabilities.homeLabel)
            : null;
        openSplit(state.workspace, rightLoc);
        syncSplitWithShell(true, "right");
        await refreshPane("right");
    };

    const handleCloseSplitPane = async (paneId) => {
        if (!state.workspace.split) {
            return;
        }
        closeSplit(state.workspace, paneId === "left" ? "right" : "left");
        await releaseRightPaneResources();
        syncSplitWithShell(false, "left");
        await refreshPane("left");
    };

    const handleActivateTab = async (paneId, tabId) => {
        if (activateTab(state.workspace, paneId, tabId)) {
            cancelPaneSearchJob(paneId);
            state.panes[paneId].editingAddress = false;
            await refreshPane(paneId);
        }
    };

    const handleNewTab = async (paneId, location = null) => {
        const normalized = location
            ? normalizeTargetLocation(location, state.capabilities.homeLabel)
            : null;
        openTab(state.workspace, paneId, normalized);
        await refreshPane(paneId);
    };

    const handleCloseTab = async (paneId, tabId) => {
        const outcome = closeTab(state.workspace, paneId, tabId, state.workspace.defaultLocation);
        if (!outcome.closed) {
            return;
        }
        if (outcome.splitChanged) {
            if (!state.workspace.split) {
                await releaseRightPaneResources();
            }
            syncSplitWithShell(state.workspace.split, state.workspace.focusedPaneId);
        }
        await refreshAllPanes();
    };

    const handleCloseOtherTabs = async (paneId, keepTabId) => {
        const pane = getPane(state.workspace, paneId);
        const kept = pane?.tabs.find((tab) => tab.id === keepTabId);
        if (!pane || !kept) {
            return;
        }
        pane.tabs = [kept];
        pane.activeTabId = kept.id;
        await refreshPane(paneId);
    };

    const handleMoveTab = async (moveRequest) => {
        const outcome = moveTab(state.workspace, moveRequest);
        if (!outcome.moved) {
            return;
        }
        if (outcome.splitChanged) {
            if (!state.workspace.split) {
                await releaseRightPaneResources();
            }
            syncSplitWithShell(state.workspace.split, state.workspace.focusedPaneId);
        }
        await refreshAllPanes();
    };

    const handleTogglePin = async (dirPath) => {
        if (!dirPath) {
            return;
        }
        const nextPins = state.config.pinnedPaths.includes(dirPath)
            ? state.config.pinnedPaths.filter((item) => item !== dirPath)
            : [...state.config.pinnedPaths, dirPath];
        state.config.pinnedPaths = nextPins;
        await persistOption(OPTION_PINNED_PATHS, nextPins);
        await refreshPlaces();
        syncAllViews();
    };

    const handleHidePlace = async (placePath) => {
        if (!placePath || state.config.hiddenPlaces.includes(placePath)) {
            return;
        }
        state.config.hiddenPlaces = [...state.config.hiddenPlaces, placePath];
        await persistOption(OPTION_HIDDEN_PLACES, state.config.hiddenPlaces);
        await refreshPlaces();
        syncAllViews();
    };

    const fileOps = createFileOperations({
        adapter,
        documentObject,
        getSelected: (paneId) => getSelectedEntries(state, paneId),
        globalObject,
        lifecycleSignal,
        navigatePane,
        notifyStatus,
        overlays,
        refreshAllPanes,
        state,
    });

    const builtActions = buildExplorerActions({
        adapter,
        cancelPaneSearchJob,
        documentObject,
        fileOps,
        focusPane,
        getSelected: (paneId) => getSelectedEntries(state, paneId),
        handleCloseOtherTabs,
        handleCloseSplitPane,
        handleCloseTab,
        handleHidePlace,
        handleMoveTab,
        handleNewTab,
        handleTogglePin,
        handleToggleSplit,
        isActiveOwner,
        lifecycleSignal,
        navigatePane,
        notifyStatus,
        overlays,
        persistOption,
        rebuildAllRows,
        refreshAllPanes,
        refreshInspectorApps,
        refreshPane,
        refreshPlaces,
        resolveViewMode: (paneId) => resolvePaneViewMode(state, paneId),
        schedulePaneSearch,
        shell,
        state,
        syncAllViews,
        syncSelectionView,
    });
    tabContextMenuHandler = builtActions.openTabContextMenu;

    return {
        actions: builtActions.actions,
        canGoBack: (paneId) => canGoBack(getActiveTab(state.workspace, paneId)),
        canGoForward: (paneId) => canGoForward(getActiveTab(state.workspace, paneId)),
        canGoUp: (paneId) => {
            const tab = getActiveTab(state.workspace, paneId);
            return Boolean(
                tab &&
                    tab.location.kind === "directory" &&
                    getParentPath(tab.location.path, state.capabilities.mode) !== null
            );
        },
        disposeWatches: async () => {
            for (const paneId of /** @type {Array<ViewportPaneId>} */ (["left", "right"])) {
                cancelPaneSearchJob(paneId);
                const watchId = state.panes[paneId].watchId;
                state.panes[paneId].watchId = null;
                state.panes[paneId].watchedPath = null;
                if (watchId !== null) {
                    await adapter.unwatchDirectory(watchId).catch(() => {});
                }
            }
        },
        handleFsChangedEvent,
        initialize: async () => {
            state.capabilities = await adapter.getCapabilities();
            await loadConfigOptions();
            if (lifecycleSignal.aborted) {
                return;
            }
            const homeLocation = {
                kind: /** @type {"directory"} */ ("directory"),
                path: state.capabilities.homePath,
                title: state.capabilities.homeLabel,
                tooltip: state.capabilities.homePath || state.capabilities.homeLabel,
            };
            state.workspace.defaultLocation = homeLocation;
            navigateTab(state.workspace, "left", homeLocation, { replaceHistory: true });
            await refreshAllPanes();
        },
        isActiveOwner,
        isInteractionBlocked,
        loadConfigOptions,
        refreshAllPanes,
        refreshPane,
        scheduleRefresh,
        syncAllViews,
        syncSelectionView,
        syncShellTabs,
    };
}

/**
 * Recursively appends expanded inline folder children into `rows` up to a bounded depth.
 * @param {Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>} childrenMap Preloaded child map.
 * @param {Set<string>} expandedDirs Expanded folder paths.
 * @param {string} parentPath Parent folder path.
 * @param {number} depth Nesting depth.
 * @param {Array<import("./file_browser_pane_view.js").VisiblePaneRow>} rows Destination row list.
 */
function appendExpandedDescendants(childrenMap, expandedDirs, parentPath, depth, rows) {
    if (depth > 8) {
        return;
    }
    for (const child of childrenMap.get(parentPath) ?? []) {
        const expanded = child.isDir && expandedDirs.has(child.path);
        rows.push({ depth, entry: child, expanded });
        if (expanded) {
            appendExpandedDescendants(childrenMap, expandedDirs, child.path, depth + 1, rows);
        }
    }
}

/**
 * Fetches entries for `tab` depending on whether it shows a directory, Recents, Trash, or Search.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active FS adapter.
 * @param {import("./kit/split_workspace.js").WorkspaceTab} tab Active tab.
 * @param {boolean} includeHidden Whether hidden entries remain visible.
 * @param {string | null} searchJobId Optional active search job identifier for cancellation.
 * @returns {Promise<{ entries: Array<import("./fs_adapter.js").ExplorerEntry>, truncated: boolean }>}
 */
async function fetchTabEntries(adapter, tab, includeHidden, searchJobId) {
    if (tab.location.kind === "recents") {
        return { entries: await adapter.listRecents(), truncated: false };
    }
    if (tab.location.kind === "trash") {
        return { entries: await adapter.listTrash(), truncated: false };
    }
    if (tab.searchQuery.trim().length > 0) {
        const options = searchJobId ? { includeHidden, jobId: searchJobId } : { includeHidden };
        return { entries: await adapter.searchDirectory(tab.location.path, tab.searchQuery, options), truncated: false };
    }
    const listing = await adapter.listDirectory(tab.location.path, { includeHidden });
    return { entries: listing.entries, truncated: Boolean(listing.truncated) };
}

/**
 * Returns true when `error` represents an expected cooperative job cancellation.
 * @param {unknown} error Caught error value.
 * @returns {boolean}
 */
function isJobCancelledError(error) {
    if (!error || typeof error !== "object") {
        return false;
    }
    const record = /** @type {Record<string, unknown>} */ (error);
    return record.code === "system_fs_job_cancelled";
}

/**
 * Normalizes a partial target location into a complete `WorkspaceLocation`.
 * @param {{ kind?: "directory" | "recents" | "trash", path?: string, title?: string, tooltip?: string }} rawLocation Raw location.
 * @param {string} homeLabel Fallback root display label.
 * @returns {import("./kit/split_workspace.js").WorkspaceLocation}
 */
function normalizeTargetLocation(rawLocation, homeLabel) {
    const kind =
        rawLocation?.kind === "recents" || rawLocation?.kind === "trash"
            ? rawLocation.kind
            : "directory";
    const path = typeof rawLocation?.path === "string" ? rawLocation.path : "";
    const title = rawLocation?.title || extractLocationTitle({ kind, path }, homeLabel);
    const tooltip = rawLocation?.tooltip || path || title;
    return { kind, path, title, tooltip };
}

/**
 * @typedef {{
 *   activeSearchJobId: string | null,
 *   editingAddress: boolean,
 *   entries: Array<import("./fs_adapter.js").ExplorerEntry>,
 *   expandedChildren: Map<string, Array<import("./fs_adapter.js").ExplorerEntry>>,
 *   openWithApps: Array<SystemAppInfo>,
 *   openWithAppsEpoch: number,
 *   openWithAppsPath: string | null,
 *   refs: import("./file_browser_pane_view.js").PaneDomRefs | null,
 *   refreshEpoch: number,
 *   searchTimerId: ReturnType<typeof setTimeout> | null,
 *   selection: import("./kit/selection_engine.js").SelectionState,
 *   truncated: boolean,
 *   visibleRows: Array<import("./file_browser_pane_view.js").VisiblePaneRow>,
 *   watchId: string | null,
 *   watchedPath: string | null,
 * }} PaneRuntimeState
 */

/**
 * @typedef {{
 *   capabilities: import("./fs_adapter.js").ExplorerCapabilities,
 *   clipboard: { entries: Array<import("./fs_adapter.js").ExplorerEntry>, mode: "copy" | "cut" },
 *   config: import("./file_browser_model.js").NormalizedPluginConfig,
 *   configEpoch: number,
 *   leftFooterRefs: import("./file_browser_chrome_view.js").LeftFooterRefs | null,
 *   leftRefs: import("./file_browser_chrome_view.js").LeftPanelRefs | null,
 *   mountCleanups: Set<() => void>,
 *   panes: { left: PaneRuntimeState, right: PaneRuntimeState },
 *   places: Array<SystemPlaceEntry>,
 *   redoStack: Array<{ label: string, redo: () => Promise<void>, undo: () => Promise<void> }>,
 *   refreshTimerId: ReturnType<typeof setTimeout> | null,
 *   rightInspectorRefs: { body: HTMLElement, root: HTMLElement } | null,
 *   settingsRefs: import("./file_browser_chrome_view.js").SettingsRefs | null,
 *   statusNode: HTMLElement | null,
 *   undoStack: Array<{ label: string, redo: () => Promise<void>, undo: () => Promise<void> }>,
 *   workspace: import("./kit/split_workspace.js").SplitWorkspaceState,
 * }} ExplorerRuntimeState
 */

/**
 * @typedef {{
 *   actions: Record<string, any>,
 *   canGoBack: (paneId: ViewportPaneId) => boolean,
 *   canGoForward: (paneId: ViewportPaneId) => boolean,
 *   canGoUp: (paneId: ViewportPaneId) => boolean,
 *   disposeWatches: () => Promise<void>,
 *   handleFsChangedEvent: (envelope: unknown) => void,
 *   initialize: () => Promise<void>,
 *   isActiveOwner: () => boolean,
 *   isInteractionBlocked: () => boolean,
 *   loadConfigOptions: () => Promise<void>,
 *   refreshAllPanes: () => Promise<void>,
 *   refreshPane: (paneId: ViewportPaneId) => Promise<void>,
 *   scheduleRefresh: () => void,
 *   syncAllViews: () => void,
 *   syncSelectionView: (paneId?: ViewportPaneId | null) => void,
 *   syncShellTabs: () => void,
 * }} FileExplorerController
 */
