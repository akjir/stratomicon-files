// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Core workspace controller for `stratomicon-files` coordinating `fsAdapter`, `workspace`,
 * navigation rollback, split/tab lifecycle, vault resets, and persisted options.
 */

import { buildExplorerActions } from "./file_browser_actions.js";
import { createPaneLoader } from "./file_browser_loader.js";
import {
    createExplorerLocation,
    formatPluginError,
    getExplorerTabState,
    getLocationPath,
    getParentPath,
    getTabFocusPath,
    normalizeConfigOptions,
    normalizePathForCompare,
    OPTION_HIDDEN_PLACES,
    OPTION_PINNED_PATHS,
    setTabFocusPath,
    VIEWPORT_ID,
} from "./file_browser_model.js";
import { createFileOperations } from "./file_browser_ops.js";
import {
    clearRefreshTimer,
    createInitialExplorerState,
    createPaneRuntimeState,
    getSelectedEntries,
    resetPaneRuntimeState,
    resolveCurrentFocusPath,
    resolvePaneViewMode,
    resolveReturnFocusPath,
    restoreTabAndSelection,
    snapshotTabAndSelection,
} from "./file_browser_state.js";
import { createFsAdapter } from "./fs_adapter.js";

export {
    clearRefreshTimer,
    createInitialExplorerState,
    createPaneRuntimeState,
    getSelectedEntries,
    resolvePaneViewMode,
};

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
    const { buildShellTabsPayload, canGoBack, canGoForward, getActiveTab, navigateTab } = state.ui.splitWorkspace;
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

    /** @type {ControllerRuntime} */
    const runtime = {
        clearSelection,
        focusPane: (paneId) => focusExplorerPane(runtime, paneId),
        isActiveOwner,
        lifecycleSignal,
        loader,
        persistOption: (key, value) => persistConfigOption(config, key, value, logWarning),
        renderChromeOnly,
        renderPaneOnly,
        shell,
        state,
        syncAllViews,
        syncSelectionView,
    };

    const loadConfigOptions = () =>
        loadNormalizedConfigOptions(config, state, pluginId, lifecycleSignal, logWarning);
    const navigatePane = (paneId, nextLocation) => runNavigatePane(runtime, paneId, nextLocation);
    const navigateHistory = (paneId, direction) => runNavigateHistory(runtime, paneId, direction);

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
        focusPane: runtime.focusPane,
        getSelected: (paneId) => getSelectedEntries(state, paneId),
        handleCloseOtherTabs: (paneId, keepTabId) => handleCloseOtherTabs(runtime, paneId, keepTabId),
        handleCloseSplitPane: (paneId) => handleCloseSplitPane(runtime, paneId),
        handleCloseTab: (paneId, tabId) => handleCloseTab(runtime, paneId, tabId),
        handleHidePlace: (placePath) => handleHidePlace(runtime, placePath),
        handleMoveTab: (moveRequest) => handleMoveTab(runtime, moveRequest),
        handleNewTab: (paneId, location) => handleNewTab(runtime, paneId, location),
        handleTogglePin: (dirPath) => handleTogglePin(runtime, dirPath),
        handleToggleSplit: (optionalRightLocation) => handleToggleSplit(runtime, optionalRightLocation),
        isActiveOwner,
        lifecycleSignal,
        navigateHistory,
        navigatePane,
        notifyStatus,
        overlays,
        persistOption: runtime.persistOption,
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
        resetForVaultChange: (resetOptions = {}) =>
            applyResetForVaultChange(state, loader, clearSelection, navigateTab, resetOptions),
        scheduleRefresh: loader.scheduleRefresh,
        syncAllViews,
        syncSelectionView,
        syncShellTabs,
    };
}

/**
 * Resets explorer runtime state, undo/redo stacks, clipboard, watches, and tabs across vault switches.
 * @param {ExplorerRuntimeState} state Mutable explorer state.
 * @param {import("./file_browser_loader.js").PaneLoaderApi} loader Pane loader coordinator.
 * @param {StratomiconUiSelectionApi["clearSelection"]} clearSelection Host selection helper.
 * @param {StratomiconUiSplitWorkspaceApi["navigateTab"]} navigateTab Workspace navigation helper.
 * @param {{ clearPlaces?: boolean, resetTabsToRoot?: boolean }} resetOptions Reset options.
 */
