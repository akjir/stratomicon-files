// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * App Shell UI entrypoint for `stratomicon-files`.
 * Validates host-provided `context.ui`, creates the explorer controller, wires shortcuts,
 * drag-and-drop, visibility memory trimming, and Shell surfaces, and returns `{ dispose, trimMemory }`.
 */

import { createFileExplorerController } from "./file_browser_controller.js";
import {
    clearPinnedReorderIndicator,
    createExplorerShortcutManager,
    resolveExplorerDropTarget,
} from "./file_browser_interactions.js";
import { PLUGIN_ID } from "./file_browser_model.js";
import { subscribeToShellEvents } from "./file_browser_shell_events.js";
import {
    registerShellContributions,
    renderChromeViews,
    renderMountedPane,
    syncMountedPaneSelection,
} from "./file_browser_shell_surfaces.js";
import { clearRefreshTimer, createInitialExplorerState } from "./file_browser_state.js";

/** @type {Set<() => void>} */
const ACTIVE_TRIM_HANDLERS = new Set();
const VISIBILITY_TRIM_DELAY_MS = 30_000;

/**
 * Activates the `stratomicon-files` desktop file explorer plugin inside Stratomicon's App Shell.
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
    const disposers = [];
    const state = createInitialExplorerState(ui);
    /** @type {Set<ViewportPaneId>} */
    const recentlyMountedPanes = new Set();

    const overlays = ui.overlays.createOverlayService({ documentObject, globalObject, shell });
    /** @type {(import("./file_browser_controller.js").FileExplorerController & { trimMemory?: () => void }) | null} */
    let controller = null;
    /** @type {import("./file_browser_shortcuts.js").ExplorerShortcutManager | null} */
    let shortcutManager = null;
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
        if (!lifecycleController.signal.aborted && controller) {
            renderChromeViews(documentObject, state);
        }
    };

    const renderPaneOnly = (paneId) => {
        if (lifecycleController.signal.aborted || !controller) {
            return;
        }
        renderMountedPane(documentObject, state, controller, paneId, globalObject);
        renderChromeOnly();
    };

    const renderSelectionOnly = (paneId = null) => {
        if (lifecycleController.signal.aborted || !controller) {
            return;
        }
        if (paneId === "left" || paneId === "right") {
            syncMountedPaneSelection(documentObject, state, paneId);
        } else {
            syncMountedPaneSelection(documentObject, state, "left");
            if (state.workspace.split) {
                syncMountedPaneSelection(documentObject, state, "right");
            }
        }
        renderChromeOnly();
    };

    const renderAllMountedViews = () => {
        if (lifecycleController.signal.aborted || !controller) {
            return;
        }
        renderMountedPane(documentObject, state, controller, "left", globalObject);
        if (state.workspace.split) {
            renderMountedPane(documentObject, state, controller, "right", globalObject);
        }
        renderChromeOnly();
    };

    const trimMemory = () => {
        if (!disposed && !lifecycleController.signal.aborted) {
            controller?.trimMemory?.();
            shortcutManager?.resetTypeahead?.();
        }
    };

    const dispose = () => {
        if (disposed) {
            return;
        }
        disposed = true;
        ACTIVE_TRIM_HANDLERS.delete(trimMemory);
        lifecycleController.abort();
        clearRefreshTimer(state);
        clearPinnedReorderIndicator(state.leftRefs);
        dragController.dispose();
        overlays.dispose();
        void controller?.disposeWatches();
        for (const cleanup of [...state.mountCleanups]) {
            cleanup();
        }
        state.mountCleanups.clear();
        state.panes.left.refs = null;
        state.panes.right.refs = null;
        state.leftRefs = null;
        state.leftFooterRefs = null;
        state.rightInspectorRefs = null;
        state.settingsRefs = null;
        state.statusNode = null;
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

        controller = createFileExplorerController({
            context,
            documentObject,
            lifecycleSignal: lifecycleController.signal,
            onResetTypeahead: () => shortcutManager?.resetTypeahead?.(),
            overlays,
            pluginId,
            renderAll: renderAllMountedViews,
            renderChromeOnly,
            renderPaneOnly,
            renderSelectionOnly,
            state,
        });

        shortcutManager = createExplorerShortcutManager({
            controller,
            documentObject,
            overlays,
            shell,
            state,
        });
        shortcutManager.attach(documentObject, lifecycleController.signal);
        bindVisibilityMemoryTrim(documentObject, state, trimMemory, lifecycleController.signal);

        registerShellContributions({
            controller,
            disposers,
            documentObject,
            dragController,
            globalObject,
            recentlyMountedPanes,
            renderChromeOnly,
            renderPaneOnly,
            shell,
            state,
        });

        subscribeToShellEvents({
            controller,
            disposers,
            dragController,
            lifecycleSignal: lifecycleController.signal,
            onViewportLeave: () => {
                clearPinnedReorderIndicator(state.leftRefs);
                shortcutManager?.resetTypeahead?.();
            },
            overlays,
            pluginId,
            recentlyMountedPanes,
            renderChromeOnly,
            shell,
            state,
        });

        await controller.initialize();
        if (!lifecycleController.signal.aborted) {
            disposers.push(controller.registerSessionStateProvider());
        }
    } catch (error) {
        dispose();
        throw error;
    }

    if (!lifecycleController.signal.aborted && typeof context.log?.info === "function") {
        try {
            await Promise.resolve(
                context.log.info("files.activated", {
                    backend_mode: state.capabilities.mode,
                    plugin_id: pluginId,
                })
            );
        } catch {
            // Diagnostic activation log failures must never leak or reject activation.
        }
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
 * Schedules deferred memory trimming when the document hides and cancels pending trims on return.
 * @param {Document} documentObject DOM document target.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer runtime state.
 * @param {() => void} trimMemory Active instance trim callback.
 * @param {AbortSignal} signal Lifecycle abort signal.
 */
function bindVisibilityMemoryTrim(documentObject, state, trimMemory, signal) {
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
                state.trimMemoryTimerId = setTimeout(() => {
                    state.trimMemoryTimerId = null;
                    trimMemory();
                }, VISIBILITY_TRIM_DELAY_MS);
            }
        },
        { signal }
    );
}

