// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Core single-window controller for `stratomicon-files` coordinating `fsAdapter`, navigation history,
 * rollback, multi-window spawning, vault resets, session restore, and memory trimming.
 */

import { buildExplorerActions } from "./file_browser_actions.js";
import { createExplorerClipboardController } from "./file_browser_clipboard.js";
import {
    applyInitialLocalPathTarget, createOpenLinkCoordinationState, notifyLocalPathLinkFeedback,
    recordPendingLaunchLinkEcho, runOpenLocalPathLink,
} from "./file_browser_links.js";
import { createPaneLoader } from "./file_browser_loader.js";
import {
    createExplorerLocation, formatPluginError, getExplorerViewState, getFocusPath, getLocationPath,
    getParentPath, normalizePathForCompare, normalizeViewMode, setFocusPath, WINDOW_TYPE_ID,
} from "./file_browser_model.js";
import { isPathCompatibleWithMode } from "./file_browser_navigation_helpers.js";
import { createFileOperations } from "./file_browser_ops.js";
import {
    applyLegacySessionRestore, hideSidebarPlace, invalidateSessionPersistEpoch, loadNormalizedConfigOptions,
    persistConfigOption, pinSidebarFolders, reorderSidebarPinnedPath, scheduleSessionPersist,
    setRestoreSessionPreference, toggleSidebarPin, verifyDirectoryExists,
} from "./file_browser_session.js";
import {
    clearRefreshTimer, createInitialExplorerState, createPaneRuntimeState, getSelectedEntries,
    resetPaneRuntimeState, resolveCurrentFocusPath, resolvePaneViewMode, resolveReturnFocusPath,
    restoreNavigationAndSelection, snapshotNavigationAndSelection, trimPaneRuntimeCaches,
} from "./file_browser_state.js";
import { createExplorerThumbnailService } from "./file_browser_thumbnails.js";
import {
    canGoBack, canGoForward, goBack, goForward, navigateLocation, resetWindowNavigation,
} from "./file_browser_workspace.js";
import {
    broadcastWindowStateSnapshot, captureSingleWindowCloseState, EXPLORER_WORKSPACE_STATE_VERSION,
    hasHostWorkspaceStateApi, registerExplorerWorkspaceStateProvider, restoreExplorerWorkspaceState,
} from "./file_browser_workspace_state.js";
import { createFsAdapter } from "./fs_adapter.js";

const MAX_VAULT_SNAPSHOT_ATTEMPTS = 3;
const STATUS_BANNER_TIMEOUT_MS = 6_000;
const STATUS_UNDO_TIMEOUT_MS = 10_000;

export { clearRefreshTimer, createInitialExplorerState, createPaneRuntimeState, getSelectedEntries, resolvePaneViewMode };

/**
 * Creates the single-window explorer controller coordinating `fsAdapter`, `navigation`, `fileOps`, and `shell`.
 * @param {ControllerOptions} options Controller dependencies.
 * @returns {FileExplorerController}
 */