function applyResetForVaultChange(state, loader, clearSelection, navigateTab, resetOptions) {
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
        previousLocation &&
            previousLocation.kind === targetLocation.kind &&
            normalizePathForCompare(getLocationPath(previousLocation), mode) ===
                normalizePathForCompare(getLocationPath(targetLocation), mode)
    );
}

/**
 * Appends `placePath` to `hiddenPlaces` if not already present, or returns `null` when unchanged.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {string} placePath Place path to hide.
 * @returns {Array<string> | null}
 */
function computeAddedHiddenPlaces(state, placePath) {
    if (!placePath) {
        return null;
    }
    const mode = state.capabilities.mode;
    const targetNorm = normalizePathForCompare(placePath, mode);
    if (state.config.hiddenPlaces.some((item) => normalizePathForCompare(item, mode) === targetNorm)) {
        return null;
    }
    return [...state.config.hiddenPlaces, placePath];
}

/**
 * Toggles `dirPath` inside `pinnedPaths`, returning the updated array or `null` when `dirPath` is empty.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {string} dirPath Directory path to toggle.
 * @returns {Array<string> | null}
 */
function computeToggledPinnedPaths(state, dirPath) {
    if (!dirPath) {
        return null;
    }
    const mode = state.capabilities.mode;
    const targetNorm = normalizePathForCompare(dirPath, mode);
    const exists = state.config.pinnedPaths.some((item) => normalizePathForCompare(item, mode) === targetNorm);
    return exists
        ? state.config.pinnedPaths.filter((item) => normalizePathForCompare(item, mode) !== targetNorm)
        : [...state.config.pinnedPaths, dirPath];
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
        await loader.refreshPane(paneId);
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
    await loader.refreshPane(paneId);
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
}

/**
 * Closes one tab in `paneId`, collapsing the split when the last tab in a split pane closes.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ViewportPaneId} paneId Owning pane.
 * @param {string} tabId Tab identifier.
 */
async function handleCloseTab(runtime, paneId, tabId) {
    const { lifecycleSignal, loader, state } = runtime;
    const previousActiveTabId = state.ui.splitWorkspace.getActiveTab(state.workspace, paneId)?.id ?? null;
    const outcome = state.ui.splitWorkspace.closeTab(state.workspace, paneId, tabId, state.workspace.defaultLocation);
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
        preparePaneForTabSwitch(runtime, "left");
        syncSplitWithShell(runtime, state.workspace.split, state.workspace.focusedPaneId);
    } else if (previousActiveTabId === tabId) {
        preparePaneForTabSwitch(runtime, paneId);
    }
    await loader.refreshAllPanes();
}

/**
 * Hides a sidebar place path, persists `hidden_places`, and refreshes sidebar places.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {string} placePath Place path to hide.
 */
async function handleHidePlace(runtime, placePath) {
    const nextHidden = computeAddedHiddenPlaces(runtime.state, placePath);
    if (nextHidden !== null) {
        runtime.state.config.hiddenPlaces = nextHidden;
        await persistPlacesOptionAndRefresh(runtime, OPTION_HIDDEN_PLACES, nextHidden);
    }
}

/**
 * Reorders or moves a tab between panes and reconciles split state.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ShellTabMoveRequest} moveRequest Tab move descriptor.
 */
async function handleMoveTab(runtime, moveRequest) {
    const { lifecycleSignal, loader, state } = runtime;
    saveActiveTabFocusPath(state, "left");
    if (state.workspace.split) {
        saveActiveTabFocusPath(state, "right");
    }
    const outcome = state.ui.splitWorkspace.moveTab(state.workspace, moveRequest);
    if (!outcome.moved) {
        return;
    }
    state.entryMenuEpoch += 1;
    preparePaneForTabSwitch(runtime, "left");
    preparePaneForTabSwitch(runtime, "right");
    if (outcome.splitChanged) {
        if (!state.workspace.split) {
            await loader.releaseRightPaneResources();
            if (lifecycleSignal.aborted) {
                return;
            }
        }
        syncSplitWithShell(runtime, state.workspace.split, state.workspace.focusedPaneId);
    }
    await loader.refreshAllPanes();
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
    await loader.refreshPane(resolvedPaneId);
}

