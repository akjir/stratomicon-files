// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Core single-window controller for `stratomicon-files` coordinating `fsAdapter`, navigation history,
 * rollback, multi-window spawning, vault resets, session restore, and memory trimming.
 */

import { createFsAdapter } from "../adapters/fs_adapter.js";
import {
    loadNormalizedConfigOptions,
    persistConfigOption,
} from "../domain/file_browser_config.js";
import { hasWindowStateProvider } from "../domain/file_browser_constants.js";
import { formatPluginError } from "../domain/file_browser_formatters.js";
import { createExplorerLocation } from "../domain/file_browser_model.js";
import { getLocationPath, getParentPath } from "../domain/file_browser_paths.js";
import {
    bumpEntryMenuEpoch,
    clearRefreshTimer,
    getSelectedEntries,
    markDirtyWhileInactive,
    resetPaneRuntimeState,
    resolvePaneViewMode,
    setActiveVaultIdentity,
    snapshotNavigationAndSelection,
    trimPaneRuntimeCaches,
} from "../domain/file_browser_state.js";
import {
    canGoBack,
    canGoForward,
    navigateLocation,
    resetWindowNavigation,
} from "../domain/file_browser_workspace.js";
import { createExplorerClipboardController } from "../ops/file_browser_clipboard.js";
import {
    createOpenLinkCoordinationState,
    notifyLocalPathLinkFeedback,
    recordPendingLaunchLinkEcho,
    runOpenLocalPathLink,
} from "../ops/file_browser_links.js";
import { createPaneLoader } from "../ops/file_browser_loader.js";
import { createFileOperations } from "../ops/file_browser_ops.js";
import {
    applyLegacySessionRestore,
    hideSidebarPlace,
    invalidateSessionPersistEpoch,
    pinSidebarFolders,
    reorderSidebarPinnedPath,
    scheduleSessionPersist,
    setRestoreSessionPreference,
    toggleSidebarPin,
} from "../ops/file_browser_session.js";
import { createExplorerThumbnailService } from "../ops/file_browser_thumbnails.js";
import { buildExplorerActions } from "./file_browser_actions.js";
import {
    applyLaunchParamsLocation,
    buildLoadedLocationKey,
    runNavigateHistory,
    runNavigatePane,
    spawnExplorerWindow,
} from "./file_browser_navigation.js";
import {
    captureSingleWindowCloseState,
    EXPLORER_WORKSPACE_STATE_VERSION,
    registerExplorerWindowStateProvider,
    restoreExplorerWindowState,
} from "./file_browser_workspace_state.js";

const MAX_VAULT_SNAPSHOT_ATTEMPTS = 3;
const STATUS_BANNER_TIMEOUT_MS = 6_000;
const STATUS_UNDO_TIMEOUT_MS = 10_000;

/**
 * Creates the single-window explorer controller coordinating `fsAdapter`, `navigation`, `fileOps`, and `shell`.
 * @param {ControllerOptions} options Controller dependencies.
 * @returns {FileExplorerController}
 */