export function createFileExplorerController(options) {
    const {
        context, contextMenu = null, documentObject, lifecycleSignal,
        onResetTypeahead, overlays, pluginId, renderAll, renderChromeOnly, renderPaneOnly: renderSinglePaneView,
        renderSelectionOnly, syncHeader = () => {}, state,
    } = options;
    const { config, globalObject, log, shell } = context;
    const { clearSelection } = state.ui.selection;
    const adapter = createFsAdapter(context);
    const resetTypeahead = typeof onResetTypeahead === "function" ? onResetTypeahead : () => {};

    let initialized = false;

    const isActiveOwner = () =>
        !lifecycleSignal.aborted && state.windowMounted && documentObject?.visibilityState !== "hidden";
    const isInteractionBlocked = () =>
        !isActiveOwner() ||
        Boolean(shell.isModalOpen?.()) ||
        Boolean(shell.isContextMenuOpen?.()) ||
        Boolean(contextMenu?.isOpen?.()) ||
        overlays.isModalOpen();
    const clearStatusFeedback = () => {
        if (state.statusMessageTimerId !== null) {
            clearTimeout(state.statusMessageTimerId);
            state.statusMessageTimerId = null;
        }
        state.statusMessage = null;
        state.statusUndoHandler = null;
    };
    const notifyStatus = (message, tone = "info", undoHandler = null) => {
        if (lifecycleSignal.aborted || !isActiveOwner()) {
            return;
        }
        clearStatusFeedback();
        state.statusMessage = { text: String(message ?? ""), tone: String(tone ?? "info") };
        state.statusUndoHandler = typeof undoHandler === "function" ? undoHandler : null;
        const timeoutMs = state.statusUndoHandler ? STATUS_UNDO_TIMEOUT_MS : STATUS_BANNER_TIMEOUT_MS;
        state.statusMessageTimerId = setTimeout(() => {
            state.statusMessageTimerId = null;
            state.statusMessage = null;
            state.statusUndoHandler = null;
            renderChromeOnly();
        }, timeoutMs);
        renderChromeOnly();
        if (typeof shell.notify === "function") {
            void Promise.resolve(shell.notify(message, tone)).catch(() => {});
        }
    };
    const logWarning = (eventName, error) => {
        if (typeof log?.warn === "function") {
            void log.warn(eventName, { reason: formatPluginError(error) }).catch(() => {});
        }
    };
    state.thumbnailService = createExplorerThumbnailService({
        context,
        globalObject,
        lifecycleSignal,
        logWarning,
    });

    const syncShellHeader = () => {
        if (lifecycleSignal.aborted || !state.windowMounted) {
            return;
        }
        syncHeader();
    };
    const syncAllViews = () => {
        syncShellHeader();
        renderAll();
    };
    const renderPaneOnly = () => {
        if (lifecycleSignal.aborted) {
            return;
        }
        syncShellHeader();
        if (typeof renderSinglePaneView === "function") {
            renderSinglePaneView();
        } else {
            renderAll();
        }
    };
    const syncSelectionView = () => {
        if (lifecycleSignal.aborted) {
            return;
        }
        if (typeof renderSelectionOnly === "function") {
            renderSelectionOnly();
        } else {
            syncAllViews();
        }
    };

    const getSelected = () => getSelectedEntries(state);
    const resolveViewMode = () => resolvePaneViewMode(state);
    /** @type {CommittedPaneTracker} */
    const committedPane = {
        entriesRef: null,
        locationKey: null,
        snapshot: null,
    };
    const linkState = createOpenLinkCoordinationState();
    const handleLoaderPaneRendered = () => {
        committedPane.locationKey = buildLoadedLocationKey(state.navigation, state.capabilities.mode);
        committedPane.entriesRef = state.pane.entries;
        committedPane.snapshot = snapshotNavigationAndSelection(state.navigation, state.pane);
        renderPaneOnly();
    };
    const loader = createPaneLoader({
        adapter, getSelected, isActiveOwner, isInitialized: () => initialized, lifecycleSignal,
        logWarning, notifyStatus, renderChromeOnly, renderPaneOnly: handleLoaderPaneRendered,
        resolveViewMode, state, syncSelectionView, syncShellHeader,
    });

    /** @type {ControllerRuntime} */
    const runtime = {
        clearSelection,
        committedPane,
        isActiveOwner, lifecycleSignal, linkState, loader,
        markHostStateDirty: () => {
            broadcastWindowStateSnapshot(shell, pluginId, state);
            context.state?.markDirty?.();
        },
        notifyStatus,
        persistOption: async (key, value) => {
            state.configEpoch += 1;
            await persistConfigOption(config, key, value, logWarning);
            if (!lifecycleSignal.aborted && typeof shell.emit === "function") {
                try {
                    void Promise.resolve(
                        shell.emit(`${pluginId}:config-updated`, {
                            key,
                            source: "window",
                            sourceWindowId: state.windowId ?? null,
                        })
                    ).catch(() => {});
                } catch {
                    // Ignore event broadcast failures in isolated test doubles.
                }
            }
        },
        pluginId,
        renderChromeOnly, renderPaneOnly, resetTypeahead, shell, state, syncAllViews, syncSelectionView, syncShellHeader,
    };

    const loadConfigOptions = () => loadNormalizedConfigOptions(config, state, pluginId, lifecycleSignal, logWarning);
    const navigatePaneWithOutcome = (nextLocation, navigationOptions = {}) =>
        runNavigatePane(runtime, nextLocation, navigationOptions);
    const navigatePane = async (nextLocation, navigationOptions = {}) => {
        await navigatePaneWithOutcome(nextLocation, navigationOptions);
    };
    const navigateHistory = (direction) => runNavigateHistory(runtime, direction);
    const openNewWindow = (explicitPath = null) => spawnExplorerWindow(runtime, explicitPath);

    const {
        cancelPaneSearchJob, disposeWatches, handleFsChangedEvent, rebuildAllRows,
        refreshAllPanes, refreshInspectorApps, refreshInspectorPreview, refreshPane, refreshPlaces,
        schedulePaneSearch, scheduleRefresh,
    } = loader;
    const fileOps = createFileOperations({
        adapter, documentObject, globalObject, lifecycleSignal, navigatePane,
        notifyStatus, overlays, pluginId, refreshAllPanes, renderChromeOnly, shell, state,
    });
    const clipboard = createExplorerClipboardController({
        adapter, context, fileOps, getSelectedEntries: getSelected, isInteractionBlocked,
        lifecycleSignal, notifyStatus, pluginId, scheduleRefresh, state, syncSelectionView,
    });

    const builtActions = buildExplorerActions({
        adapter, cancelPaneSearchJob, clipboard, contextMenu, documentObject, fileOps, getSelected,
        handleHidePlace: (placePath) => hideSidebarPlace(runtime, placePath),
        handleOpenNewWindow: openNewWindow,
        handlePinFolders: (paths) => pinSidebarFolders(runtime, paths),
        handleReorderPinnedPath: (draggedPath, targetPath, position) =>
            reorderSidebarPinnedPath(runtime, draggedPath, targetPath, position),
        handleSetRestoreSession: (nextValue) => setRestoreSessionPreference(runtime, nextValue),
        handleTogglePin: (directoryPath) => toggleSidebarPin(runtime, directoryPath),
        isActiveOwner, lifecycleSignal, markSessionStateDirty: () => scheduleSessionPersist(runtime),
        navigateHistory, navigatePane, notifyStatus, overlays,
        persistOption: runtime.persistOption, rebuildAllRows, refreshAllPanes, refreshInspectorApps,
        refreshInspectorPreview, refreshPane, refreshPlaces, renderPaneOnly, resolveViewMode, schedulePaneSearch,
        shell, state, syncAllViews, syncSelectionView,
    });

    return {
        actions: builtActions.actions,
        adapter,
        canGoBack: () => canGoBack(state.navigation),
        canGoForward: () => canGoForward(state.navigation),
        canGoUp: () => {
            const loc = state.navigation.location;
            return Boolean(
                loc.kind === "directory" &&
                    getParentPath(getLocationPath(loc), state.capabilities.mode) !== null
            );
        },
        captureCloseState: () => captureSingleWindowCloseState(state),
        clearStatusFeedback,
        clipboard,
        disposeWatches, handleFsChangedEvent,
        initialize: (initOptions = {}) =>
            initializeExplorer(runtime, context, adapter, loadConfigOptions, () => {
                initialized = true;
                state.initialized = true;
            }, initOptions),
        isActiveOwner, isInteractionBlocked, loadConfigOptions,
        markSessionStateDirty: () => scheduleSessionPersist(runtime),
        openLocalPathLink: (payload) => runOpenLocalPathLink(runtime, adapter, payload, navigatePaneWithOutcome),
        refreshAllPanes, refreshInspectorApps, refreshInspectorPreview, refreshPane,
        registerSessionStateProvider: () =>
            state.hasHostSessionState ? registerExplorerWorkspaceStateProvider(context, runtime, adapter) : () => {},
        resetForVaultChange: (resetOptions = {}) =>
            applyResetForVaultChange(
                state,
                loader,
                clearSelection,
                clearStatusFeedback,
                () => fileOps.cancelAllOperations({ clearList: true }),
                committedPane,
                linkState,
                resetTypeahead,
                resetOptions
            ),
        scheduleRefresh,
        syncAllViews, syncSelectionView, syncShellHeader,
        trimMemory: () => trimExplorerMemory(runtime, documentObject),
    };
}