/**
 * Pins or unpins a directory path in `pinned_places`, persists it, and refreshes places.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {string} dirPath Directory path to toggle.
 */
async function handleTogglePin(runtime, dirPath) {
    const nextPins = computeToggledPinnedPaths(runtime.state, dirPath);
    if (nextPins !== null) {
        runtime.state.config.pinnedPaths = nextPins;
        await persistPlacesOptionAndRefresh(runtime, OPTION_PINNED_PATHS, nextPins);
    }
}

/**
 * Toggles vertical split mode between single-pane and dual-pane views.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {UiWorkspaceLocationInput | null} [optionalRightLocation] Optional initial right-pane location.
 */
async function handleToggleSplit(runtime, optionalRightLocation = null) {
    const { lifecycleSignal, loader, state, syncAllViews } = runtime;
    state.entryMenuEpoch += 1;
    if (state.workspace.split) {
        state.ui.splitWorkspace.closeSplit(state.workspace, "left");
        await loader.releaseRightPaneResources();
        if (lifecycleSignal.aborted) {
            return;
        }
        syncSplitWithShell(runtime, false, "left");
        syncAllViews();
        return;
    }
    const rightLoc = optionalRightLocation
        ? createExplorerLocation(optionalRightLocation, state.capabilities.homeLabel)
        : null;
    state.ui.splitWorkspace.openSplit(state.workspace, rightLoc);
    if (!syncSplitWithShell(runtime, true, "right")) {
        state.ui.splitWorkspace.closeSplit(state.workspace, "left");
        return;
    }
    if (!lifecycleSignal.aborted) {
        await loader.refreshPane("right");
    }
}

/**
 * Loads and normalizes persisted plugin options from `config.get` guarded by `state.configEpoch`.
 * @param {ShellPluginContext["config"]} config Host config client.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {string} pluginId Plugin identifier.
 * @param {AbortSignal} lifecycleSignal Lifecycle abort signal.
 * @param {(eventName: string, error: unknown) => void} logWarning Diagnostic logger.
 */
async function loadNormalizedConfigOptions(config, state, pluginId, lifecycleSignal, logWarning) {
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
}

/**
 * Persists one plugin configuration option (removing empty array keys when supported).
 * @param {ShellPluginContext["config"]} config Host config client.
 * @param {string} key Option key.
 * @param {ConfigValue} value Option value.
 * @param {(eventName: string, error: unknown) => void} logWarning Diagnostic logger.
 */
async function persistConfigOption(config, key, value, logWarning) {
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
}

/**
 * Persists a places-related array option, refreshes sidebar places, and updates chrome.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {string} key Option key.
 * @param {Array<string>} values Updated path list.
 */
async function persistPlacesOptionAndRefresh(runtime, key, values) {
    const { lifecycleSignal, loader, persistOption, syncSelectionView } = runtime;
    await persistOption(key, values);
    if (!lifecycleSignal.aborted) {
        await loader.refreshPlaces();
        if (!lifecycleSignal.aborted) {
            syncSelectionView(null);
        }
    }
}

/**
 * Cancels active search, closes address editing, resets selection, and prepares pending focus before a tab switch.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {boolean} [restoreSavedFocus] Whether to restore the tab's saved history focus path.
 */
