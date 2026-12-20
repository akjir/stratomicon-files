// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Core workspace controller for `stratomicon-files` managing monomorphic runtime state,
 * navigation rollback, split/tab lifecycle, vault resets, and persisted options.
 */

import { buildExplorerActions } from "./file_browser_actions.js";
import { createPaneLoader } from "./file_browser_loader.js";
import {
    cloneExplorerTabState,
    createExplorerLocation,
    createExplorerTabState,
    formatPluginError,
    getExplorerTabState,
    getLocationPath,
    getParentPath,
    getTabFocusPath,
    normalizeConfigOptions,
    normalizePathForCompare,
    normalizeViewMode,
    OPTION_HIDDEN_PLACES,
    OPTION_PINNED_PATHS,
    resolveImmediateChildPath,
    setTabFocusPath,
    VIEWPORT_ID,
} from "./file_browser_model.js";
import { createFileOperations } from "./file_browser_ops.js";
import { createFsAdapter } from "./fs_adapter.js";

/**
 * Clears any queued coalesced reactive refresh timers stored on `state`.
 * @param {ExplorerRuntimeState} state Mutable explorer state.
 */
export function clearRefreshTimer(state) {
    if (state.refreshTimerId !== null) {
        clearTimeout(state.refreshTimerId);
        state.refreshTimerId = null;
    }
    for (const paneId of /** @type {Array<ViewportPaneId>} */ (["left", "right"])) {
        const timerId = state.panes[paneId].fsRefreshTimerId;
        if (timerId !== null) {
            clearTimeout(timerId);
            state.panes[paneId].fsRefreshTimerId = null;
        }
    }
}

/**
 * Creates the monomorphic root state object for one plugin activation lifecycle.
 * @param {Readonly<StratomiconUiApi>} ui Host-provided `context.ui` namespace.
 * @returns {ExplorerRuntimeState}
 */