/**
 * Applies validated `launchParams` (`path` or fallback `initialPath`, `kind`, `target`, `viewMode`) when spawned.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active FS adapter.
 * @param {Record<string, unknown> | null} launchParams Spawn launch parameters.
 * @returns {Promise<{ applied: boolean, feedbackResolution: import("./file_browser_links.js").LocalPathLinkResolution | null }>}
 */
async function applyLaunchParamsLocation(runtime, adapter, launchParams) {
    const { lifecycleSignal, linkState, state } = runtime;
    if (!launchParams || typeof launchParams !== "object") {
        return { applied: false, feedbackResolution: null };
    }
    const { canRecents, canTrash, homeLabel, mode } = state.capabilities;
    if (launchParams.kind === "local_path" && typeof launchParams.target === "string") {
        return applyInitialLocalPathTarget(runtime, adapter, launchParams.target, launchParams.viewMode);
    }
    const candidatePath =
        typeof launchParams.path === "string"
            ? launchParams.path
            : typeof launchParams.initialPath === "string"
              ? launchParams.initialPath
              : null;
    let applied = false;
    if (launchParams.kind === "recents" && canRecents) {
        navigateLocation(
            state.navigation,
            createExplorerLocation({ kind: "recents", title: "Recents" }, homeLabel),
            { replaceHistory: true }
        );
        applied = true;
    } else if (launchParams.kind === "trash" && canTrash) {
        navigateLocation(
            state.navigation,
            createExplorerLocation({ kind: "trash", title: "Trash" }, homeLabel),
            { replaceHistory: true }
        );
        applied = true;
    } else if (candidatePath !== null) {
        if (mode === "vault" && candidatePath === "") {
            navigateLocation(state.navigation, state.navigation.defaultLocation, { replaceHistory: true });
            applied = true;
        } else if (isPathCompatibleWithMode(candidatePath, mode)) {
            const startRestoreEpoch = state.sessionRestoreEpoch;
            const startHistoryEpoch = state.historyEpoch;
            const exists = await verifyDirectoryExists(adapter, candidatePath, mode, lifecycleSignal);
            if (
                lifecycleSignal.aborted ||
                state.sessionRestoreEpoch !== startRestoreEpoch ||
                state.historyEpoch !== startHistoryEpoch
            ) {
                return { applied: false, feedbackResolution: null };
            }
            if (exists) {
                navigateLocation(
                    state.navigation,
                    createExplorerLocation({ kind: "directory", path: candidatePath }, homeLabel),
                    { replaceHistory: true }
                );
                applied = true;
            }
        }
    }
    if (applied && typeof launchParams.viewMode === "string") {
        getExplorerViewState(state.navigation).viewMode = normalizeViewMode(launchParams.viewMode);
    }
    if (
        applied &&
        typeof launchParams.focusPath === "string" &&
        launchParams.focusPath.length > 0 &&
        isPathCompatibleWithMode(launchParams.focusPath, mode)
    ) {
        state.pane.pendingFocusPath = launchParams.focusPath;
    }
    linkState.pendingLaunchLinkEcho = null;
    return { applied, feedbackResolution: null };
}

