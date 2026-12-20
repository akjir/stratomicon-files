// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Core workspace controller for `stratomicon-files` coordinating `fsAdapter`, `workspace`,
 * navigation rollback, split/tab lifecycle, vault resets, session restore, and memory trimming.
 */

import { buildExplorerActions } from "./file_browser_actions.js";
import { createPaneLoader } from "./file_browser_loader.js";
import {
    createExplorerLocation, formatPluginError, getExplorerTabState, getLocationPath,
    getParentPath, getTabFocusPath, normalizePathForCompare, setTabFocusPath, VIEWPORT_ID,
} from "./file_browser_model.js";
import { createFileOperations } from "./file_browser_ops.js";
import {
    hideSidebarPlace, invalidateSessionPersistEpoch, loadNormalizedConfigOptions, persistConfigOption,
    pinSidebarFolders, reorderSidebarPinnedPath, resolveValidatedSessionRestore, scheduleSessionPersist,
    setRestoreSessionPreference, toggleSidebarPin,
} from "./file_browser_session.js";
import {
    clearRefreshTimer, createInitialExplorerState, createPaneRuntimeState, getSelectedEntries,
    resetPaneRuntimeState, resolveCurrentFocusPath, resolvePaneViewMode, resolveReturnFocusPath,
    restoreTabAndSelection, snapshotTabAndSelection, trimPaneRuntimeCaches,
} from "./file_browser_state.js";
import { createFsAdapter } from "./fs_adapter.js";

export { clearRefreshTimer, createInitialExplorerState, createPaneRuntimeState, getSelectedEntries, resolvePaneViewMode };

/**
 * Creates the explorer controller coordinating `fsAdapter`, `workspace`, `fileOps`, and `shell`.
 * @param {ControllerOptions} options Controller dependencies.
 * @returns {FileExplorerController}
 */
