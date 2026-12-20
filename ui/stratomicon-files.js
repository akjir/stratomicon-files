// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * App Shell UI entrypoint for `stratomicon-files`.
 * Validates host-provided `context.ui`, creates the explorer controller, wires shortcuts,
 * drag-and-drop, and Shell surfaces, and returns an idempotent `dispose()` handle.
 */

import { createFileExplorerController } from "./file_browser_controller.js";
import { createExplorerShortcutManager, resolveExplorerDropTarget } from "./file_browser_interactions.js";
import { PLUGIN_ID } from "./file_browser_model.js";
import {
    registerShellContributions,
    renderChromeViews,
    renderMountedPane,
    subscribeToShellEvents,
    syncMountedPaneSelection,
} from "./file_browser_shell_surfaces.js";
import { clearRefreshTimer, createInitialExplorerState } from "./file_browser_state.js";

/**
 * Activates the `stratomicon-files` desktop file explorer plugin inside Stratomicon's App Shell.
 * @param {ShellPluginContext} context Frozen host-supplied plugin activation context.
 * @returns {Promise<{ dispose: () => void }>}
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
    /** @type {import("./file_browser_controller.js").FileExplorerController | null} */
    let controller = null;
    let disposed = false;

    const dragController = ui.pointerDrag.createPointerDragController({
        documentObject,
        enableCopyMode: true,
        globalObject,
        modeLabels: { copy: "Copy", move: "Move" },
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
        renderMountedPane(documentObject, state, controller, paneId);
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
        renderMountedPane(documentObject, state, controller, "left");
        if (state.workspace.split) {
            renderMountedPane(documentObject, state, controller, "right");
        }
        renderChromeOnly();
    };

    const dispose = () => {
        if (disposed) {
            return;
        }
        disposed = true;
        lifecycleController.abort();
        clearRefreshTimer(state);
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
        return { dispose };
    }
    if (typeof hostSignal?.addEventListener === "function") {
        hostSignal.addEventListener("abort", dispose, {
            once: true,
            signal: lifecycleController.signal,
        });
    }

    controller = createFileExplorerController({
        context,
        documentObject,
        lifecycleSignal: lifecycleController.signal,
        overlays,
        pluginId,
        renderAll: renderAllMountedViews,
        renderChromeOnly,
        renderPaneOnly,
        renderSelectionOnly,
        state,
    });

    const shortcutManager = createExplorerShortcutManager({
        controller,
        documentObject,
        overlays,
        shell,
        state,
    });
    shortcutManager.attach(documentObject, lifecycleController.signal);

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
        overlays,
        recentlyMountedPanes,
        renderAllMountedViews,
        renderChromeOnly,
        shell,
        state,
    });

    try {
        await controller.initialize();
    } catch (error) {
        dispose();
        throw error;
    }

    if (!lifecycleController.signal.aborted && typeof context.log?.info === "function") {
        await context.log
            .info("files.activated", {
                backend_mode: state.capabilities.mode,
                plugin_id: pluginId,
            })
            .catch(() => {});
    }

    return { dispose };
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