function applyResetForVaultChange(
    state, loader, clearSelection, clearStatusFeedback, cancelOperations, committedPane, linkState, resetTypeahead, resetOptions
) {
    const { clearPlaces = true, resetToRoot = true } = resetOptions;
    clearRefreshTimer(state);
    clearStatusFeedback();
    cancelOperations();
    invalidateSessionPersistEpoch(state);
    resetTypeahead();
    committedPane.entriesRef = null;
    committedPane.locationKey = null;
    committedPane.snapshot = null;
    linkState.openLinkEpoch += 1;
    linkState.pendingLaunchLinkEcho = null;
    linkState.pendingOpenLinkTarget = null;
    state.historyEpoch += 1;
    state.placesEpoch += 1;
    state.entryMenuEpoch += 1;
    state.sessionRestoreEpoch += 1;
    state.launchLocationApplied = false;
    state.siblingWindowStates.clear();
    state.clipboard = { clipboardId: null, entries: [], mode: "copy", paths: [] };
    state.undoStack.length = 0;
    state.redoStack.length = 0;
    state.thumbnailService?.clearCache();
    if (clearPlaces) {
        state.places = [];
    }
    void loader.disposeWatches();
    resetPaneRuntimeState(state.pane, clearSelection);
    if (resetToRoot) {
        resetWindowNavigation(state.navigation, state.navigation.defaultLocation);
    }
}