export function createFileExplorerController(options) {
    const {
        context, documentObject, lifecycleSignal, onResetTypeahead, overlays, pluginId, renderAll,
        renderChromeOnly, renderPaneOnly: renderSinglePaneView, renderSelectionOnly, state,
    } = options;
    const { config, globalObject, log, shell } = context;
    const { clearSelection } = state.ui.selection;
    const { buildShellTabsPayload, canGoBack, canGoForward, getActiveTab, navigateTab } = state.ui.splitWorkspace;
    const adapter = createFsAdapter(context);
    const resetTypeahead = typeof onResetTypeahead === "function" ? onResetTypeahead : () => {};

    /** @type {(paneId: ViewportPaneId, tabId: string, event: MouseEvent) => void} */
    let tabContextMenuHandler = () => {};
    let initialized = false;

    const isActiveOwner = () => shell.getActiveViewportId() === VIEWPORT_ID;
    const isInteractionBlocked = () => !isActiveOwner() || Boolean(shell.isModalOpen?.()) || overlays.isModalOpen();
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
                onActivate: (paneId, tabId) => void handleActivateTab(runtime, paneId, tabId),
                onClose: (paneId, tabId) => void handleCloseTab(runtime, paneId, tabId),
                onContextMenu: (paneId, tabId, event) => tabContextMenuHandler(paneId, tabId, event),
                onMoveTab: (moveRequest) => void handleMoveTab(runtime, moveRequest),
                onNewTab: (paneId) => void handleNewTab(runtime, paneId),
            })
        );
    };
    const syncAllViews = () => {
        syncShellTabs();
        renderAll();
    };
    const renderPaneOnly = (paneId) => {
        if (lifecycleSignal.aborted) {
            return;
        }
        syncShellTabs();
        if (typeof renderSinglePaneView === "function") {
            renderSinglePaneView(paneId);
        } else {
            renderAll();
        }
    };
    const syncSelectionView = (paneId = null) => {
        if (lifecycleSignal.aborted) {
            return;
        }
        if (typeof renderSelectionOnly === "function") {
            renderSelectionOnly(paneId);
        } else {
            syncAllViews();
        }
    };

    const getSelected = (paneId) => getSelectedEntries(state, paneId);
    const resolveViewMode = (paneId) => resolvePaneViewMode(state, paneId);
    const loader = createPaneLoader({
        adapter, getSelected, isActiveOwner, isInitialized: () => initialized, lifecycleSignal,
        logWarning, notifyStatus, renderPaneOnly, resolveViewMode, state, syncSelectionView,
    });

    /** @type {ControllerRuntime} */
    const runtime = {
        clearSelection,
        focusPane: (paneId) => focusExplorerPane(runtime, paneId),
        isActiveOwner, lifecycleSignal, loader, notifyStatus,
        persistOption: (key, value) => persistConfigOption(config, key, value, logWarning),
        renderChromeOnly, renderPaneOnly, resetTypeahead, shell, state, syncAllViews, syncSelectionView,
    };

    const loadConfigOptions = () => loadNormalizedConfigOptions(config, state, pluginId, lifecycleSignal, logWarning);
    const navigatePane = (paneId, nextLocation, navigationOptions = {}) =>
        runNavigatePane(runtime, paneId, nextLocation, navigationOptions);
    const navigateHistory = (paneId, direction) => runNavigateHistory(runtime, paneId, direction);

    const {
        cancelPaneSearchJob, disposeWatches, handleFsChangedEvent, rebuildAllRows,
        refreshAllPanes, refreshInspectorApps, refreshPane, refreshPlaces,
        releaseRightPaneResources, schedulePaneSearch, scheduleRefresh,
    } = loader;
    const fileOps = createFileOperations({
        adapter, documentObject, getSelected, globalObject, lifecycleSignal, navigatePane,
        notifyStatus, overlays, refreshAllPanes, shell, state,
    });

    const builtActions = buildExplorerActions({
        adapter, cancelPaneSearchJob, documentObject, fileOps, focusPane: runtime.focusPane, getSelected,
        handleActivateTab: (paneId, tabId) => handleActivateTab(runtime, paneId, tabId),
        handleCloseOtherTabs: (paneId, keepTabId) => handleCloseOtherTabs(runtime, paneId, keepTabId),
        handleCloseSplitPane: (paneId) => handleCloseSplitPane(runtime, paneId),
        handleCloseTab: (paneId, tabId) => handleCloseTab(runtime, paneId, tabId),
        handleHidePlace: (placePath) => hideSidebarPlace(runtime, placePath),
        handleMoveTab: (moveRequest) => handleMoveTab(runtime, moveRequest),
        handleNewTab: (paneId, location) => handleNewTab(runtime, paneId, location),
        handlePinFolders: (paths) => pinSidebarFolders(runtime, paths),
        handleReorderPinnedPath: (draggedPath, targetPath, position) =>
            reorderSidebarPinnedPath(runtime, draggedPath, targetPath, position),
        handleSetRestoreSession: (nextValue) => setRestoreSessionPreference(runtime, nextValue),
        handleTogglePin: (directoryPath) => toggleSidebarPin(runtime, directoryPath),
        handleToggleSplit: (optionalRightLocation) => handleToggleSplit(runtime, optionalRightLocation),
        isActiveOwner, lifecycleSignal, navigateHistory, navigatePane, notifyStatus, overlays,
        persistOption: runtime.persistOption, rebuildAllRows, refreshAllPanes, refreshInspectorApps,
        refreshPane, refreshPlaces, renderPaneOnly, resolveViewMode, schedulePaneSearch, shell, state,
        syncAllViews, syncSelectionView,
    });
    tabContextMenuHandler = builtActions.openTabContextMenu;

    return {
        actions: builtActions.actions,
        canGoBack: (paneId) => canGoBack(getActiveTab(state.workspace, paneId)),
        canGoForward: (paneId) => canGoForward(getActiveTab(state.workspace, paneId)),
        canGoUp: (paneId) => {
            const tab = getActiveTab(state.workspace, paneId);
            return Boolean(
                tab?.location.kind === "directory" &&
                    getParentPath(getLocationPath(tab.location), state.capabilities.mode) !== null
            );
        },
        disposeWatches, handleFsChangedEvent,
        initialize: () => initializeExplorer(runtime, adapter, loadConfigOptions, () => { initialized = true; }),
        isActiveOwner, isInteractionBlocked, loadConfigOptions, refreshAllPanes,
        refreshInspectorApps, refreshPane, releaseRightPaneResources,
        resetForVaultChange: (resetOptions = {}) =>
            applyResetForVaultChange(state, loader, clearSelection, navigateTab, resetTypeahead, resetOptions),
        scheduleRefresh, syncAllViews, syncSelectionView, syncShellTabs,
        trimMemory: () => trimExplorerMemory(runtime),
    };
}