/**
 * Validates that Stratomicon injected the complete frozen `context.ui` (`stratomicon-ui`) namespace.
 * @param {unknown} rawUi Candidate `context.ui` value.
 * @returns {Readonly<StratomiconUiApi>}
 */
function requireStratomiconUi(rawUi) {
    if (!rawUi || typeof rawUi !== "object") {
        throw new Error("Stratomicon Files requires host-provided context.ui (stratomicon-ui).");
    }
    const candidate = /** @type {Record<string, any>} */ (rawUi);
    if (
        typeof candidate.version !== "string" ||
        candidate.version.length === 0 ||
        typeof candidate.components?.createButton !== "function" ||
        typeof candidate.components?.createCard !== "function" ||
        typeof candidate.components?.createEmptyState !== "function" ||
        typeof candidate.components?.createIconButton !== "function" ||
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
        typeof candidate.splitWorkspace?.createSplitWorkspace !== "function" ||
        typeof candidate.splitWorkspace?.closeOtherTabs !== "function" ||
        typeof candidate.splitWorkspace?.getHistoryState !== "function" ||
        typeof candidate.splitWorkspace?.setHistoryState !== "function" ||
        typeof candidate.theme?.createStyleScope !== "function" ||
        !candidate.theme?.UI_TOKENS ||
        !candidate.theme?.UI_Z_INDEX
    ) {
        throw new Error(
            "Stratomicon Files received an incomplete context.ui (stratomicon-ui) host namespace."
        );
    }
    return /** @type {Readonly<StratomiconUiApi>} */ (rawUi);
}
