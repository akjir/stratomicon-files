// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Per-window explorer runtime bootstrapper dynamically imported by `ui/stratomicon-files.js`
 * only when a `files-browser` Tile Window mounts, keeping `files-settings` iframes isolated
 * from explorer runtime modules and deferring legacy in-iframe context-menu loading on modern hosts.
 */

import {
    clearRefreshTimer,
    createInitialExplorerState,
    resetPaneRuntimeState,
} from "../domain/file_browser_state.js";
import { createFileExplorerController } from "./file_browser_controller.js";
import {
    clearPinnedReorderIndicator,
    resolveExplorerDropTarget,
} from "./file_browser_interactions.js";
import { subscribeToShellEvents } from "./file_browser_shell_events.js";
import {
    mountExplorerWindowSurface,
    renderChromeViews,
    renderMountedPane,
    syncMountedPaneSelection,
    syncWindowShellHeader,
} from "./file_browser_shell_surfaces.js";
import { createExplorerShortcutManager } from "./file_browser_shortcuts.js";
import { createExplorerTransferDragController } from "./file_browser_transfer_drag.js";

const VISIBILITY_TRIM_DELAY_MS = 30_000;

/** @type {typeof import("../views/file_browser_context_menu.js").createContextMenuController | null} */
let cachedContextMenuFactory = null;
/** @type {Promise<typeof import("../views/file_browser_context_menu.js").createContextMenuController> | null} */
let pendingContextMenuFactoryPromise = null;

/**
 * Boots one complete single-view explorer runtime bound strictly to a mounted `files-browser` Tile Window.
 * @param {WindowRuntimeBootDeps} deps Window boot dependencies.
 * @returns {() => void}
 */