/**
 * Resets explorer runtime state, undo/redo stacks, clipboard, watches, and tabs across vault switches.
 * @param {ExplorerRuntimeState} state Mutable explorer state.
 * @param {import("./file_browser_loader.js").PaneLoaderApi} loader Pane loader coordinator.
 * @param {StratomiconUiSelectionApi["clearSelection"]} clearSelection Host selection helper.
 * @param {StratomiconUiSplitWorkspaceApi["navigateTab"]} navigateTab Workspace navigation helper.
 * @param {() => void} resetTypeahead Type-ahead reset callback.
 * @param {{ clearPlaces?: boolean, resetTabsToRoot?: boolean }} resetOptions Reset options.
 */
function applyResetForVaultChange(state, loader, clearSelection, navigateTab, resetTypeahead, resetOptions) {
    const { clearPlaces = true, resetTabsToRoot = true } = resetOptions;
    clearRefreshTimer(state);
    invalidateSessionPersistEpoch(state);
    resetTypeahead();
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
}

/**
 * Returns true when two workspace locations point to the same kind and normalized path.
 * @param {UiWorkspaceLocation | null} previousLocation Previous location.
 * @param {UiWorkspaceLocation} targetLocation Candidate target location.
 * @param {"system" | "vault"} mode Path comparison mode.
 * @returns {boolean}
 */
function areLocationsEqual(previousLocation, targetLocation, mode) {
    return Boolean(
        previousLocation?.kind === targetLocation.kind &&
            normalizePathForCompare(getLocationPath(previousLocation), mode) ===
                normalizePathForCompare(getLocationPath(targetLocation), mode)
    );
}

/**
 * Focuses `paneId` when mounted and informs App Shell while owning the active Viewport.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 */
function focusExplorerPane(runtime, paneId) {
    const { isActiveOwner, renderChromeOnly, shell, state } = runtime;
    if ((paneId === "right" && !state.workspace.split) || state.workspace.focusedPaneId === paneId) {
        return;
    }
    state.workspace.focusedPaneId = paneId;
    if (isActiveOwner()) {
        shell.setFocusedViewportPane?.(paneId);
    }
    renderChromeOnly();
}

/**
 * Activates `tabId` inside `paneId`, preserving focus history and reloading the pane.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {string} tabId Tab identifier.
 */
async function handleActivateTab(runtime, paneId, tabId) {
    const { loader, state } = runtime;
    if (state.ui.splitWorkspace.getActiveTab(state.workspace, paneId)?.id === tabId) {
        runtime.focusPane(paneId);
        return;
    }
    state.entryMenuEpoch += 1;
    saveActiveTabFocusPath(state, paneId);
    if (state.ui.splitWorkspace.activateTab(state.workspace, paneId, tabId)) {
        preparePaneForTabSwitch(runtime, paneId);
        const outcome = await loader.refreshPane(paneId);
        if (outcome === "ok") {
            scheduleSessionPersist(runtime);
        }
    }
}

/**
 * Closes all tabs in `paneId` except `keepTabId`.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {string} keepTabId Tab identifier to preserve.
 */
async function handleCloseOtherTabs(runtime, paneId, keepTabId) {
    const { loader, state } = runtime;
    const previousActiveTabId = state.ui.splitWorkspace.getPane(state.workspace, paneId)?.activeTabId ?? null;
    if (!state.ui.splitWorkspace.closeOtherTabs(state.workspace, paneId, keepTabId)) {
        return;
    }
    state.entryMenuEpoch += 1;
    if (previousActiveTabId !== keepTabId) {
        preparePaneForTabSwitch(runtime, paneId);
    }
    const outcome = await loader.refreshPane(paneId);
    if (outcome === "ok") {
        scheduleSessionPersist(runtime);
    }
}

/**
 * Closes the specified split pane while keeping the opposite pane's tabs in single-pane mode.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ViewportPaneId} paneId Closed pane identifier.
 */
async function handleCloseSplitPane(runtime, paneId) {
    const { lifecycleSignal, loader, state } = runtime;
    if (!state.workspace.split) {
        return;
    }
    state.entryMenuEpoch += 1;
    saveActiveTabFocusPath(state, "left");
    saveActiveTabFocusPath(state, "right");
    state.ui.splitWorkspace.closeSplit(state.workspace, paneId === "left" ? "right" : "left");
    if (paneId === "left") {
        preparePaneForTabSwitch(runtime, "left");
    }
    await loader.releaseRightPaneResources();
    if (lifecycleSignal.aborted) {
        return;
    }
    syncSplitWithShell(runtime, false, "left");
    await loader.refreshPane("left");
    if (!lifecycleSignal.aborted) {
        scheduleSessionPersist(runtime);
    }
}