function preparePaneForTabSwitch(runtime, paneId, restoreSavedFocus = true) {
    const { clearSelection, loader, state } = runtime;
    loader.cancelPaneSearchJob(paneId);
    state.panes[paneId].editingAddress = false;
    state.panes[paneId].pendingFocusPath = restoreSavedFocus
        ? getTabFocusPath(state.ui.splitWorkspace, state.workspace, paneId)
        : null;
    clearSelection(state.panes[paneId].selection);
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
    await runNavigationWithRollback(runtime, paneId, (previousLocation) => {
        const moved = direction === "back" ? goBack(state.workspace, paneId) : goForward(state.workspace, paneId);
        if (!moved) {
            return { proceed: false, pendingFocusPath: null };
        }
        const nextLocation = getActiveTab(state.workspace, paneId)?.location ?? null;
        const savedFocusPath = getTabFocusPath(state.ui.splitWorkspace, state.workspace, paneId);
        return {
            pendingFocusPath: resolveReturnFocusPath(
                previousLocation,
                nextLocation,
                state.capabilities,
                savedFocusPath
            ),
            proceed: true,
        };
    });
}

/**
 * Navigates `paneId` to `nextLocation` with automatic snapshot rollback if directory loading fails.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {UiWorkspaceLocationInput} nextLocation Destination location.
 */
async function runNavigatePane(runtime, paneId, nextLocation) {
    const { state } = runtime;
    await runNavigationWithRollback(runtime, paneId, (previousLocation) => {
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
            pendingFocusPath: sameLocation
                ? currentFocusPath
                : resolveReturnFocusPath(previousLocation, targetLocation, state.capabilities, null),
            proceed: true,
        };
    });
}

/**
 * Captures a navigation rollback snapshot, runs `mutateTab`, refreshes the pane, and rolls back on load error.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ViewportPaneId} paneId Target pane.
 * @param {(previousLocation: UiWorkspaceLocation | null) => { pendingFocusPath: string | null, proceed: boolean }} mutateTab Tab mutation callback.
 */
async function runNavigationWithRollback(runtime, paneId, mutateTab) {
    const { clearSelection, lifecycleSignal, loader, renderPaneOnly, state } = runtime;
    const activeTab = state.ui.splitWorkspace.getActiveTab(state.workspace, paneId);
    const snapshot = snapshotTabAndSelection(activeTab, state.panes[paneId]);
    const previousLocation = activeTab?.location ?? null;
    saveActiveTabFocusPath(state, paneId);
    const mutation = mutateTab(previousLocation);
    if (!mutation.proceed) {
        return;
    }
    state.entryMenuEpoch += 1;
    loader.cancelPaneSearchJob(paneId);
    state.panes[paneId].editingAddress = false;
    state.panes[paneId].pendingFocusPath = mutation.pendingFocusPath;
    clearSelection(state.panes[paneId].selection);
    const outcome = await loader.refreshPane(paneId);
    if (outcome === "error" && !lifecycleSignal.aborted) {
        restoreTabAndSelection(activeTab, state.panes[paneId], snapshot);
        renderPaneOnly(paneId);
    }
}

/**
 * Persists the current cursor/selection path on `paneId`'s active tab history entry.
 * @param {ExplorerRuntimeState} state Explorer state.
 * @param {ViewportPaneId} paneId Target pane.
 */
function saveActiveTabFocusPath(state, paneId) {
    setTabFocusPath(
        state.ui.splitWorkspace,
        state.workspace,
        paneId,
        resolveCurrentFocusPath(state.panes[paneId].selection)
    );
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

/** @typedef {import("./file_browser_state.js").ExplorerRuntimeState} ExplorerRuntimeState */
/** @typedef {import("./file_browser_state.js").NavigationSnapshot} NavigationSnapshot */
/** @typedef {import("./file_browser_state.js").PaneRuntimeState} PaneRuntimeState */

/**
 * @typedef {{
 *   clearSelection: StratomiconUiSelectionApi["clearSelection"],
 *   focusPane: (paneId: ViewportPaneId) => void,
 *   isActiveOwner: () => boolean,
 *   lifecycleSignal: AbortSignal,
 *   loader: import("./file_browser_loader.js").PaneLoaderApi,
 *   persistOption: (key: string, value: ConfigValue) => Promise<void>,
 *   renderChromeOnly: () => void,
 *   renderPaneOnly: (paneId: ViewportPaneId) => void,
 *   shell: ShellPluginApi,
 *   state: ExplorerRuntimeState,
 *   syncAllViews: () => void,
 *   syncSelectionView: (paneId?: ViewportPaneId | null) => void,
 * }} ControllerRuntime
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