export function bootExplorerWindowRuntime(deps) {
    const {
        activeWindowCleanups, context, documentObject, globalObject,
        instanceTrimHandlers, parentSignal, pluginId, ui, windowContext,
    } = deps;
    if (parentSignal.aborted || windowContext.signal?.aborted) {
        return () => {};
    }
    const shell = context.shell;
    const scope = ui.dom.createDisposableScope(parentSignal);
    const windowId = typeof windowContext.windowId === "string" && windowContext.windowId.length > 0
        ? windowContext.windowId
        : null;
    const state = createInitialExplorerState(ui, windowId);
    const overlays = ui.overlays.createOverlayService({ documentObject, globalObject, shell });
    /** @type {Readonly<UiTileVisibilityHandle> | null} */
    let tileVisibility = null;
    const contextMenu = createLazyFallbackContextMenuController({
        canShow: () =>
            scope.isAlive() &&
            state.windowMounted &&
            documentObject?.visibilityState !== "hidden" &&
            !tileVisibility?.isHidden() &&
            !shell.isModalOpen?.() &&
            !overlays.isModalOpen() &&
            !overlays.isPopoverOpen?.() &&
            !state.pane.editingAddress,
        documentObject,
        globalObject,
        ui,
    });

    /** @type {(import("./file_browser_controller.js").FileExplorerController & { trimMemory?: () => void }) | null} */
    let controller = null;
    /** @type {import("./file_browser_shortcuts.js").ExplorerShortcutManager | null} */
    let shortcutManager = null;
    /** @type {import("./file_browser_transfer_drag.js").ExplorerTransferDragController | null} */
    let transferDrag = null;

    const dragController = ui.pointerDrag.createPointerDragController({
        documentObject,
        enableCopyMode: true,
        globalObject,
        modeLabels: { copy: "Copy", move: "Move" },
        onDragStateChange: (active) => {
            if (!active) {
                clearPinnedReorderIndicator(state.leftRefs);
            }
        },
        onDrop: (dropPayload) => controller?.actions.handleDrop(dropPayload),
        resolveDropTarget: (pointerX, pointerY, session) =>
            resolveExplorerDropTarget(state, pointerX, pointerY, session),
    });

    const renderChromeOnly = () => {
        if (scope.isAlive() && controller) {
            renderChromeViews(documentObject, state);
        }
    };

    const syncHeader = () => {
        if (scope.isAlive() && controller) {
            syncWindowShellHeader(state, controller);
        }
    };

    const renderAllMountedViews = () => {
        if (!scope.isAlive() || !controller) {
            return;
        }
        renderMountedPane(documentObject, state, controller, globalObject);
        syncHeader();
        renderChromeOnly();
    };

    const renderSelectionOnly = () => {
        if (!scope.isAlive() || !controller) {
            return;
        }
        syncMountedPaneSelection(state);
        renderChromeOnly();
    };

    const trimWindowMemory = () => {
        if (scope.isAlive()) {
            controller?.trimMemory?.();
            shortcutManager?.resetTypeahead?.();
        }
    };

    const restoreVisibleWindow = () => {
        if (
            !scope.isAlive() ||
            documentObject?.visibilityState === "hidden" ||
            tileVisibility?.isHidden()
        ) {
            return;
        }
        state.thumbnailService?.restoreTrimmed({ requireVisible: true });
        if (state.dirtyWhileInactive) {
            state.dirtyWhileInactive = false;
            void controller?.refreshAllPanes();
        }
    };

    const cleanupWindow = () => scope.dispose();
    scope.add(() => {
        activeWindowCleanups.delete(cleanupWindow);
        instanceTrimHandlers.delete(trimWindowMemory);
        clearRefreshTimer(state);
        clearPinnedReorderIndicator(state.leftRefs);
        contextMenu.dispose();
        dragController.dispose();
        transferDrag?.dispose();
        overlays.dispose();
        state.thumbnailService?.dispose();
        state.thumbnailService = null;
        void controller?.disposeWatches();
        for (const cleanup of [...state.mountCleanups]) {
            cleanup();
        }
        state.mountCleanups.clear();
        resetPaneRuntimeState(state.pane, ui.selection.clearSelection);
        state.places = [];
        state.undoStack = [];
        state.redoStack = [];
        state.activeOperations = [];
        state.clipboard = { clipboardId: null, entries: [], mode: "copy", paths: [] };
        state.statusMessage = null;
        state.statusUndoHandler = null;
        state.pane.refs = null;
        state.leftRefs = null;
        state.leftFooterRefs = null;
        state.rightInspectorRefs = null;
        state.windowSurfaceRefs = null;
        state.windowShell = null;
        state.windowMounted = false;
        state.statusNode = null;
    });

    if (!scope.isAlive() || windowContext.signal?.aborted) {
        cleanupWindow();
        return cleanupWindow;
    }

    activeWindowCleanups.add(cleanupWindow);
    instanceTrimHandlers.add(trimWindowMemory);
    scope.on(windowContext.signal, "abort", cleanupWindow, { once: true });

    controller = createFileExplorerController({
        context,
        contextMenu,
        documentObject,
        isTileHidden: () => Boolean(tileVisibility?.isHidden()),
        lifecycleSignal: scope.signal,
        onResetTypeahead: () => shortcutManager?.resetTypeahead?.(),
        overlays,
        pluginId,
        renderAll: renderAllMountedViews,
        renderChromeOnly,
        renderPaneOnly: renderAllMountedViews,
        renderSelectionOnly,
        state,
        syncHeader,
    });

    transferDrag = createExplorerTransferDragController({
        adapter: controller.adapter,
        controller,
        lifecycleSignal: scope.signal,
        state,
    });

    shortcutManager = createExplorerShortcutManager({
        contextMenu,
        controller,
        documentObject,
        overlays,
        shell,
        state,
    });
    try {
        shortcutManager.attach(documentObject, scope.signal);
        tileVisibility = ui.dom.observeTileVisibility(windowContext.container, {
            onTrim: trimWindowMemory,
            onVisibilityChange: (visible) => {
                if (!visible) {
                    shortcutManager?.resetTypeahead?.();
                } else {
                    restoreVisibleWindow();
                }
            },
            signal: scope.signal,
            trimDelayMs: VISIBILITY_TRIM_DELAY_MS,
        });
        scope.add(() => tileVisibility?.dispose());
        bindVisibilityMemoryTrim(
            documentObject,
            state,
            trimWindowMemory,
            restoreVisibleWindow,
            () => {
                shortcutManager?.resetTypeahead?.();
            },
            scope
        );

        const mountedSurface = mountExplorerWindowSurface({
            controller,
            documentObject,
            dragController,
            globalObject,
            onCaptureCloseState: () => controller.captureCloseState(),
            renderChromeOnly,
            renderPaneOnly: renderAllMountedViews,
            shell,
            state,
            transferDrag,
            windowContext,
        });
        scope.add(mountedSurface.cleanup);

        /** @type {Array<() => void>} */
        const eventDisposers = [];
        subscribeToShellEvents({
            controller,
            disposers: eventDisposers,
            lifecycleSignal: scope.signal,
            pluginId,
            renderChromeOnly,
            settings: context.settings ?? null,
            shell,
            state,
        });
        for (const disposeEvent of eventDisposers) {
            scope.add(disposeEvent);
        }
    } catch (error) {
        cleanupWindow();
        throw error;
    }

    // Only preload the local fallback context-menu module on legacy hosts lacking `shell.openContextMenu`.
    const preloadLegacyMenuTask =
        typeof shell?.openContextMenu !== "function" ? contextMenu.preload() : Promise.resolve();

    void Promise.all([
        preloadLegacyMenuTask,
        controller.initialize({
            launchParams: windowContext.launchParams ?? null,
            restoredState: windowContext.restoredState ?? null,
        }),
    ])
        .then(async () => {
            if (!scope.isAlive()) {
                return;
            }
            scope.add(controller.registerSessionStateProvider());
            if (typeof context.log?.info === "function") {
                try {
                    await Promise.resolve(
                        context.log.info("files.activated", {
                            backend_mode: state.capabilities.mode,
                            plugin_id: pluginId,
                        })
                    );
                } catch {
                    // Diagnostic activation log failures must never leak or reject initialization.
                }
            }
        })
        .catch(() => {
            cleanupWindow();
        });

    return cleanupWindow;
}