/**
 * Closes one tab in `paneId`, collapsing the split when the last tab in a split pane closes.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ViewportPaneId} paneId Owning pane.
 * @param {string} tabId Tab identifier.
 */
async function handleCloseTab(runtime, paneId, tabId) {
    const { lifecycleSignal, loader, resetTypeahead, state } = runtime;
    const previousActiveTabId = state.ui.splitWorkspace.getActiveTab(state.workspace, paneId)?.id ?? null;
    if (state.workspace.split && paneId === "left") {
        saveActiveTabFocusPath(state, "right");
    }
    const outcome = state.ui.splitWorkspace.closeTab(state.workspace, paneId, tabId, state.workspace.defaultLocation);
    if (!outcome.closed) {
        return;
    }
    state.entryMenuEpoch += 1;
    if (outcome.splitChanged) {
        resetTypeahead();
        if (!(await releaseCollapsedRightPane(runtime))) {
            return;
        }
        if (paneId === "left") {
            preparePaneForTabSwitch(runtime, "left");
        }
        syncSplitWithShell(runtime, state.workspace.split, state.workspace.focusedPaneId);
    } else if (previousActiveTabId === tabId) {
        preparePaneForTabSwitch(runtime, paneId);
    }
    await loader.refreshAllPanes();
    if (!lifecycleSignal.aborted) {
        scheduleSessionPersist(runtime);
    }
}

/**
 * Reorders or moves a tab between panes and reconciles split state.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ShellTabMoveRequest} moveRequest Tab move descriptor.
 */
async function handleMoveTab(runtime, moveRequest) {
    const { lifecycleSignal, loader, resetTypeahead, state, syncAllViews } = runtime;
    saveActiveTabFocusPath(state, "left");
    if (state.workspace.split) {
        saveActiveTabFocusPath(state, "right");
    }
    const preMoveSnapshot = snapshotWorkspaceForMove(state.workspace);
    const outcome = state.ui.splitWorkspace.moveTab(state.workspace, moveRequest);
    if (!outcome.moved) {
        return;
    }
    if (outcome.splitChanged && state.workspace.split && !syncSplitWithShell(runtime, true, state.workspace.focusedPaneId)) {
        restoreWorkspaceFromMoveSnapshot(state.workspace, preMoveSnapshot);
        syncAllViews();
        return;
    }
    state.entryMenuEpoch += 1;
    if (outcome.splitChanged && !state.workspace.split) {
        if (!(await releaseCollapsedRightPane(runtime))) {
            return;
        }
        syncSplitWithShell(runtime, false, state.workspace.focusedPaneId);
    }
    const leftActiveChanged = state.workspace.panes.left.activeTabId !== preMoveSnapshot.leftActiveTabId;
    const previousRightActiveId = preMoveSnapshot.split ? preMoveSnapshot.rightActiveTabId : null;
    const rightActiveChanged =
        state.workspace.split && state.workspace.panes.right.activeTabId !== previousRightActiveId;
    if (leftActiveChanged) {
        preparePaneForTabSwitch(runtime, "left");
    }
    if (rightActiveChanged) {
        preparePaneForTabSwitch(runtime, "right");
    }
    if (outcome.splitChanged && !leftActiveChanged && !rightActiveChanged) {
        resetTypeahead();
    }
    if (leftActiveChanged && rightActiveChanged) {
        await loader.refreshAllPanes();
    } else if (leftActiveChanged) {
        await loader.refreshPane("left");
    } else if (rightActiveChanged) {
        await loader.refreshPane("right");
    } else {
        syncAllViews();
    }
    if (!lifecycleSignal.aborted) {
        scheduleSessionPersist(runtime);
    }
}

/**
 * Opens a new tab in `paneId` at `location` (or cloned from the active tab).
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {UiWorkspaceLocationInput | null} [location] Optional initial location.
 */