export function createInitialExplorerState(ui) {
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
        dirtyWhileInactive: false,
        entryMenuEpoch: 0,
        historyEpoch: 0,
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
        rightInspectorRefs: null,
        settingsRefs: null,
        startSplitApplied: false,
        statusNode: null,
        ui,
        undoStack: [],
        workspace: ui.splitWorkspace.createSplitWorkspace(
            createExplorerLocation({ kind: "directory", path: "", title: "Vault" }, "Vault"),
            {
                cloneLocationData: cloneExplorerLocationData,
                cloneTabState: (tabState) => cloneExplorerTabState(tabState),
                createTabState: () => createExplorerTabState(),
                defaultTitle: "Files",
                onNavigateTab: resetExplorerTabOnNavigate,
                tabIdPrefix: "sf-tab",
            }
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
 * Resolves the effective view mode for `paneId` (per-tab override or persisted default).
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {ViewportPaneId} paneId Target pane identifier.
 * @returns {"columns" | "grid" | "list"}
 */
export function resolvePaneViewMode(state, paneId) {
    const tab = state.ui.splitWorkspace.getActiveTab(state.workspace, paneId);
    const tabViewMode = tab ? getExplorerTabState(tab).viewMode : null;
    return tabViewMode ? normalizeViewMode(tabViewMode) : state.config.viewMode;
}

/**
 * Creates the explorer controller coordinating `fsAdapter`, `workspace`, `fileOps`, and `shell`.
 * @param {{
 *   context: ShellPluginContext,
 *   documentObject: Document,
 *   lifecycleSignal: AbortSignal,
 *   overlays: UiOverlayService,
 *   pluginId: string,
 *   renderAll: () => void,
 *   renderChromeOnly: () => void,
 *   renderPaneOnly?: (paneId: ViewportPaneId) => void,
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
        renderPaneOnly: renderSinglePaneView,
        renderSelectionOnly,
        state,
    } = options;
    const { config, globalObject, log, shell } = context;
    const { clearSelection } = state.ui.selection;
    const {
        activateTab,
        buildShellTabsPayload,
        canGoBack,
        canGoForward,
        closeOtherTabs,
        closeSplit,
        closeTab,
        getActiveTab,
        getPane,
        goBack,
        goForward,
        moveTab,
        navigateTab,
        openSplit,
        openTab,
    } = state.ui.splitWorkspace;
    const adapter = createFsAdapter(context);

    /** @type {(paneId: ViewportPaneId, tabId: string, event: MouseEvent) => void} */
    let tabContextMenuHandler = () => {};
    let initialized = false;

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
                defaultTitle: "Files",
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

    /** @param {ViewportPaneId} paneId */
    const renderPaneOnly = (paneId) => {
        if (lifecycleSignal.aborted) {
            return;
        }
        syncShellTabs();
        if (typeof renderSinglePaneView === "function") {
            renderSinglePaneView(paneId);
            return;
        }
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

    const loader = createPaneLoader({
        adapter,
        getSelected: (paneId) => getSelectedEntries(state, paneId),
        isActiveOwner,
        isInitialized: () => initialized,
        lifecycleSignal,
        logWarning,
        notifyStatus,
        renderPaneOnly,
        resolveViewMode: (paneId) => resolvePaneViewMode(state, paneId),
        state,
        syncSelectionView,
    });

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
        if (typeof config?.get !== "function" || lifecycleSignal.aborted) {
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

    const saveActiveTabFocusPath = (paneId) => {
        setTabFocusPath(
            state.ui.splitWorkspace,
            state.workspace,
            paneId,
            resolveCurrentFocusPath(state.panes[paneId].selection)
        );
    };

    const navigatePane = async (paneId, nextLocation) => {
        const activeTab = getActiveTab(state.workspace, paneId);
        const snapshot = snapshotTabAndSelection(activeTab, state.panes[paneId]);
        const previousLocation = activeTab?.location ?? null;
        state.entryMenuEpoch += 1;
        saveActiveTabFocusPath(paneId);
        loader.cancelPaneSearchJob(paneId);
        const targetLocation = createExplorerLocation(nextLocation, state.capabilities.homeLabel);
        const sameLocation = Boolean(
            previousLocation &&
                previousLocation.kind === targetLocation.kind &&
                normalizePathForCompare(getLocationPath(previousLocation), state.capabilities.mode) ===
                    normalizePathForCompare(getLocationPath(targetLocation), state.capabilities.mode)
        );
        const currentFocusPath = resolveCurrentFocusPath(state.panes[paneId].selection);
        state.panes[paneId].editingAddress = false;
        const navigatedTab = navigateTab(state.workspace, paneId, targetLocation);
        if (sameLocation && navigatedTab) {
            const tabState = getExplorerTabState(navigatedTab);
            tabState.searchQuery = "";
            tabState.searchOpen = false;
        }
        state.panes[paneId].pendingFocusPath = sameLocation
            ? currentFocusPath
            : resolveReturnFocusPath(previousLocation, targetLocation, state.capabilities, null);
        clearSelection(state.panes[paneId].selection);
        const outcome = await loader.refreshPane(paneId);
        if (outcome === "error" && !lifecycleSignal.aborted) {
            restoreTabAndSelection(activeTab, state.panes[paneId], snapshot);
            renderPaneOnly(paneId);
        }
    };

    const navigateHistory = async (paneId, direction) => {
        const activeTab = getActiveTab(state.workspace, paneId);
        const snapshot = snapshotTabAndSelection(activeTab, state.panes[paneId]);
        const previousLocation = activeTab?.location ?? null;
        saveActiveTabFocusPath(paneId);
        const moved =
            direction === "back" ? goBack(state.workspace, paneId) : goForward(state.workspace, paneId);
        if (!moved) {
            return;
        }
        state.entryMenuEpoch += 1;
        loader.cancelPaneSearchJob(paneId);
        state.panes[paneId].editingAddress = false;
        const nextLocation = getActiveTab(state.workspace, paneId)?.location ?? null;
        const savedFocusPath = getTabFocusPath(state.ui.splitWorkspace, state.workspace, paneId);
        state.panes[paneId].pendingFocusPath = resolveReturnFocusPath(
            previousLocation,
            nextLocation,
            state.capabilities,
            savedFocusPath
        );
        clearSelection(state.panes[paneId].selection);
        const outcome = await loader.refreshPane(paneId);
        if (outcome === "error" && !lifecycleSignal.aborted) {
            restoreTabAndSelection(activeTab, state.panes[paneId], snapshot);
            renderPaneOnly(paneId);
        }
    };

    /**
     * Requests a vertical split transition from App Shell while owning the active Viewport.
     * @param {boolean} desiredSplit Desired split state.
     * @param {ViewportPaneId} [focusTarget] Pane receiving focus.
     * @returns {boolean}
     */
    const syncSplitWithShell = (desiredSplit, focusTarget = "right") => {
        if (!isActiveOwner() || typeof shell.setViewportSplit !== "function") {
            return true;
        }
        return shell.setViewportSplit(desiredSplit, { focusPane: focusTarget }) !== false;
    };

    const focusPane = (paneId) => {
        if (paneId === "right" && !state.workspace.split) {
            return;
        }
        if (state.workspace.focusedPaneId === paneId) {
            return;
        }
        state.workspace.focusedPaneId = paneId;
        if (isActiveOwner()) {
            shell.setFocusedViewportPane?.(paneId);
        }
        renderChromeOnly();
    };

    const handleToggleSplit = async (optionalRightLocation = null) => {
        state.entryMenuEpoch += 1;
        if (state.workspace.split) {
            closeSplit(state.workspace, "left");
            await loader.releaseRightPaneResources();
            if (lifecycleSignal.aborted) {
                return;
            }
            syncSplitWithShell(false, "left");
            syncAllViews();
            return;
        }
        const rightLoc = optionalRightLocation
            ? createExplorerLocation(optionalRightLocation, state.capabilities.homeLabel)
            : null;
        openSplit(state.workspace, rightLoc);
        const accepted = syncSplitWithShell(true, "right");
        if (!accepted) {
            closeSplit(state.workspace, "left");
            return;
        }
        if (!lifecycleSignal.aborted) {
            await loader.refreshPane("right");
        }
    };

    const handleCloseSplitPane = async (paneId) => {
        if (!state.workspace.split) {
            return;
        }
        state.entryMenuEpoch += 1;
        saveActiveTabFocusPath("left");
        saveActiveTabFocusPath("right");
        closeSplit(state.workspace, paneId === "left" ? "right" : "left");
        if (paneId === "left") {
            loader.cancelPaneSearchJob("left");
            state.panes.left.editingAddress = false;
            state.panes.left.pendingFocusPath = getTabFocusPath(
                state.ui.splitWorkspace,
                state.workspace,
                "left"
            );
            clearSelection(state.panes.left.selection);
        }
        await loader.releaseRightPaneResources();
        if (lifecycleSignal.aborted) {
            return;
        }
        syncSplitWithShell(false, "left");
        await loader.refreshPane("left");
    };

    const handleActivateTab = async (paneId, tabId) => {
        const currentTab = getActiveTab(state.workspace, paneId);
        if (currentTab?.id === tabId) {
            focusPane(paneId);
            return;
        }
        state.entryMenuEpoch += 1;
        saveActiveTabFocusPath(paneId);
        if (activateTab(state.workspace, paneId, tabId)) {
            loader.cancelPaneSearchJob(paneId);
            state.panes[paneId].editingAddress = false;
            state.panes[paneId].pendingFocusPath = getTabFocusPath(
                state.ui.splitWorkspace,
                state.workspace,
                paneId
            );
            clearSelection(state.panes[paneId].selection);
            await loader.refreshPane(paneId);
        }
    };

    const handleNewTab = async (paneId, location = null) => {
        state.entryMenuEpoch += 1;
        saveActiveTabFocusPath(paneId);
        const normalized = location
            ? createExplorerLocation(location, state.capabilities.homeLabel)
            : null;
        const resolvedPaneId = paneId === "right" && state.workspace.split ? "right" : "left";
        loader.cancelPaneSearchJob(resolvedPaneId);
        state.panes[resolvedPaneId].editingAddress = false;
        openTab(state.workspace, resolvedPaneId, normalized);
        state.panes[resolvedPaneId].pendingFocusPath = null;
        clearSelection(state.panes[resolvedPaneId].selection);
        await loader.refreshPane(resolvedPaneId);
    };

    const handleCloseTab = async (paneId, tabId) => {
        const previousActiveTabId = getActiveTab(state.workspace, paneId)?.id ?? null;
        const outcome = closeTab(state.workspace, paneId, tabId, state.workspace.defaultLocation);
        if (!outcome.closed) {
            return;
        }
        state.entryMenuEpoch += 1;
        if (outcome.splitChanged) {
            if (!state.workspace.split) {
                await loader.releaseRightPaneResources();
                if (lifecycleSignal.aborted) {
                    return;
                }
            }
            loader.cancelPaneSearchJob("left");
            state.panes.left.editingAddress = false;
            state.panes.left.pendingFocusPath = getTabFocusPath(
                state.ui.splitWorkspace,
                state.workspace,
                "left"
            );
            clearSelection(state.panes.left.selection);
            syncSplitWithShell(state.workspace.split, state.workspace.focusedPaneId);
        } else if (previousActiveTabId === tabId) {
            loader.cancelPaneSearchJob(paneId);
            state.panes[paneId].editingAddress = false;
            state.panes[paneId].pendingFocusPath = getTabFocusPath(
                state.ui.splitWorkspace,
                state.workspace,
                paneId
            );
            clearSelection(state.panes[paneId].selection);
        }
        await loader.refreshAllPanes();
    };

    const handleCloseOtherTabs = async (paneId, keepTabId) => {
        const pane = getPane(state.workspace, paneId);
        const previousActiveTabId = pane?.activeTabId ?? null;
        if (!closeOtherTabs(state.workspace, paneId, keepTabId)) {
            return;
        }
        state.entryMenuEpoch += 1;
        if (previousActiveTabId !== keepTabId) {
            loader.cancelPaneSearchJob(paneId);
            state.panes[paneId].editingAddress = false;
            state.panes[paneId].pendingFocusPath = getTabFocusPath(
                state.ui.splitWorkspace,
                state.workspace,
                paneId
            );
            clearSelection(state.panes[paneId].selection);
        }
        await loader.refreshPane(paneId);
    };

    const handleMoveTab = async (moveRequest) => {
        saveActiveTabFocusPath("left");
        if (state.workspace.split) {
            saveActiveTabFocusPath("right");
        }
        const outcome = moveTab(state.workspace, moveRequest);
        if (!outcome.moved) {
            return;
        }
        state.entryMenuEpoch += 1;
        for (const paneId of /** @type {Array<ViewportPaneId>} */ (["left", "right"])) {
            loader.cancelPaneSearchJob(paneId);
            state.panes[paneId].editingAddress = false;
            state.panes[paneId].pendingFocusPath = getTabFocusPath(
                state.ui.splitWorkspace,
                state.workspace,
                paneId
            );
            clearSelection(state.panes[paneId].selection);
        }
        if (outcome.splitChanged) {
            if (!state.workspace.split) {
                await loader.releaseRightPaneResources();
                if (lifecycleSignal.aborted) {
                    return;
                }
            }
            syncSplitWithShell(state.workspace.split, state.workspace.focusedPaneId);
        }
        await loader.refreshAllPanes();
    };

    const handleTogglePin = async (dirPath) => {
        if (!dirPath) {
            return;
        }
        const mode = state.capabilities.mode;
        const targetNorm = normalizePathForCompare(dirPath, mode);
        const exists = state.config.pinnedPaths.some(
            (item) => normalizePathForCompare(item, mode) === targetNorm
        );
        const nextPins = exists
            ? state.config.pinnedPaths.filter((item) => normalizePathForCompare(item, mode) !== targetNorm)
            : [...state.config.pinnedPaths, dirPath];
        state.config.pinnedPaths = nextPins;
        await persistOption(OPTION_PINNED_PATHS, nextPins);
        if (lifecycleSignal.aborted) {
            return;
        }
        await loader.refreshPlaces();
        if (!lifecycleSignal.aborted) {
            syncSelectionView(null);
        }
    };

    const handleHidePlace = async (placePath) => {
        if (!placePath) {
            return;
        }
        const mode = state.capabilities.mode;
        const targetNorm = normalizePathForCompare(placePath, mode);
        if (state.config.hiddenPlaces.some((item) => normalizePathForCompare(item, mode) === targetNorm)) {
            return;
        }
        state.config.hiddenPlaces = [...state.config.hiddenPlaces, placePath];
        await persistOption(OPTION_HIDDEN_PLACES, state.config.hiddenPlaces);
        if (lifecycleSignal.aborted) {
            return;
        }
        await loader.refreshPlaces();
        if (!lifecycleSignal.aborted) {
            syncSelectionView(null);
        }
    };

    /** @param {{ clearPlaces?: boolean, resetTabsToRoot?: boolean }} [resetOptions] */
    const resetForVaultChange = (resetOptions = {}) => {
        const { clearPlaces = true, resetTabsToRoot = true } = resetOptions;
        clearRefreshTimer(state);
        state.historyEpoch += 1;
        state.placesEpoch += 1;
        state.entryMenuEpoch += 1;
        state.clipboard = { entries: [], mode: "copy" };
        state.undoStack.length = 0;
        state.redoStack.length = 0;
        if (clearPlaces) {
            state.places = [];
        }
        for (const paneId of /** @type {Array<ViewportPaneId>} */ (["left", "right"])) {
            loader.cancelPaneSearchJob(paneId);
            resetPaneRuntimeState(state.panes[paneId], clearSelection);
        }
        if (resetTabsToRoot) {
            const rootLocation = state.workspace.defaultLocation;
            navigateTab(state.workspace, "left", rootLocation, { replaceHistory: true });
            if (state.workspace.split) {
                navigateTab(state.workspace, "right", rootLocation, { replaceHistory: true });
            }
        }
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
        refreshAllPanes: loader.refreshAllPanes,
        shell,
        state,
    });

    const builtActions = buildExplorerActions({
        adapter,
        cancelPaneSearchJob: loader.cancelPaneSearchJob,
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
        navigateHistory,
        navigatePane,
        notifyStatus,
        overlays,
        persistOption,
        rebuildAllRows: loader.rebuildAllRows,
        refreshAllPanes: loader.refreshAllPanes,
        refreshInspectorApps: loader.refreshInspectorApps,
        refreshPane: loader.refreshPane,
        refreshPlaces: loader.refreshPlaces,
        renderPaneOnly,
        resolveViewMode: (paneId) => resolvePaneViewMode(state, paneId),
        schedulePaneSearch: loader.schedulePaneSearch,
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
                    getParentPath(getLocationPath(tab.location), state.capabilities.mode) !== null
            );
        },
        disposeWatches: loader.disposeWatches,
        handleFsChangedEvent: loader.handleFsChangedEvent,
        initialize: async () => {
            state.capabilities = await adapter.getCapabilities();
            if (lifecycleSignal.aborted) {
                return;
            }
            await loadConfigOptions();
            if (lifecycleSignal.aborted) {
                return;
            }
            const homeLocation = createExplorerLocation(
                {
                    kind: "directory",
                    path: state.capabilities.homePath,
                    title: state.capabilities.homeLabel,
                    tooltip: state.capabilities.homePath || state.capabilities.homeLabel,
                },
                state.capabilities.homeLabel
            );
            state.workspace.defaultLocation = homeLocation;
            navigateTab(state.workspace, "left", homeLocation, { replaceHistory: true });
            initialized = true;
            await loader.refreshAllPanes();
        },
        isActiveOwner,
        isInteractionBlocked,
        loadConfigOptions,
        refreshAllPanes: loader.refreshAllPanes,
        refreshInspectorApps: loader.refreshInspectorApps,
        refreshPane: loader.refreshPane,
        releaseRightPaneResources: loader.releaseRightPaneResources,
        resetForVaultChange,
        scheduleRefresh: loader.scheduleRefresh,
        syncAllViews,
        syncSelectionView,
        syncShellTabs,
    };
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
 * Resets transient explorer tab state when `splitWorkspace` navigates, steps history, or reuses a tab.
 * @param {UiWorkspaceTab} tab Mutated workspace tab.
 * @param {UiWorkspaceLocation} _location Target location.
 * @param {"back" | "forward" | "navigate" | "reuse"} reason Navigation reason.
 */
function resetExplorerTabOnNavigate(tab, _location, reason) {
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
function resetPaneRuntimeState(paneState, clearSelection) {
    paneState.refreshEpoch += 1;
    paneState.openWithAppsEpoch += 1;
    paneState.editingAddress = false;
    paneState.entries = [];
    paneState.visibleRows = [];
    paneState.expandedChildren.clear();
    paneState.openWithApps = [];
    paneState.openWithAppsPath = null;
    paneState.pendingFocusPath = null;
    paneState.selectedOpenWithAppId = null;
    paneState.truncated = false;
    clearSelection(paneState.selection);
}

/**
 * Returns the active cursor path, or the first selected entry path when no cursor is set.
 * @param {UiSelectionState} selection Pane selection state.
 * @returns {string | null}
 */
function resolveCurrentFocusPath(selection) {
    if (selection.cursorId !== null) {
        return selection.cursorId;
    }
    for (const id of selection.selectedIds) {
        return id;
    }
    return null;
}

/**
 * Determines which entry should receive focus when navigating from `previousLocation` to `targetLocation`.
 * @param {UiWorkspaceLocation | null} previousLocation Departed location.
 * @param {UiWorkspaceLocation | null} targetLocation Destination location.
 * @param {import("./fs_adapter.js").ExplorerCapabilities} capabilities Active filesystem capabilities.
 * @param {string | null} fallbackFocusPath Remembered history focus path when not leaving a child folder.
 * @returns {string | null}
 */
function resolveReturnFocusPath(previousLocation, targetLocation, capabilities, fallbackFocusPath) {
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
function restoreTabAndSelection(tab, paneState, snapshot) {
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
function snapshotTabAndSelection(tab, paneState) {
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
 *   dirtyWhileInactive: boolean,
 *   entryMenuEpoch: number,
 *   historyEpoch: number,
 *   leftFooterRefs: import("./file_browser_chrome_view.js").LeftFooterRefs | null,
 *   leftRefs: import("./file_browser_chrome_view.js").LeftPanelRefs | null,
 *   mountCleanups: Set<() => void>,
 *   panes: { left: PaneRuntimeState, right: PaneRuntimeState },
 *   places: Array<SystemPlaceEntry>,
 *   placesEpoch: number,
 *   redoStack: Array<{ label: string, redo: () => Promise<void>, undo: () => Promise<void> }>,
 *   refreshTimerId: ReturnType<typeof setTimeout> | null,
 *   rightInspectorRefs: { body: HTMLElement, root: HTMLElement } | null,
 *   settingsRefs: import("./file_browser_chrome_view.js").SettingsRefs | null,
 *   startSplitApplied: boolean,
 *   statusNode: HTMLElement | null,
 *   ui: Readonly<StratomiconUiApi>,
 *   undoStack: Array<{ label: string, redo: () => Promise<void>, undo: () => Promise<void> }>,
 *   workspace: UiSplitWorkspaceState,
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
 *   refreshInspectorApps: (paneId: ViewportPaneId) => Promise<boolean>,
 *   refreshPane: (paneId: ViewportPaneId) => Promise<"aborted" | "error" | "ok">,
 *   releaseRightPaneResources: () => Promise<void>,
 *   resetForVaultChange: (options?: { clearPlaces?: boolean, resetTabsToRoot?: boolean }) => void,
 *   scheduleRefresh: () => void,
 *   syncAllViews: () => void,
 *   syncSelectionView: (paneId?: ViewportPaneId | null) => void,
 *   syncShellTabs: () => void,
 * }} FileExplorerController
 */
