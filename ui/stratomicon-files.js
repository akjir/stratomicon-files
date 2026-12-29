// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Tile App Shell UI entrypoint for `stratomicon-files` (`window_mode multi`).
 * Validates host-provided 7-namespace `context.ui` (`stratomicon-ui`) and lazily activates either
 * a single-view explorer runtime per `files-browser` window mount (with host-brokered cross-window
 * drag and drop) or the lightweight Settings card inside `files-settings` iframe mounts so sibling
 * sandbox iframes never race on `context.state`.
 */

import { createContextMenuController } from "./file_browser_context_menu.js";
import { createFileExplorerController } from "./file_browser_controller.js";
import {
    clearPinnedReorderIndicator,
    createExplorerShortcutManager,
    resolveExplorerDropTarget,
} from "./file_browser_interactions.js";
import { PLUGIN_ID, WINDOW_SLOT_ID } from "./file_browser_model.js";
import { mountStandaloneSettingsSurface } from "./file_browser_settings_surface.js";
import { subscribeToShellEvents } from "./file_browser_shell_events.js";
import {
    mountExplorerWindowSurface,
    renderChromeViews,
    renderMountedPane,
    syncMountedPaneSelection,
    syncWindowShellHeader,
} from "./file_browser_shell_surfaces.js";
import { clearRefreshTimer, createInitialExplorerState } from "./file_browser_state.js";
import { createExplorerTransferDragController } from "./file_browser_transfer_drag.js";

/** @type {Set<() => void>} */
const ACTIVE_TRIM_HANDLERS = new Set();
const SETTINGS_SECTION_ID = "files-settings";
const VISIBILITY_TRIM_DELAY_MS = 30_000;

/**
 * Activates `stratomicon-files` inside Stratomicon's Tile App Shell (`STRAT-PLUGIN 0.4.0`).
 * @param {ShellPluginContext} context Frozen host-supplied plugin activation context.
 * @returns {Promise<{ dispose: () => void, trimMemory: () => void }>}
 */
export async function activate(context) {
    const ui = requireStratomiconUi(context?.ui);
    const documentObject = context.documentObject ?? globalThis.document;
    const globalObject = context.globalObject ?? globalThis;
    const shell = context.shell;
    const pluginId = typeof context.plugin?.id === "string" ? context.plugin.id : PLUGIN_ID;
    const lifecycleController = new AbortController();
    /** @type {Array<() => void>} */
    const disposers = [];
    /** @type {Set<() => void>} */
    const activeWindowCleanups = new Set();
    /** @type {Set<() => void>} */
    const instanceTrimHandlers = new Set();
    let disposed = false;

    const trimMemory = () => {
        if (disposed || lifecycleController.signal.aborted) {
            return;
        }
        for (const handler of [...instanceTrimHandlers]) {
            try {
                handler();
            } catch {
                // Ignore individual window trim errors so sibling handlers still run.
            }
        }
    };

    const dispose = () => {
        if (disposed) {
            return;
        }
        disposed = true;
        ACTIVE_TRIM_HANDLERS.delete(trimMemory);
        lifecycleController.abort();
        for (const cleanup of [...activeWindowCleanups]) {
            cleanup();
        }
        activeWindowCleanups.clear();
        instanceTrimHandlers.clear();
        for (const disposeEntry of disposers) {
            disposeEntry();
        }
        disposers.length = 0;
    };

    const hostSignal = context.signal;
    if (hostSignal?.aborted) {
        dispose();
        return { dispose, trimMemory };
    }

    try {
        ACTIVE_TRIM_HANDLERS.add(trimMemory);
        if (typeof hostSignal?.addEventListener === "function") {
            hostSignal.addEventListener("abort", dispose, { once: true, signal: lifecycleController.signal });
        }

        if (typeof shell?.registerWindowType === "function") {
            disposers.push(
                shell.registerWindowType({
                    default: false,
                    icon: "folder",
                    id: WINDOW_SLOT_ID,
                    minHeight: 260,
                    minWidth: 360,
                    mount: (windowContext) =>
                        bootExplorerWindowRuntime({
                            activeWindowCleanups,
                            context,
                            documentObject,
                            globalObject,
                            instanceTrimHandlers,
                            parentSignal: lifecycleController.signal,
                            pluginId,
                            ui,
                            windowContext,
                        }),
                    order: 35,
                    placement: "top",
                    title: "Files",
                    windowMode: "multi",
                })
            );
        }

        if (typeof shell?.registerSettingsSection === "function") {
            disposers.push(
                shell.registerSettingsSection({
                    id: SETTINGS_SECTION_ID,
                    mount: (container) => mountStandaloneSettingsSurface(container, context, ui, pluginId),
                    order: 40,
                    title: "Files",
                })
            );
        }
    } catch (error) {
        dispose();
        throw error;
    }

    return { dispose, trimMemory };
}