async function handleNewTab(runtime, paneId, location = null) {
    const { loader, state } = runtime;
    state.entryMenuEpoch += 1;
    saveActiveTabFocusPath(state, paneId);
    const normalized = location ? createExplorerLocation(location, state.capabilities.homeLabel) : null;
    const resolvedPaneId = paneId === "right" && state.workspace.split ? "right" : "left";
    state.ui.splitWorkspace.openTab(state.workspace, resolvedPaneId, normalized);
    preparePaneForTabSwitch(runtime, resolvedPaneId, false);
    const outcome = await loader.refreshPane(resolvedPaneId);
    if (outcome === "ok") {
        scheduleSessionPersist(runtime);
    }
}

/**
 * Toggles vertical split mode between single-pane and dual-pane views.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {UiWorkspaceLocationInput | null} [optionalRightLocation] Optional initial right-pane location.
 */
async function handleToggleSplit(runtime, optionalRightLocation = null) {
    const { lifecycleSignal, loader, resetTypeahead, state, syncAllViews } = runtime;
    state.entryMenuEpoch += 1;
    resetTypeahead();
    if (state.workspace.split) {
        state.ui.splitWorkspace.closeSplit(state.workspace, "left");
        await loader.releaseRightPaneResources();
        if (lifecycleSignal.aborted) {
            return;
        }
        syncSplitWithShell(runtime, false, "left");
        syncAllViews();
        scheduleSessionPersist(runtime);
        return;
    }
    const rightLocation = optionalRightLocation
        ? createExplorerLocation(optionalRightLocation, state.capabilities.homeLabel)
        : null;
    state.ui.splitWorkspace.openSplit(state.workspace, rightLocation);
    if (!syncSplitWithShell(runtime, true, "right")) {
        state.ui.splitWorkspace.closeSplit(state.workspace, "left");
        return;
    }
    if (!lifecycleSignal.aborted) {
        await loader.refreshPane("right");
        if (!lifecycleSignal.aborted) {
            scheduleSessionPersist(runtime);
        }
    }
}

/**
 * Discovers host capabilities, loads config, restores any validated session, and runs the initial refresh.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {() => Promise<void>} loadConfigOptions Normalized config loader callback.
 * @param {() => void} markInitialized Callback marking the controller initialized.
 */
async function initializeExplorer(runtime, adapter, loadConfigOptions, markInitialized) {
    const { isActiveOwner, lifecycleSignal, loader, state } = runtime;
    state.capabilities = await adapter.getCapabilities();
    if (lifecycleSignal.aborted) {
        return;
    }
    await loadConfigOptions();
    if (lifecycleSignal.aborted) {
        return;
    }
    const { homeLabel, homePath } = state.capabilities;
    const homeLocation = createExplorerLocation(
        { kind: "directory", path: homePath, title: homeLabel, tooltip: homePath || homeLabel },
        homeLabel
    );
    state.workspace.defaultLocation = homeLocation;
    const restoredSession = await resolveValidatedSessionRestore(adapter, state, homeLocation, lifecycleSignal);
    if (lifecycleSignal.aborted) {
        return;
    }
    state.ui.splitWorkspace.navigateTab(state.workspace, "left", restoredSession.leftLocation, { replaceHistory: true });
    if (restoredSession.shouldSplit) {
        state.ui.splitWorkspace.openSplit(state.workspace, restoredSession.rightLocation ?? homeLocation);
        state.workspace.focusedPaneId = "left";
        state.startSplitApplied = true;
        state.sessionRestoreApplied = true;
        if (isActiveOwner() && !syncSplitWithShell(runtime, true, "left")) {
            state.ui.splitWorkspace.closeSplit(state.workspace, "left");
        }
    } else if (restoredSession.restored) {
        state.sessionRestoreApplied = true;
    }
    markInitialized();
    await loader.refreshAllPanes();
}

/**
 * Cancels active search, closes address editing, resets selection, and prepares pending focus before a tab switch.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {boolean} [restoreSavedFocus] Whether to restore the tab's saved history focus path.
 */
function preparePaneForTabSwitch(runtime, paneId, restoreSavedFocus = true) {
    const { clearSelection, loader, resetTypeahead, state } = runtime;
    resetTypeahead();
    loader.cancelPaneSearchJob(paneId);
    state.panes[paneId].editingAddress = false;
    state.panes[paneId].pendingFocusPath = restoreSavedFocus
        ? getTabFocusPath(state.ui.splitWorkspace, state.workspace, paneId)
        : null;
    clearSelection(state.panes[paneId].selection);
}