function areLocationsEqual(previousLocation, targetLocation, mode) {
    return Boolean(
        previousLocation?.kind === targetLocation.kind &&
            normalizePathForCompare(getLocationPath(previousLocation), mode) ===
                normalizePathForCompare(getLocationPath(targetLocation), mode)
    );
}

function buildLoadedLocationKey(navigation, mode) {
    const loc = navigation?.location;
    if (!loc) {
        return null;
    }
    const query = getExplorerViewState(navigation).searchQuery.trim();
    const pathKey = loc.kind === "directory" ? normalizePathForCompare(getLocationPath(loc), mode) : "";
    return `${mode}|${loc.kind}|${pathKey}|${query}`;
}

/**
 * Captures the initial vault snapshot without overwriting `state.activeVaultPath` with a stale
 * Vault A snapshot when a vault switch or history reset happens while awaiting `getVaultSnapshot()`.
 * @param {ExplorerRuntimeState} state Explorer runtime state.
 * @param {ShellPluginApi} shell Host Shell API.
 * @param {AbortSignal} lifecycleSignal Lifecycle abort signal.
 */
async function captureInitialVaultIdentity(state, shell, lifecycleSignal) {
    const readVaultEpoch = () => {
        if (typeof shell.getVaultEpoch !== "function") {
            return null;
        }
        const epoch = shell.getVaultEpoch();
        return typeof epoch === "number" && Number.isFinite(epoch) ? epoch : null;
    };
    for (let attempt = 0; attempt < MAX_VAULT_SNAPSHOT_ATTEMPTS; attempt += 1) {
        const startHistoryEpoch = state.historyEpoch;
        const startVaultEpoch = readVaultEpoch();
        const vaultSnapshot = await Promise.resolve(shell.getVaultSnapshot?.()).catch(() => null);
        if (lifecycleSignal.aborted) {
            return;
        }
        const currentVaultEpoch = readVaultEpoch();
        if (state.historyEpoch === startHistoryEpoch && currentVaultEpoch === startVaultEpoch) {
            state.activeVaultPath = vaultSnapshot?.vaultPath ?? null;
            state.activeVaultEpoch = currentVaultEpoch;
            return;
        }
    }
}

/**
 * Discovers host capabilities, loads config, applies `launchParams` / `restoredState` / legacy session,
 * and runs the initial directory refresh.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ShellPluginContext} context Plugin activation context.
 * @param {import("./fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {() => Promise<void>} loadConfigOptions Normalized config loader callback.
 * @param {() => void} markInitialized Callback marking the controller initialized.
 * @param {{ launchParams?: Record<string, unknown> | null, restoredState?: unknown }} [initOptions] Launch or restore params.
 */