/**
 * Trims transient caches across all active `stratomicon-files` plugin instances.
 * Safe for Stratomicon's lazy plugin runtime to invoke during idle memory pressure.
 */
export function trimPluginMemory() {
    for (const handler of [...ACTIVE_TRIM_HANDLERS]) {
        try {
            handler();
        } catch {
            // Ignore individual instance trim failures so sibling instances still trim.
        }
    }
}

/**
 * Schedules deferred memory trimming when the document hides, cancels pending trims on return,
 * and re-hydrates deferred dirty state when returning to visible.
 * @param {Document} documentObject DOM document target.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer runtime state.
 * @param {() => void} trimMemory Active instance trim callback.
 * @param {() => void} onVisibleReturn Callback invoked when returning to visible while dirty.
 * @param {() => void} onHidden Callback invoked when document hides.
 * @param {AbortSignal} signal Lifecycle abort signal.
 */
function bindVisibilityMemoryTrim(documentObject, state, trimMemory, onVisibleReturn, onHidden, signal) {
    if (typeof documentObject?.addEventListener !== "function") {
        return;
    }
    documentObject.addEventListener(
        "visibilitychange",
        () => {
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
                state.thumbnailService?.restoreTrimmed();
                if (state.dirtyWhileInactive) {
                    state.dirtyWhileInactive = false;
                    onVisibleReturn();
                }
            }
        },
        { signal }
    );
}

/**
 * Boots one complete single-view explorer runtime bound strictly to a mounted `files-browser` Tile Window.
 * @param {{
 *   activeWindowCleanups: Set<() => void>,
 *   context: ShellPluginContext,
 *   documentObject: Document,
 *   globalObject: Record<string, any>,
 *   instanceTrimHandlers: Set<() => void>,
 *   parentSignal: AbortSignal,
 *   pluginId: string,
 *   ui: Readonly<StratomiconUiApi>,
 *   windowContext: Readonly<WindowMountContext>,
 * }} deps Window boot dependencies.
 * @returns {() => void}
 */