/**
 * Releases right-pane watchers and runtime state when a split transition collapses to single-pane mode.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @returns {Promise<boolean>}
 */
async function releaseCollapsedRightPane(runtime) {
    if (!runtime.state.workspace.split) {
        await runtime.loader.releaseRightPaneResources();
    }
    return !runtime.lifecycleSignal.aborted;
}

/**
 * Steps tab navigation history backward or forward with automatic rollback if directory loading fails.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {"back" | "forward"} direction History direction.
 */
async function runNavigateHistory(runtime, paneId, direction) {
    const { state } = runtime;
    const { getActiveTab, goBack, goForward } = state.ui.splitWorkspace;
    const outcome = await runNavigationWithRollback(runtime, paneId, (previousLocation) => {
        const moved = direction === "back" ? goBack(state.workspace, paneId) : goForward(state.workspace, paneId);
        if (!moved) {
            return { pendingFocusPath: null, proceed: false };
        }
        const nextLocation = getActiveTab(state.workspace, paneId)?.location ?? null;
        const savedFocusPath = getTabFocusPath(state.ui.splitWorkspace, state.workspace, paneId);
        return {
            pendingFocusPath: resolveReturnFocusPath(previousLocation, nextLocation, state.capabilities, savedFocusPath),
            proceed: true,
        };
    });
    if (outcome === "ok") {
        scheduleSessionPersist(runtime);
    }
}

/**
 * Navigates `paneId` to `nextLocation` with automatic snapshot rollback if directory loading fails.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {UiWorkspaceLocationInput} nextLocation Destination location.
 * @param {{ focusPath?: string | null }} [options] Optional navigation focus target override.
 */
async function runNavigatePane(runtime, paneId, nextLocation, options = {}) {
    const { state } = runtime;
    const explicitFocusPath =
        typeof options?.focusPath === "string" && options.focusPath.length > 0 ? options.focusPath : null;
    const outcome = await runNavigationWithRollback(runtime, paneId, (previousLocation) => {
        const targetLocation = createExplorerLocation(nextLocation, state.capabilities.homeLabel);
        const sameLocation = areLocationsEqual(previousLocation, targetLocation, state.capabilities.mode);
        const currentFocusPath = resolveCurrentFocusPath(state.panes[paneId].selection);
        const navigatedTab = state.ui.splitWorkspace.navigateTab(state.workspace, paneId, targetLocation);
        if (sameLocation && navigatedTab) {
            const tabState = getExplorerTabState(navigatedTab);
            tabState.searchQuery = "";
            tabState.searchOpen = false;
        }
        return {
            pendingFocusPath:
                explicitFocusPath ??
                (sameLocation
                    ? currentFocusPath
                    : resolveReturnFocusPath(previousLocation, targetLocation, state.capabilities, null)),
            proceed: true,
        };
    });
    if (outcome === "ok") {
        scheduleSessionPersist(runtime);
    }
}

/**
 * Captures a navigation rollback snapshot, runs `mutateTab`, refreshes the pane, and rolls back on load error.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {(previousLocation: UiWorkspaceLocation | null) => { pendingFocusPath: string | null, proceed: boolean }} mutateTab Tab mutation callback.
 * @returns {Promise<"aborted" | "error" | "ok">}
 */
async function runNavigationWithRollback(runtime, paneId, mutateTab) {
    const { clearSelection, lifecycleSignal, loader, renderPaneOnly, resetTypeahead, state } = runtime;
    const activeTab = state.ui.splitWorkspace.getActiveTab(state.workspace, paneId);
    const snapshot = snapshotTabAndSelection(activeTab, state.panes[paneId]);
    const previousLocation = activeTab?.location ?? null;
    saveActiveTabFocusPath(state, paneId);
    const mutation = mutateTab(previousLocation);
    if (!mutation.proceed) {
        return "aborted";
    }
    state.entryMenuEpoch += 1;
    resetTypeahead();
    loader.cancelPaneSearchJob(paneId);
    state.panes[paneId].editingAddress = false;
    state.panes[paneId].pendingFocusPath = mutation.pendingFocusPath;
    clearSelection(state.panes[paneId].selection);
    const outcome = await loader.refreshPane(paneId);
    if (outcome === "error" && !lifecycleSignal.aborted) {
        restoreTabAndSelection(activeTab, state.panes[paneId], snapshot);
        renderPaneOnly(paneId);
    }
    return outcome;
}