async function initializeExplorer(runtime, context, adapter, loadConfigOptions, markInitialized, initOptions = {}) {
    const { lifecycleSignal, linkState, loader, notifyStatus, pluginId, shell, state } = runtime;
    const rawLaunchParams = initOptions?.launchParams ?? null;
    recordPendingLaunchLinkEcho(linkState, rawLaunchParams);
    state.hasHostSessionState = hasHostWorkspaceStateApi(context);
    state.isHostSessionStateEnabled = state.hasHostSessionState
        ? () => Boolean(context.state?.isEnabled?.())
        : () => false;
    await captureInitialVaultIdentity(state, shell, lifecycleSignal);
    if (lifecycleSignal.aborted) {
        return;
    }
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
    state.navigation.defaultLocation = homeLocation;
    navigateLocation(state.navigation, homeLocation, { replaceHistory: true });
    markInitialized();

    const preLaunchRestoreEpoch = state.sessionRestoreEpoch;
    const preLaunchHistoryEpoch = state.historyEpoch;
    const queuedPreInitTarget = linkState.pendingOpenLinkTarget;
    linkState.pendingOpenLinkTarget = null;
    if (queuedPreInitTarget !== null) {
        linkState.pendingLaunchLinkEcho = null;
    }
    const effectiveLaunchParams =
        queuedPreInitTarget !== null ? { kind: "local_path", target: queuedPreInitTarget } : rawLaunchParams;
    const launchOutcome = await applyLaunchParamsLocation(runtime, adapter, effectiveLaunchParams);
    if (lifecycleSignal.aborted || state.sessionRestoreEpoch !== preLaunchRestoreEpoch || state.historyEpoch !== preLaunchHistoryEpoch) {
        return;
    }
    const emitLinkFeedback = () => {
        if (!lifecycleSignal.aborted && launchOutcome.feedbackResolution) {
            notifyLocalPathLinkFeedback(notifyStatus, launchOutcome.feedbackResolution, {
                homeLabel,
                showHidden: state.config.showHidden,
            });
        }
    };
    if (launchOutcome.applied) {
        state.launchLocationApplied = true;
        runtime.syncShellHeader();
        broadcastWindowStateSnapshot(shell, pluginId, state);
        await loader.refreshAllPanes();
        emitLinkFeedback();
        return;
    }
    emitLinkFeedback();

    const restoredCloseState = initOptions?.restoredState ?? null;
    if (restoredCloseState && typeof restoredCloseState === "object") {
        const appliedCloseState = await restoreExplorerWorkspaceState(runtime, adapter, {
            data: restoredCloseState,
            version: EXPLORER_WORKSPACE_STATE_VERSION,
        });
        if (lifecycleSignal.aborted) {
            return;
        }
        if (appliedCloseState === true) {
            state.sessionRestoreApplied = true;
            broadcastWindowStateSnapshot(shell, pluginId, state);
            return;
        }
    }

    if (!state.hasHostSessionState) {
        const restoredLegacy = await applyLegacySessionRestore(runtime, adapter, homeLocation);
        if (!restoredLegacy || lifecycleSignal.aborted) {
            return;
        }
    }
    runtime.syncShellHeader();
    broadcastWindowStateSnapshot(shell, pluginId, state);
    await loader.refreshAllPanes();
}

/**
 * Steps navigation history backward or forward with automatic rollback if directory loading fails.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {"back" | "forward"} direction History direction.
 */