/**
 * Schedules deferred memory trimming when the document hides, cancels pending trims on return,
 * and re-hydrates deferred dirty state when returning to visible.
 * @param {Document} documentObject DOM document target.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer runtime state.
 * @param {() => void} trimMemory Active instance trim callback.
 * @param {() => void} onVisibleReturn Callback invoked when returning to visible.
 * @param {() => void} onHidden Callback invoked when document hides.
 * @param {Readonly<UiDisposableScope>} scope Lifecycle disposable scope.
 */
function bindVisibilityMemoryTrim(documentObject, state, trimMemory, onVisibleReturn, onHidden, scope) {
    scope.on(documentObject, "visibilitychange", () => {
        if (state.trimMemoryTimerId !== null) {
            clearTimeout(state.trimMemoryTimerId);
            state.trimMemoryTimerId = null;
        }
        if (documentObject.visibilityState === "hidden") {
            onHidden();
            state.trimMemoryTimerId = setTimeout(() => {
                state.trimMemoryTimerId = null;
                trimMemory();
            }, VISIBILITY_TRIM_DELAY_MS);
        } else {
            onVisibleReturn();
        }
    });
}

/**
 * Dynamically imports and instantiates the local in-iframe `file_browser_context_menu.js`
 * fallback controller only when needed (legacy hosts without `shell.openContextMenu` or
 * `transport_unavailable` fallback), avoiding module parse/rewrite cost on modern hosts.
 * @param {{
 *   canShow?: () => boolean,
 *   documentObject: Document,
 *   globalObject: Record<string, any>,
 *   ui: Readonly<StratomiconUiApi>,
 * }} options Fallback controller dependencies.
 * @returns {import("../views/file_browser_context_menu.js").ExplorerContextMenuController & { preload: () => Promise<void> }}
 */
function createLazyFallbackContextMenuController(options) {
    const canShow = typeof options.canShow === "function" ? options.canShow : () => true;
    /** @type {import("../views/file_browser_context_menu.js").ExplorerContextMenuController | null} */
    let instance = null;
    let disposed = false;
    let showEpoch = 0;

    const ensureFactory = async () => {
        if (cachedContextMenuFactory !== null) {
            return cachedContextMenuFactory;
        }
        if (pendingContextMenuFactoryPromise === null) {
            pendingContextMenuFactoryPromise = import("../views/file_browser_context_menu.js")
                .then((mod) => {
                    cachedContextMenuFactory = mod.createContextMenuController;
                    return cachedContextMenuFactory;
                })
                .finally(() => {
                    pendingContextMenuFactoryPromise = null;
                });
        }
        return pendingContextMenuFactoryPromise;
    };

    const showWithFactory = (factory, anchorOrEvent, items) => {
        if (disposed) {
            return;
        }
        if (instance === null) {
            instance = factory(options);
        }
        instance.show(anchorOrEvent, items);
    };

    return {
        close() {
            showEpoch += 1;
            instance?.close();
        },
        containsNode(node) {
            return instance ? instance.containsNode(node) : false;
        },
        dispose() {
            disposed = true;
            showEpoch += 1;
            instance?.dispose();
            instance = null;
        },
        isOpen() {
            return instance ? instance.isOpen() : false;
        },
        async preload() {
            if (disposed || cachedContextMenuFactory !== null) {
                return;
            }
            try {
                await ensureFactory();
            } catch {
                // Ignore preload errors; `show()` will retry if invoked.
            }
        },
        show(anchorOrEvent, items) {
            if (disposed) {
                return;
            }
            const epoch = ++showEpoch;
            if (cachedContextMenuFactory !== null) {
                showWithFactory(cachedContextMenuFactory, anchorOrEvent, items);
                return;
            }
            void ensureFactory()
                .then((factory) => {
                    if (!disposed && showEpoch === epoch && canShow()) {
                        showWithFactory(factory, anchorOrEvent, items);
                    }
                })
                .catch(() => {});
        },
    };
}

/**
 * @typedef {{
 *   activeWindowCleanups: Set<() => void>,
 *   context: ShellPluginContext,
 *   documentObject: Document,
 *   globalObject: Record<string, any>,
 *   instanceTrimHandlers: Set<() => void>,
 *   parentSignal: AbortSignal,
 *   pluginId: string,
 *   ui: Readonly<StratomiconUiApi>,
 *   windowContext: Readonly<WindowMountContext>,
 * }} WindowRuntimeBootDeps
 */