export function createFileExplorerController(options) {
    const {
        context, contextMenu = null, documentObject, isTileHidden = null, lifecycleSignal,
        onResetTypeahead, overlays, pluginId, renderAll, renderChromeOnly, renderPaneOnly: renderSinglePaneView,
        renderSelectionOnly, syncHeader = () => {}, state,
    } = options;
    const { config, globalObject, log, shell } = context;
    const { clearSelection } = state.ui.selection;
    const adapter = createFsAdapter(context);
    const resetTypeahead = typeof onResetTypeahead === "function" ? onResetTypeahead : () => {};

    let initialized = false;
    /** @type {(() => void) | null} */
    let onConfigWritesSettled = null;
    /** @type {WindowStateProviderHandle | null} */
    let stateProviderHandle = null;

    const isActiveOwner = () =>
        !lifecycleSignal.aborted &&
        state.windowMounted &&
        documentObject?.visibilityState !== "hidden" &&
        !(typeof isTileHidden === "function" && isTileHidden());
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
        if (lifecycleSignal.aborted) {
            return;
        }
        renderAll();
    };
    const renderPaneOnly = () => {
        if (lifecycleSignal.aborted) {
            return;
        }
        if (typeof renderSinglePaneView === "function") {
            renderSinglePaneView();
        } else {
            syncShellHeader();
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
        clipboard: null,
        committedPane,
        isActiveOwner, lifecycleSignal, linkState, loader,
        markHostStateDirty: () => {
            stateProviderHandle?.markDirty?.();
        },
        notifyStatus,
        persistOption: async (key, value) => {
            state.configEpoch += 1;
            state.pendingConfigWrites += 1;
            try {
                await persistConfigOption(config, key, value, logWarning);
            } finally {
                state.pendingConfigWrites = Math.max(0, state.pendingConfigWrites - 1);
                if (state.pendingConfigWrites === 0 && !lifecycleSignal.aborted) {
                    onConfigWritesSettled?.();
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
    runtime.clipboard = clipboard;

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
        registerSessionStateProvider: () => {
            if (!state.hasHostSessionState) {
                return () => {};
            }
            const handle = registerExplorerWindowStateProvider(state.windowShell, runtime, adapter);
            stateProviderHandle = handle;
            if (state.launchLocationApplied || state.sessionRestoreApplied) {
                handle.markDirty();
            }
            return () => {
                if (stateProviderHandle === handle) {
                    stateProviderHandle = null;
                }
                handle();
            };
        },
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
        setOnConfigWritesSettled: (handler) => {
            onConfigWritesSettled = typeof handler === "function" ? handler : null;
        },
        syncAllViews, syncSelectionView, syncShellHeader,
        trimMemory: () => trimExplorerMemory(runtime, documentObject),
    };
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
    bumpEntryMenuEpoch(state);
    state.sessionRestoreEpoch += 1;
    state.launchLocationApplied = false;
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
            setActiveVaultIdentity(state, vaultSnapshot?.vaultPath ?? null, currentVaultEpoch);
            return;
        }
    }
}

/**
 * Discovers host capabilities, loads config, applies `launchParams` / `restoredState` / legacy session,
 * and runs the initial directory refresh.
 * @param {ControllerRuntime} runtime Controller runtime context.
 * @param {ShellPluginContext} context Plugin activation context.
 * @param {import("../adapters/fs_adapter.js").ExplorerFsAdapter} adapter Active filesystem adapter.
 * @param {() => Promise<void>} loadConfigOptions Normalized config loader callback.
 * @param {() => void} markInitialized Callback marking the controller initialized.
 * @param {{ launchParams?: Record<string, unknown> | null, restoredState?: unknown }} [initOptions] Launch or restore params.
 */
async function initializeExplorer(runtime, context, adapter, loadConfigOptions, markInitialized, initOptions = {}) {
    const { lifecycleSignal, linkState, loader, notifyStatus, shell, state } = runtime;
    const rawLaunchParams = initOptions?.launchParams ?? null;
    recordPendingLaunchLinkEcho(linkState, rawLaunchParams);
    state.hasHostSessionState = hasWindowStateProvider(state.windowShell);
    state.isHostSessionStateEnabled = state.hasHostSessionState
        ? () => (typeof context.state?.isEnabled === "function" ? Boolean(context.state.isEnabled()) : true)
        : () => false;
    await captureInitialVaultIdentity(state, shell, lifecycleSignal);
    if (lifecycleSignal.aborted) {
        return;
    }
    state.capabilities = await adapter.getCapabilities();
    if (lifecycleSignal.aborted) {
        return;
    }
    runtime.clipboard?.syncFromHostCutState();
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
        await loader.refreshAllPanes();
        emitLinkFeedback();
        return;
    }
    emitLinkFeedback();

    const restoredCloseState = initOptions?.restoredState ?? null;
    if (restoredCloseState && typeof restoredCloseState === "object") {
        const appliedCloseState = await restoreExplorerWindowState(runtime, adapter, {
            data: restoredCloseState,
            version: EXPLORER_WORKSPACE_STATE_VERSION,
        });
        if (lifecycleSignal.aborted) {
            return;
        }
        if (appliedCloseState === true) {
            state.sessionRestoreApplied = true;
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
    await loader.refreshAllPanes();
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
        markDirtyWhileInactive(state);
    }
}

/** @typedef {import("../domain/file_browser_state.js").ExplorerRuntimeState} ExplorerRuntimeState */

/**
 * @typedef {{
 *   entriesRef: ReadonlyArray<import("../adapters/fs_adapter.js").ExplorerEntry> | null,
 *   locationKey: string | null,
 *   snapshot: import("../domain/file_browser_state.js").NavigationSnapshot | null,
 * }} CommittedPaneTracker
 */

/**
 * @typedef {{
 *   context: ShellPluginContext,
 *   contextMenu?: import("../views/file_browser_context_menu.js").ExplorerContextMenuController | null,
 *   documentObject: Document,
 *   isTileHidden?: (() => boolean) | null,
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
 * @typedef {import("../ops/file_browser_session.js").SessionRuntime & {
 *   clearSelection: StratomiconUiSelectionApi["clearSelection"],
 *   clipboard: import("../ops/file_browser_clipboard.js").ExplorerClipboardController | null,
 *   committedPane: CommittedPaneTracker,
 *   isActiveOwner: () => boolean,
 *   linkState: import("../ops/file_browser_links.js").OpenLinkCoordinationState,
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
 *   adapter: import("../adapters/fs_adapter.js").ExplorerFsAdapter,
 *   canGoBack: () => boolean,
 *   canGoForward: () => boolean,
 *   canGoUp: () => boolean,
 *   captureCloseState: () => import("./file_browser_workspace_state.js").SingleWindowCloseStateData,
 *   clearStatusFeedback: () => void,
 *   clipboard: import("../ops/file_browser_clipboard.js").ExplorerClipboardController,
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
 *   setOnConfigWritesSettled?: (handler: (() => void) | null) => void,
 *   syncAllViews: () => void,
 *   syncSelectionView: () => void,
 *   syncShellHeader: () => void,
 *   trimMemory: () => void,
 * }} FileExplorerController
 */