function bootExplorerWindowRuntime(deps) {
    const {
        activeWindowCleanups, context, documentObject, globalObject,
        instanceTrimHandlers, parentSignal, pluginId, ui, windowContext,
    } = deps;
    const shell = context.shell;
    const windowAbort = new AbortController();
    const disposers = [];
    const windowId = typeof windowContext.windowId === "string" && windowContext.windowId.length > 0
        ? windowContext.windowId
        : null;
    const state = createInitialExplorerState(ui, windowId);
    const overlays = ui.overlays.createOverlayService({ documentObject, globalObject, shell });
    const contextMenu = createLazyFallbackContextMenuController({ documentObject, globalObject, ui });

    /** @type {(import("./file_browser_controller.js").FileExplorerController & { trimMemory?: () => void }) | null} */
    let controller = null;
    /** @type {import("./file_browser_shortcuts.js").ExplorerShortcutManager | null} */
    let shortcutManager = null;
    /** @type {import("./file_browser_transfer_drag.js").ExplorerTransferDragController | null} */
    let transferDrag = null;
    let disposed = false;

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
        if (!windowAbort.signal.aborted && controller) {
            renderChromeViews(documentObject, state);
        }
    };

    const syncHeader = () => {
        if (!windowAbort.signal.aborted && controller) {
            syncWindowShellHeader(state, controller);
        }
    };

    const renderPaneOnly = () => {
        if (windowAbort.signal.aborted || !controller) {
            return;
        }
        renderMountedPane(documentObject, state, controller, globalObject);
        syncHeader();
        renderChromeOnly();
    };

    const renderSelectionOnly = () => {
        if (windowAbort.signal.aborted || !controller) {
            return;
        }
        syncMountedPaneSelection(state);
        renderChromeOnly();
    };

    const renderAllMountedViews = () => {
        if (windowAbort.signal.aborted || !controller) {
            return;
        }
        renderMountedPane(documentObject, state, controller, globalObject);
        syncHeader();
        renderChromeOnly();
    };

    const trimWindowMemory = () => {
        if (!disposed && !windowAbort.signal.aborted) {
            controller?.trimMemory?.();
            shortcutManager?.resetTypeahead?.();
        }
    };

    const emitWindowClosed = () => {
        if (parentSignal.aborted || !windowId || typeof shell?.emit !== "function") {
            return;
        }
        try {
            void Promise.resolve(shell.emit(`${pluginId}:window-closed`, { windowId })).catch(() => {});
        } catch {
            // Ignore sibling notification errors during host shutdown.
        }
    };

    const cleanupWindow = () => {
        if (disposed) {
            return;
        }
        disposed = true;
        activeWindowCleanups.delete(cleanupWindow);
        instanceTrimHandlers.delete(trimWindowMemory);
        windowAbort.abort();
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
        state.pane.refs = null;
        state.leftRefs = null;
        state.leftFooterRefs = null;
        state.rightInspectorRefs = null;
        state.windowSurfaceRefs = null;
        state.windowShell = null;
        state.windowMounted = false;
        state.statusNode = null;
        for (const disposeEntry of disposers) {
            disposeEntry();
        }
        disposers.length = 0;
        emitWindowClosed();
    };

    if (parentSignal.aborted || windowContext.signal?.aborted) {
        cleanupWindow();
        return cleanupWindow;
    }

    activeWindowCleanups.add(cleanupWindow);
    instanceTrimHandlers.add(trimWindowMemory);
    parentSignal.addEventListener("abort", cleanupWindow, { once: true, signal: windowAbort.signal });
    if (typeof windowContext.signal?.addEventListener === "function") {
        windowContext.signal.addEventListener("abort", cleanupWindow, { once: true, signal: windowAbort.signal });
    }

    controller = createFileExplorerController({
        context,
        contextMenu,
        documentObject,
        lifecycleSignal: windowAbort.signal,
        onResetTypeahead: () => shortcutManager?.resetTypeahead?.(),
        overlays,
        pluginId,
        renderAll: renderAllMountedViews,
        renderChromeOnly,
        renderPaneOnly,
        renderSelectionOnly,
        state,
        syncHeader,
    });

    transferDrag = createExplorerTransferDragController({
        adapter: controller.adapter,
        controller,
        lifecycleSignal: windowAbort.signal,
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
        shortcutManager.attach(documentObject, windowAbort.signal);
        bindVisibilityMemoryTrim(
            documentObject,
            state,
            trimWindowMemory,
            () => {
                void controller?.refreshAllPanes();
            },
            () => {
                shortcutManager?.resetTypeahead?.();
            },
            windowAbort.signal
        );

        const mountedSurface = mountExplorerWindowSurface({
            controller,
            documentObject,
            dragController,
            globalObject,
            onCaptureCloseState: () => {
                emitWindowClosed();
                return controller.captureCloseState();
            },
            pluginId,
            renderChromeOnly,
            renderPaneOnly,
            shell,
            state,
            transferDrag,
            windowContext,
        });
        disposers.push(mountedSurface.cleanup);

        subscribeToShellEvents({
            controller,
            disposers,
            lifecycleSignal: windowAbort.signal,
            onRunForwardedCommand: mountedSurface.runExplorerCommand,
            onSiblingWindowClosed: mountedSurface.reregisterCommands,
            pluginId,
            renderChromeOnly,
            shell,
            state,
        });
    } catch (error) {
        cleanupWindow();
        throw error;
    }

    void controller
        .initialize({
            launchParams: windowContext.launchParams ?? null,
            restoredState: windowContext.restoredState ?? null,
        })
        .then(async () => {
            if (windowAbort.signal.aborted || disposed) {
                return;
            }
            disposers.push(controller.registerSessionStateProvider());
            if (windowId && typeof shell?.emit === "function") {
                try {
                    void Promise.resolve(
                        shell.emit(`${pluginId}:window-state-request`, { requesterWindowId: windowId })
                    ).catch(() => {});
                } catch {
                    // Ignore sibling sync request errors in isolated test doubles.
                }
            }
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
 * Lazily creates the local in-iframe `file_browser_context_menu.js` fallback controller only if
 * `show()` is invoked (older hosts without `shell.openContextMenu` or `transport_unavailable`),
 * avoiding unused DOM/listener allocations on modern hosts.
 * @param {{
 *   documentObject: Document,
 *   globalObject: Record<string, any>,
 *   ui: Readonly<StratomiconUiApi>,
 * }} options Fallback controller dependencies.
 * @returns {import("./file_browser_context_menu.js").ExplorerContextMenuController}
 */
function createLazyFallbackContextMenuController(options) {
    /** @type {import("./file_browser_context_menu.js").ExplorerContextMenuController | null} */
    let instance = null;
    let disposed = false;
    return {
        close() {
            instance?.close();
        },
        containsNode(node) {
            return instance ? instance.containsNode(node) : false;
        },
        dispose() {
            disposed = true;
            instance?.dispose();
            instance = null;
        },
        isOpen() {
            return instance ? instance.isOpen() : false;
        },
        show(anchorOrEvent, items) {
            if (disposed) {
                return;
            }
            if (instance === null) {
                instance = createContextMenuController(options);
            }
            instance.show(anchorOrEvent, items);
        },
    };
}

/**
 * Validates that Stratomicon injected the complete frozen 7-namespace `context.ui` (`stratomicon-ui`).
 * @param {unknown} rawUi Candidate `context.ui` value.
 * @returns {Readonly<StratomiconUiApi>}
 */
function requireStratomiconUi(rawUi) {
    if (!rawUi || typeof rawUi !== "object") {
        throw new Error("Files requires host-provided context.ui (stratomicon-ui).");
    }
    const candidate = /** @type {Record<string, any>} */ (rawUi);
    if (
        typeof candidate.version !== "string" ||
        candidate.version.length === 0 ||
        typeof candidate.components?.createButton !== "function" ||
        typeof candidate.components?.createCard !== "function" ||
        typeof candidate.components?.createEmptyState !== "function" ||
        typeof candidate.components?.createIconButton !== "function" ||
        typeof candidate.components?.createProgressBar !== "function" ||
        typeof candidate.components?.createSelect !== "function" ||
        typeof candidate.components?.createSurface !== "function" ||
        typeof candidate.components?.createToggle !== "function" ||
        typeof candidate.dom?.createElement !== "function" ||
        typeof candidate.dom?.createSvgIcon !== "function" ||
        typeof candidate.overlays?.createOverlayService !== "function" ||
        typeof candidate.pointerDrag?.createPointerDragController !== "function" ||
        typeof candidate.selection?.createSelectionState !== "function" ||
        typeof candidate.selection?.getSelectedIds !== "function" ||
        typeof candidate.shortcuts?.createShortcutManager !== "function" ||
        typeof candidate.theme?.createStyleScope !== "function" ||
        !candidate.theme?.UI_TOKENS ||
        !candidate.theme?.UI_Z_INDEX
    ) {
        throw new Error(
            "Files received an incomplete context.ui (stratomicon-ui) host namespace."
        );
    }
    return /** @type {Readonly<StratomiconUiApi>} */ (rawUi);
}