async function runNavigateHistory(runtime, direction) {
    const { linkState, state } = runtime;
    linkState.openLinkEpoch += 1;
    linkState.pendingLaunchLinkEcho = null;
    const outcome = await runNavigationWithRollback(runtime, (previousLocation) => {
        const moved = direction === "back" ? goBack(state.navigation) : goForward(state.navigation);
        if (!moved) {
            return { pendingFocusPath: null, proceed: false };
        }
        const nextLocation = state.navigation.location;
        const savedFocusPath = getFocusPath(state.navigation);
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
 * Navigates the window to `nextLocation` with automatic snapshot rollback if directory loading fails.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {UiWorkspaceLocationInput} nextLocation Destination location.
 * @param {{ focusPath?: string | null, fromOpenLink?: boolean }} [options] Optional navigation options.
 * @returns {Promise<"aborted" | "error" | "ok">}
 */
async function runNavigatePane(runtime, nextLocation, options = {}) {
    const { linkState, state } = runtime;
    if (!options?.fromOpenLink) {
        linkState.openLinkEpoch += 1;
    }
    linkState.pendingLaunchLinkEcho = null;
    const explicitFocusPath =
        typeof options?.focusPath === "string" && options.focusPath.length > 0 ? options.focusPath : null;
    const outcome = await runNavigationWithRollback(runtime, (previousLocation) => {
        const targetLocation = createExplorerLocation(nextLocation, state.capabilities.homeLabel);
        const sameLocation = areLocationsEqual(previousLocation, targetLocation, state.capabilities.mode);
        const currentFocusPath = resolveCurrentFocusPath(state.pane.selection);
        navigateLocation(state.navigation, targetLocation);
        if (sameLocation) {
            const viewState = getExplorerViewState(state.navigation);
            viewState.searchQuery = "";
            viewState.searchOpen = false;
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
    return outcome;
}

/**
 * Captures a committed navigation rollback snapshot, runs `mutateNavigation`, refreshes, and
 * rolls back to the last committed directory on error (re-refreshing if rows or watch desynced).
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {(previousLocation: UiWorkspaceLocation | null) => { pendingFocusPath: string | null, proceed: boolean }} mutateNavigation Mutation callback.
 * @returns {Promise<"aborted" | "error" | "ok">}
 */
async function runNavigationWithRollback(runtime, mutateNavigation) {
    const {
        clearSelection, committedPane, lifecycleSignal, loader, renderPaneOnly, resetTypeahead, state,
    } = runtime;
    if (!state.initialized || lifecycleSignal.aborted) {
        return "aborted";
    }
    const currentKey = buildLoadedLocationKey(state.navigation, state.capabilities.mode);
    const isAtCommittedLocation =
        currentKey !== null &&
        currentKey === committedPane.locationKey &&
        state.pane.entries === committedPane.entriesRef;
    const liveSnapshot = snapshotNavigationAndSelection(state.navigation, state.pane);
    const rollbackSnapshot = isAtCommittedLocation ? liveSnapshot : (committedPane.snapshot ?? liveSnapshot);
    if (isAtCommittedLocation) {
        committedPane.snapshot = liveSnapshot;
    }
    const previousLocation = state.navigation.location;
    setFocusPath(state.navigation, resolveCurrentFocusPath(state.pane.selection));
    const mutation = mutateNavigation(previousLocation);
    if (!mutation.proceed) {
        return "aborted";
    }
    if (state.refreshTimerId !== null) {
        clearTimeout(state.refreshTimerId);
        state.refreshTimerId = null;
    }
    state.entryMenuEpoch += 1;
    state.sessionRestoreEpoch += 1;
    resetTypeahead();
    loader.cancelPaneSearchJob();
    state.pane.editingAddress = false;
    state.pane.pendingFocusPath = mutation.pendingFocusPath;
    clearSelection(state.pane.selection);
    const outcome = await loader.refreshPane();
    if (outcome === "error" && !lifecycleSignal.aborted) {
        restoreNavigationAndSelection(state.navigation, state.pane, rollbackSnapshot);
        const restoredKey = buildLoadedLocationKey(state.navigation, state.capabilities.mode);
        const watchDesynced =
            state.capabilities.canWatch &&
            state.navigation.location.kind === "directory" &&
            state.pane.watchedPath !== getLocationPath(state.navigation.location);
        if (restoredKey !== committedPane.locationKey || state.pane.entries !== committedPane.entriesRef || watchDesynced) {
            await loader.refreshPane();
        } else {
            renderPaneOnly();
        }
    }
    return outcome;
}

/**
 * Spawns an additional `stratomicon-files` Tile Shell window opened to `explicitPath` or the active location.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {string | null} [explicitPath] Optional directory path to open in the new window.
 * @returns {Promise<string | null>}
 */
async function spawnExplorerWindow(runtime, explicitPath = null) {
    const { notifyStatus, shell, state } = runtime;
    if (typeof shell?.spawnWindow !== "function") {
        notifyStatus("Opening additional Files windows is unavailable in this host.", "info");
        return null;
    }
    const loc = state.navigation.location;
    /** @type {Record<string, unknown>} */
    const launchParams = {};
    if (typeof explicitPath === "string") {
        launchParams.kind = "directory";
        launchParams.path = explicitPath;
    } else if (loc.kind === "directory") {
        launchParams.kind = "directory";
        launchParams.path = getLocationPath(loc);
    } else {
        launchParams.kind = loc.kind;
    }
    const viewModeOverride = getExplorerViewState(state.navigation).viewMode;
    if (viewModeOverride) {
        launchParams.viewMode = viewModeOverride;
    }
    try {
        const spawnOptions = state.windowId
            ? { launchParams, targetWindowId: state.windowId }
            : { launchParams };
        const spawnedId = await Promise.resolve(shell.spawnWindow(WINDOW_TYPE_ID, spawnOptions));
        return typeof spawnedId === "string" ? spawnedId : null;
    } catch (error) {
        notifyStatus(formatPluginError(error), "error");
        return null;
    }
}

/**
 * Trims transient pane caches on idle/hide, marking hidden or inactive state dirty if expanded subtrees were dropped.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {Document} documentObject DOM document target.
 */
function trimExplorerMemory(runtime, documentObject) {
    const { isActiveOwner, lifecycleSignal, state } = runtime;
    if (lifecycleSignal.aborted) {
        return;
    }
    const visibleWindow = isActiveOwner() && documentObject?.visibilityState !== "hidden";
    const paneState = state.pane;
    const hadAppsCache = paneState.openWithApps.length > 0 || paneState.openWithAppsPath !== null;
    const hadPreviewCache =
        paneState.inspectorPreview !== null ||
        paneState.inspectorPreviewPath !== null ||
        paneState.inspectorPreviewKey !== null;
    const hadExpandedCache = paneState.expandedChildren.size > 0;
    state.thumbnailService?.trimMemory();
    trimPaneRuntimeCaches(paneState, state.navigation, visibleWindow);
    const clearedInactiveCache =
        (hadExpandedCache && paneState.expandedChildren.size === 0) ||
        (hadAppsCache && paneState.openWithAppsPath === null) ||
        (hadPreviewCache && paneState.inspectorPreview === null && paneState.inspectorPreviewPath === null);
    if (!visibleWindow && clearedInactiveCache) {
        state.dirtyWhileInactive = true;
    }
}

/** @typedef {import("./file_browser_state.js").ExplorerRuntimeState} ExplorerRuntimeState */

/**
 * @typedef {{
 *   entriesRef: ReadonlyArray<import("./fs_adapter.js").ExplorerEntry> | null,
 *   locationKey: string | null,
 *   snapshot: import("./file_browser_state.js").NavigationSnapshot | null,
 * }} CommittedPaneTracker
 */

/**
 * @typedef {{
 *   context: ShellPluginContext,
 *   contextMenu?: import("./file_browser_context_menu.js").ExplorerContextMenuController | null,
 *   documentObject: Document,
 *   lifecycleSignal: AbortSignal,
 *   onResetTypeahead?: () => void,
 *   overlays: UiOverlayService,
 *   pluginId: string,
 *   renderAll: () => void,
 *   renderChromeOnly: () => void,
 *   renderPaneOnly?: () => void,
 *   renderSelectionOnly?: () => void,
 *   state: ExplorerRuntimeState,
 *   syncHeader?: () => void,
 * }} ControllerOptions
 */

/**
 * @typedef {import("./file_browser_session.js").SessionRuntime & {
 *   clearSelection: StratomiconUiSelectionApi["clearSelection"],
 *   committedPane: CommittedPaneTracker,
 *   isActiveOwner: () => boolean,
 *   linkState: import("./file_browser_links.js").OpenLinkCoordinationState,
 *   pluginId: string,
 *   renderPaneOnly: () => void,
 *   resetTypeahead: () => void,
 *   shell: ShellPluginApi,
 *   syncAllViews: () => void,
 *   syncShellHeader: () => void,
 * }} ControllerRuntime
 */

/**
 * @typedef {{
 *   actions: Record<string, any>,
 *   adapter: import("./fs_adapter.js").ExplorerFsAdapter,
 *   canGoBack: () => boolean,
 *   canGoForward: () => boolean,
 *   canGoUp: () => boolean,
 *   captureCloseState: () => import("./file_browser_workspace_state.js").SingleWindowCloseStateData,
 *   clearStatusFeedback: () => void,
 *   clipboard: import("./file_browser_clipboard.js").ExplorerClipboardController,
 *   disposeWatches: () => Promise<void>,
 *   handleFsChangedEvent: (envelope: unknown) => void,
 *   initialize: (initOptions?: { launchParams?: Record<string, unknown> | null, restoredState?: unknown }) => Promise<void>,
 *   isActiveOwner: () => boolean,
 *   isInteractionBlocked: () => boolean,
 *   loadConfigOptions: () => Promise<void>,
 *   markSessionStateDirty: () => void,
 *   openLocalPathLink: (payload: unknown) => Promise<void>,
 *   refreshAllPanes: () => Promise<void>,
 *   refreshInspectorApps: () => Promise<boolean>,
 *   refreshInspectorPreview: () => Promise<boolean>,
 *   refreshPane: () => Promise<"aborted" | "error" | "ok">,
 *   registerSessionStateProvider: () => () => void,
 *   resetForVaultChange: (resetOptions?: { clearPlaces?: boolean, resetToRoot?: boolean }) => void,
 *   scheduleRefresh: () => void,
 *   syncAllViews: () => void,
 *   syncSelectionView: () => void,
 *   syncShellHeader: () => void,
 *   trimMemory: () => void,
 * }} FileExplorerController
 */