/**
 * Restores split/tab pane arrays and active tab pointers captured before a rejected cross-pane move.
 * @param {UiSplitWorkspaceState} workspace Mutable workspace state.
 * @param {WorkspaceMoveSnapshot} snapshot Snapshot returned by `snapshotWorkspaceForMove`.
 */
function restoreWorkspaceFromMoveSnapshot(workspace, snapshot) {
    workspace.split = snapshot.split;
    workspace.focusedPaneId = snapshot.focusedPaneId;
    workspace.panes.left.tabs = snapshot.leftTabs;
    workspace.panes.left.activeTabId = snapshot.leftActiveTabId;
    workspace.panes.right.tabs = snapshot.rightTabs;
    workspace.panes.right.activeTabId = snapshot.rightActiveTabId;
}

/**
 * Persists the current cursor/selection path on `paneId`'s active tab history entry.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {ViewportPaneId} paneId Target pane.
 */
function saveActiveTabFocusPath(state, paneId) {
    setTabFocusPath(
        state.ui.splitWorkspace, state.workspace, paneId, resolveCurrentFocusPath(state.panes[paneId].selection)
    );
}

/**
 * Snapshots workspace split flags and pane tab lists before attempting a tab move.
 * @param {UiSplitWorkspaceState} workspace Workspace state.
 * @returns {WorkspaceMoveSnapshot}
 */
function snapshotWorkspaceForMove(workspace) {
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
 * Requests a vertical split transition from App Shell while owning the active Viewport.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {boolean} desiredSplit Desired split state.
 * @param {ViewportPaneId} [focusTarget] Pane receiving focus.
 * @returns {boolean}
 */
function syncSplitWithShell(runtime, desiredSplit, focusTarget = "right") {
    const { isActiveOwner, shell } = runtime;
    if (!isActiveOwner() || typeof shell.setViewportSplit !== "function") {
        return true;
    }
    return shell.setViewportSplit(desiredSplit, { focusPane: focusTarget }) !== false;
}

/**
 * Trims transient pane caches on idle/hide, marking inactive state dirty if expanded subtrees were dropped.
 * @param {ControllerRuntime} runtime Controller runtime context.
 */
function trimExplorerMemory(runtime) {
    const { isActiveOwner, lifecycleSignal, state } = runtime;
    if (lifecycleSignal.aborted) {
        return;
    }
    const active = isActiveOwner();
    const { getActiveTab } = state.ui.splitWorkspace;
    let clearedExpandedSubtrees = false;
    for (const paneId of /** @type {Array<ViewportPaneId>} */ (["left", "right"])) {
        const paneState = state.panes[paneId];
        const hadExpandedCache = paneState.expandedChildren.size > 0;
        const isActivePane = active && (paneId === "left" || state.workspace.split);
        trimPaneRuntimeCaches(paneState, getActiveTab(state.workspace, paneId), isActivePane);
        if (hadExpandedCache && paneState.expandedChildren.size === 0) {
            clearedExpandedSubtrees = true;
        }
    }
    if (!active && clearedExpandedSubtrees) {
        state.dirtyWhileInactive = true;
    }
}

/** @typedef {import("./file_browser_state.js").ExplorerRuntimeState} ExplorerRuntimeState */

/**
 * @typedef {{
 *   context: ShellPluginContext,
 *   documentObject: Document,
 *   lifecycleSignal: AbortSignal,
 *   onResetTypeahead?: () => void,
 *   overlays: UiOverlayService,
 *   pluginId: string,
 *   renderAll: () => void,
 *   renderChromeOnly: () => void,
 *   renderPaneOnly?: (paneId: ViewportPaneId) => void,
 *   renderSelectionOnly?: (paneId?: ViewportPaneId | null) => void,
 *   state: ExplorerRuntimeState,
 * }} ControllerOptions
 */

/**
 * @typedef {import("./file_browser_session.js").SessionRuntime & {
 *   clearSelection: StratomiconUiSelectionApi["clearSelection"],
 *   focusPane: (paneId: ViewportPaneId) => void,
 *   isActiveOwner: () => boolean,
 *   renderPaneOnly: (paneId: ViewportPaneId) => void,
 *   resetTypeahead: () => void,
 *   shell: ShellPluginApi,
 *   syncAllViews: () => void,
 * }} ControllerRuntime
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
 *   trimMemory: () => void,
 * }} FileExplorerController
 */
