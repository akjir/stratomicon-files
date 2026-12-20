// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * App Shell UI entrypoint for `stratomicon-files`.
 * Registers Ribbon, splittable tabbed Viewport (left/right panes), Left panel (`HOME`/`VIEWS`),
 * Left panel footer (`?`, view cycle, Sort popover), Right panel Inspector, Status bar, and Settings.
 */

import {
    buildLeftFooterDom,
    buildLeftPanelDom,
    buildRightInspectorDom,
    buildSettingsDom,
    renderLeftFooterState,
    renderLeftSidebar,
    renderSettingsState,
} from "./file_browser_chrome_view.js";
import {
    clearRefreshTimer,
    createFileExplorerController,
    createInitialExplorerState,
    getSelectedEntries,
    resolvePaneViewMode,
} from "./file_browser_controller.js";
import {
    bindPaneInteractions,
    createExplorerShortcutManager,
    resolveExplorerDropTarget,
} from "./file_browser_interactions.js";
import { renderDetailsInspector } from "./file_browser_inspector_view.js";
import { getExplorerTabState, PLUGIN_ID, VIEWPORT_ID } from "./file_browser_model.js";
import { buildPaneDom, renderPane, syncPaneSelectionDom } from "./file_browser_pane_view.js";

const CORE_REFRESH_TOPICS = Object.freeze([
    "core:document:created",
    "core:document:deleted",
    "core:document:moved",
    "core:document:updated",
    "core:entity:created",
    "core:entity:deleted",
    "core:entity:moved",
    "core:entity:updated",
    "core:file:changed",
    "core:file:moved",
    "core:folder:created",
    "core:folder:deleted",
    "core:folder:renamed",
    "core:fs:changed",
    "core:plugins:changed",
    "core:resync",
    "core:vault:closed",
    "core:vault:opened",
    "vault:opened",
]);
const LEFT_FOOTER_ID = "files-left-footer";
const LEFT_PANEL_VIEW_ID = "files-places";
const RIBBON_ACTION_ID = "files-ribbon";
const RIGHT_PANEL_VIEW_ID = "files-inspector";
const SETTINGS_SECTION_ID = "files-settings";
const STATUS_ITEM_ID = "files-status";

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
        if (lifecycleController.signal.aborted || !controller) {
            return;
        }
        renderStatusBadge(state);
        state.panes.left.refs?.root.classList.toggle(
            "sf-pane-focused",
            state.workspace.focusedPaneId === "left"
        );
        state.panes.right.refs?.root.classList.toggle(
            "sf-pane-focused",
            state.workspace.focusedPaneId === "right"
        );
        const focusedPaneId = state.workspace.focusedPaneId;
        const activeTab = ui.splitWorkspace.getActiveTab(state.workspace, focusedPaneId);
        if (state.leftRefs && activeTab) {
            renderLeftSidebar(documentObject, ui, state.leftRefs, {
                activeLocation: activeTab.location,
                capabilities: state.capabilities,
                places: state.places,
            });
        }
        if (state.leftFooterRefs) {
            renderLeftFooterState(
                documentObject,
                ui,
                state.leftFooterRefs,
                resolvePaneViewMode(state, focusedPaneId)
            );
        }
        if (state.rightInspectorRefs) {
            const focusedSelected = getSelectedEntries(state, focusedPaneId);
            const focusedPaneState = state.panes[focusedPaneId];
            renderDetailsInspector(documentObject, ui, state.rightInspectorRefs.body, {
                capabilities: state.capabilities,
                openWithApps: resolveMatchedOpenWithApps(focusedPaneState, focusedSelected),
                selectedAppId: focusedPaneState.selectedOpenWithAppId,
                selectedEntries: focusedSelected,
            });
        }
        if (state.settingsRefs) {
            renderSettingsState(state.settingsRefs, {
                capabilities: state.capabilities,
                config: state.config,
            });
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
 * Builds the set of entry paths currently queued for a clipboard Cut operation.
 * @param {import("./file_browser_controller.js").ExplorerRuntimeState} state Explorer state.
 * @returns {Set<string>}
 */
function buildCutPathsSet(state) {
    return state.clipboard.mode === "cut"
        ? new Set(state.clipboard.entries.map((entry) => entry.path))
        : new Set();
}

/**
 * Mounts the Left panel footer (`?`, view-mode cycle, Sort popover trigger).
 * @param {HTMLElement} container Host container.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_controller.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {() => void} onMounted Post-mount render callback.
 * @returns {() => void}
 */
function mountLeftFooterSurface(container, documentObject, state, controller, onMounted) {
    const viewController = new AbortController();
    const refs = buildLeftFooterDom(documentObject, state.ui);
    container.replaceChildren(refs.root);
    state.leftFooterRefs = refs;

    refs.helpButton.addEventListener("click", () => controller.actions.openShortcutsModal(), {
        signal: viewController.signal,
    });
    refs.viewModeButton.addEventListener("click", () => controller.actions.cycleViewMode(), {
        signal: viewController.signal,
    });
    refs.sortButton.addEventListener(
        "click",
        () => controller.actions.openSortPopover(refs.sortButton),
        { signal: viewController.signal }
    );

    onMounted();
    return trackMountCleanup(state, () => {
        viewController.abort();
        if (state.leftFooterRefs === refs) {
            state.leftFooterRefs = null;
        }
        container.replaceChildren();
    });
}

/**
 * Mounts the Left panel (`HOME` places and `VIEWS` Recents/Trash) surface.
 * @param {HTMLElement} container Host container.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_controller.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {() => void} onMounted Post-mount render callback.
 * @returns {() => void}
 */
function mountLeftPanelSurface(container, documentObject, state, controller, onMounted) {
    const viewController = new AbortController();
    const refs = buildLeftPanelDom(documentObject, state.ui);
    container.replaceChildren(refs.root);
    state.leftRefs = refs;

    refs.placesList.addEventListener(
        "click",
        (event) => {
            const target = /** @type {Element | null} */ (event.target);
            const item = target?.closest?.("[data-sf-place-path]");
            if (item) {
                controller.actions.navigateToPlace(item.getAttribute("data-sf-place-path") ?? "");
            }
        },
        { signal: viewController.signal }
    );
    refs.placesList.addEventListener(
        "contextmenu",
        (event) => {
            const target = /** @type {Element | null} */ (event.target);
            const item = target?.closest?.("[data-sf-place-path]");
            if (item) {
                controller.actions.openPlaceContextMenu(item.getAttribute("data-sf-place-path") ?? "", event);
            }
        },
        { signal: viewController.signal }
    );
    refs.viewsList.addEventListener(
        "click",
        (event) => {
            const target = /** @type {Element | null} */ (event.target);
            const item = target?.closest?.("[data-sf-view-kind]");
            if (item) {
                controller.actions.navigateToSpecialView(item.getAttribute("data-sf-view-kind"));
            }
        },
        { signal: viewController.signal }
    );

    onMounted();
    return trackMountCleanup(state, () => {
        viewController.abort();
        if (state.leftRefs === refs) {
            state.leftRefs = null;
        }
        container.replaceChildren();
    });
}

/**
 * Mounts the optional Right panel Details Inspector surface.
 * @param {HTMLElement} container Host container.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_controller.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {() => void} onMounted Post-mount render callback.
 * @returns {() => void}
 */
function mountRightInspectorSurface(container, documentObject, state, controller, onMounted) {
    const viewController = new AbortController();
    const refs = buildRightInspectorDom(documentObject, state.ui);
    container.replaceChildren(refs.root);
    state.rightInspectorRefs = refs;

    refs.body.addEventListener(
        "change",
        (event) => {
            const target = /** @type {Element | null} */ (event.target);
            const selectEl = /** @type {HTMLSelectElement | null} */ (target?.closest?.("[data-sf-opens-with]"));
            if (selectEl) {
                controller.actions.setInspectorSelectedApp(state.workspace.focusedPaneId, selectEl.value);
            }
        },
        { signal: viewController.signal }
    );
    refs.body.addEventListener(
        "click",
        (event) => {
            const target = /** @type {Element | null} */ (event.target);
            const openBtn = target?.closest?.("[data-sf-inspector-open]");
            if (!openBtn) {
                return;
            }
            const paneId = state.workspace.focusedPaneId;
            const path = openBtn.getAttribute("data-sf-inspector-open");
            const row = state.panes[paneId].visibleRows.find((item) => item.entry.path === path);
            if (row) {
                const selectEl = /** @type {HTMLSelectElement | null} */ (
                    refs.body.querySelector("[data-sf-opens-with]")
                );
                const chosenAppId =
                    selectEl && typeof selectEl.value === "string" && selectEl.value.length > 0
                        ? selectEl.value
                        : null;
                controller.actions.menuActions.openEntry(paneId, row.entry, chosenAppId);
            }
        },
        { signal: viewController.signal }
    );

    onMounted();
    return trackMountCleanup(state, () => {
        viewController.abort();
        if (state.rightInspectorRefs === refs) {
            state.rightInspectorRefs = null;
        }
        container.replaceChildren();
    });
}

/**
 * Mounts the Settings -> Plugin options -> Stratomicon files card.
 * @param {HTMLElement} container Host container.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_controller.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @returns {() => void}
 */
function mountSettingsSurface(container, documentObject, state, controller) {
    const viewController = new AbortController();
    const refs = buildSettingsDom(documentObject, state.ui);
    container.replaceChildren(refs.root);
    state.settingsRefs = refs;
    renderSettingsState(refs, { capabilities: state.capabilities, config: state.config });

    refs.sortSelect.addEventListener("change", () => void controller.actions.setSortBy(refs.sortSelect.value), {
        signal: viewController.signal,
    });
    refs.viewModeSelect.addEventListener(
        "change",
        () => void controller.actions.setViewMode(refs.viewModeSelect.value),
        { signal: viewController.signal }
    );
    refs.foldersFirstToggle.button.addEventListener(
        "click",
        () => void controller.actions.setFoldersFirst(refs.foldersFirstToggle.isChecked()),
        { signal: viewController.signal }
    );
    refs.hiddenToggle.button.addEventListener(
        "click",
        () => void controller.actions.setShowHidden(refs.hiddenToggle.isChecked()),
        { signal: viewController.signal }
    );
    refs.startSplitToggle.button.addEventListener(
        "click",
        () => void controller.actions.setStartSplit(refs.startSplitToggle.isChecked()),
        { signal: viewController.signal }
    );
    refs.resetHiddenButton.addEventListener("click", () => void controller.actions.resetHiddenPlaces(), {
        signal: viewController.signal,
    });

    return trackMountCleanup(state, () => {
        viewController.abort();
        if (state.settingsRefs === refs) {
            state.settingsRefs = null;
        }
        container.replaceChildren();
    });
}

/**
 * Mounts one Viewport pane (`"left"` or `"right"`) with pathbar, search, views, drag, and marquee.
 * @param {Readonly<ShellViewportPaneMountContext> | HTMLElement} mountContext Shell pane mount context.
 * @param {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   documentObject: Document,
 *   dragController: UiPointerDragController,
 *   globalObject: Record<string, unknown>,
 *   recentlyMountedPanes: Set<ViewportPaneId>,
 *   renderPaneOnly: (paneId: ViewportPaneId) => void,
 *   state: import("./file_browser_controller.js").ExplorerRuntimeState,
 * }} deps Mount dependencies.
 * @returns {() => void}
 */
function mountViewportPaneSurface(mountContext, deps) {
    const {
        controller,
        documentObject,
        dragController,
        globalObject,
        recentlyMountedPanes,
        renderPaneOnly,
        state,
    } = deps;
    const isModernContext =
        mountContext && typeof mountContext === "object" && "container" in mountContext;
    const container = /** @type {HTMLElement} */ (
        isModernContext ? mountContext.container : mountContext
    );
    const paneId = /** @type {ViewportPaneId} */ (
        isModernContext && mountContext.paneId === "right" ? "right" : "left"
    );

    const viewController = new AbortController();
    const refs = buildPaneDom(documentObject, state.ui, paneId);
    container.replaceChildren(refs.root);
    state.panes[paneId].refs = refs;

    bindPaneInteractions({
        controller,
        documentObject,
        dragController,
        globalObject,
        paneId,
        refs,
        signal: viewController.signal,
        state,
    });

    controller.syncShellTabs();
    renderPaneOnly(paneId);
    recentlyMountedPanes.add(paneId);
    void Promise.resolve().then(() => recentlyMountedPanes.delete(paneId));
    void controller.refreshPane(paneId);

    return trackMountCleanup(state, () => {
        viewController.abort();
        if (state.panes[paneId].refs === refs) {
            state.panes[paneId].refs = null;
        }
        container.replaceChildren();
    });
}

/**
 * Registers all seven App Shell surfaces (`ribbon`, `viewport`, `left_panel`, `left_panel_footer`,
 * `right_panel`, `status_bar`, `settings`).
 * @param {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   disposers: Array<() => void>,
 *   documentObject: Document,
 *   dragController: UiPointerDragController,
 *   globalObject: Record<string, unknown>,
 *   recentlyMountedPanes: Set<ViewportPaneId>,
 *   renderChromeOnly: () => void,
 *   renderPaneOnly: (paneId: ViewportPaneId) => void,
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_controller.js").ExplorerRuntimeState,
 * }} deps Registration dependencies.
 */
function registerShellContributions(deps) {
    const {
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
    } = deps;
    disposers.push(
        shell.registerRibbonAction({
            icon: "folder",
            id: RIBBON_ACTION_ID,
            isActive: () => shell.getActiveViewportId() === VIEWPORT_ID,
            onClick: () => {
                shell.activateViewport(VIEWPORT_ID);
            },
            order: 35,
            title: "Files",
            tooltip: "Open Stratomicon files",
        }),
        shell.registerViewport({
            default: false,
            id: VIEWPORT_ID,
            mount(mountContext) {
                return mountViewportPaneSurface(mountContext, {
                    controller,
                    documentObject,
                    dragController,
                    globalObject,
                    recentlyMountedPanes,
                    renderPaneOnly,
                    state,
                });
            },
            onExternalFileDrop(payload) {
                controller.actions.handleExternalFileDrop(payload);
            },
            onFocusPane(paneId) {
                state.workspace.focusedPaneId = paneId;
                renderChromeOnly();
            },
            order: 35,
            splittable: true,
            tabs: true,
            title: "Stratomicon files",
        }),
        shell.registerPanelView("left", {
            default: true,
            icon: "folder",
            id: LEFT_PANEL_VIEW_ID,
            mount(container) {
                return mountLeftPanelSurface(container, documentObject, state, controller, renderChromeOnly);
            },
            order: 10,
            title: "Places",
        }),
        shell.registerPanelFooter("left", {
            id: LEFT_FOOTER_ID,
            mount(container) {
                return mountLeftFooterSurface(container, documentObject, state, controller, renderChromeOnly);
            },
            order: 10,
        }),
        shell.registerPanelView("right", {
            default: true,
            icon: "file-text",
            id: RIGHT_PANEL_VIEW_ID,
            mount(container) {
                return mountRightInspectorSurface(
                    container,
                    documentObject,
                    state,
                    controller,
                    renderChromeOnly
                );
            },
            order: 10,
            title: "Details",
        }),
        shell.registerStatusItem({
            align: "right",
            id: STATUS_ITEM_ID,
            mount(container) {
                const badge = state.ui.dom.createElement(documentObject, "span", {
                    className: "sf-status-text skit-tabular",
                });
                container.replaceChildren(badge);
                state.statusNode = badge;
                renderStatusBadge(state);
                return trackMountCleanup(state, () => {
                    if (state.statusNode === badge) {
                        state.statusNode = null;
                    }
                    container.replaceChildren();
                });
            },
            order: 40,
        }),
        shell.registerSettingsSection({
            id: SETTINGS_SECTION_ID,
            mount(container) {
                return mountSettingsSurface(container, documentObject, state, controller);
            },
            order: 40,
            title: "Stratomicon files",
        })
    );
}

/**
 * Renders one mounted Viewport pane when its DOM refs and active tab exist.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_controller.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {ViewportPaneId} paneId Pane identifier.
 */
function renderMountedPane(documentObject, state, controller, paneId) {
    const paneState = state.panes[paneId];
    const tab = state.ui.splitWorkspace.getActiveTab(state.workspace, paneId);
    if (!paneState.refs || !tab) {
        return;
    }
    const tabState = getExplorerTabState(tab);
    const cutPaths = buildCutPathsSet(state);
    const selectedEntries = getSelectedEntries(state, paneId);
    renderPane(documentObject, state.ui, paneState.refs, {
        canGoBack: controller.canGoBack(paneId),
        canGoForward: controller.canGoForward(paneId),
        canGoUp: controller.canGoUp(paneId),
        capabilities: state.capabilities,
        cursorId: paneState.selection.cursorId,
        cutPaths,
        editingAddress: paneState.editingAddress,
        isFocused: state.workspace.focusedPaneId === paneId,
        isSplit: state.workspace.split,
        location: tab.location,
        openWithApps: resolveMatchedOpenWithApps(paneState, selectedEntries),
        paneId,
        searchOpen: tabState.searchOpen,
        searchQuery: tabState.searchQuery,
        selectedAppId: paneState.selectedOpenWithAppId,
        selectedEntries,
        selectedIds: paneState.selection.selectedIds,
        truncated: paneState.truncated,
        viewMode: resolvePaneViewMode(state, paneId),
        visibleRows: paneState.visibleRows,
    });
}

/**
 * Updates the global status bar item with active pane item count and selection summary.
 * @param {import("./file_browser_controller.js").ExplorerRuntimeState} state Current explorer state.
 */
function renderStatusBadge(state) {
    if (!state.statusNode) {
        return;
    }
    const paneState = state.panes[state.workspace.focusedPaneId];
    const itemCount = paneState.visibleRows.length;
    const selectedCount = paneState.selection.selectedIds.size;
    const modeTag = state.capabilities.mode === "system" ? "System" : "Vault";
    state.statusNode.textContent =
        selectedCount > 0
            ? `Files (${modeTag}): ${selectedCount} selected / ${itemCount} items`
            : `Files (${modeTag}): ${itemCount} items`;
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

/**
 * Returns `paneState.openWithApps` strictly when it matches the single currently selected entry path.
 * @param {import("./file_browser_controller.js").PaneRuntimeState} paneState Pane state.
 * @param {ReadonlyArray<import("./fs_adapter.js").ExplorerEntry>} selectedEntries Selected entries.
 * @returns {ReadonlyArray<SystemAppInfo>}
 */
function resolveMatchedOpenWithApps(paneState, selectedEntries) {
    if (selectedEntries.length !== 1 || paneState.openWithAppsPath !== selectedEntries[0].path) {
        return [];
    }
    return paneState.openWithApps;
}

/**
 * Subscribes to Core reactive topics and Shell split/focus/viewport lifecycle events.
 * @param {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   disposers: Array<() => void>,
 *   dragController: UiPointerDragController,
 *   lifecycleSignal: AbortSignal,
 *   overlays: UiOverlayService,
 *   recentlyMountedPanes: Set<ViewportPaneId>,
 *   renderAllMountedViews: () => void,
 *   renderChromeOnly: () => void,
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_controller.js").ExplorerRuntimeState,
 * }} deps Subscription dependencies.
 */
function subscribeToShellEvents(deps) {
    const {
        controller,
        disposers,
        dragController,
        lifecycleSignal,
        overlays,
        recentlyMountedPanes,
        renderAllMountedViews,
        renderChromeOnly,
        shell,
        state,
    } = deps;
    for (const topic of CORE_REFRESH_TOPICS) {
        if (topic === "core:vault:closed") {
            disposers.push(
                shell.on(topic, () => {
                    if (state.capabilities.mode !== "vault") {
                        return;
                    }
                    controller.resetForVaultChange({ clearPlaces: true, resetTabsToRoot: true });
                    renderAllMountedViews();
                })
            );
        } else if (topic === "core:vault:opened" || topic === "vault:opened") {
            disposers.push(
                shell.on(topic, () => {
                    if (state.capabilities.mode === "vault") {
                        controller.resetForVaultChange({ clearPlaces: false, resetTabsToRoot: true });
                    }
                    controller.scheduleRefresh();
                })
            );
        } else if (topic === "core:fs:changed") {
            disposers.push(shell.on(topic, (envelope) => controller.handleFsChangedEvent(envelope)));
        } else {
            disposers.push(shell.on(topic, controller.scheduleRefresh));
        }
    }
    disposers.push(
        shell.on("core:config:changed", () => {
            void controller.loadConfigOptions().then(() => {
                if (lifecycleSignal.aborted) {
                    return;
                }
                if (!controller.isActiveOwner()) {
                    state.dirtyWhileInactive = true;
                    return;
                }
                void controller.refreshAllPanes();
            });
        }),
        shell.on("viewport:changed", () => {
            if (!controller.isActiveOwner()) {
                dragController.cancel();
                overlays.closeAll();
                return;
            }
            const needsDirtyFlush = state.dirtyWhileInactive;
            state.dirtyWhileInactive = false;
            if (state.workspace.split && typeof shell.setViewportSplit === "function" && !shell.isViewportSplit?.()) {
                const restored = shell.setViewportSplit(true, {
                    focusPane: state.workspace.focusedPaneId,
                });
                if (!restored) {
                    state.ui.splitWorkspace.closeSplit(state.workspace, "left");
                    void controller.releaseRightPaneResources();
                }
                controller.syncShellTabs();
                if (needsDirtyFlush || !recentlyMountedPanes.has("left")) {
                    void controller.refreshAllPanes();
                }
                return;
            }
            if (state.config.startSplit && !state.startSplitApplied && !state.workspace.split) {
                state.startSplitApplied = true;
                void controller.actions.menuActions.toggleSplit();
                return;
            }
            controller.syncShellTabs();
            if (needsDirtyFlush || !recentlyMountedPanes.has("left")) {
                void controller.refreshAllPanes();
            } else if (state.workspace.split && !recentlyMountedPanes.has("right")) {
                void controller.refreshPane("right");
            }
        }),
        shell.on("viewport:split-changed", (rawPayload) => {
            if (!controller.isActiveOwner()) {
                return;
            }
            const payload = /** @type {{ focusedPaneId?: ViewportPaneId, split?: boolean } | null} */ (rawPayload);
            if (payload?.split === true) {
                if (!state.workspace.split) {
                    state.ui.splitWorkspace.openSplit(state.workspace);
                }
                if (payload.focusedPaneId === "left" || payload.focusedPaneId === "right") {
                    state.workspace.focusedPaneId = payload.focusedPaneId;
                }
                if (!recentlyMountedPanes.has("right")) {
                    void controller.refreshPane("right");
                }
                renderChromeOnly();
            } else if (payload?.split === false && state.workspace.split) {
                state.ui.splitWorkspace.closeSplit(state.workspace, "left");
                void controller.releaseRightPaneResources();
                controller.syncAllViews();
            }
        }),
        shell.on("viewport:focus-changed", (rawPayload) => {
            if (!controller.isActiveOwner()) {
                return;
            }
            const payload = /** @type {{ paneId?: ViewportPaneId } | null} */ (rawPayload);
            if (payload?.paneId === "left" || payload?.paneId === "right") {
                state.workspace.focusedPaneId = payload.paneId;
                renderChromeOnly();
            }
        })
    );
}

/**
 * Synchronizes selection classes and the inline Columns Inspector for one mounted pane in place.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_controller.js").ExplorerRuntimeState} state Explorer state.
 * @param {ViewportPaneId} paneId Pane identifier.
 */
function syncMountedPaneSelection(documentObject, state, paneId) {
    const paneState = state.panes[paneId];
    if (!paneState.refs) {
        return;
    }
    const selectedEntries = getSelectedEntries(state, paneId);
    syncPaneSelectionDom(documentObject, state.ui, paneState.refs, {
        capabilities: state.capabilities,
        cursorId: paneState.selection.cursorId,
        cutPaths: buildCutPathsSet(state),
        openWithApps: resolveMatchedOpenWithApps(paneState, selectedEntries),
        selectedAppId: paneState.selectedOpenWithAppId,
        selectedEntries,
        selectedIds: paneState.selection.selectedIds,
        viewMode: resolvePaneViewMode(state, paneId),
    });
}

/**
 * Wraps a surface unmount callback so it runs at most once and cleans up automatically on `dispose()`.
 * @param {import("./file_browser_controller.js").ExplorerRuntimeState} state Explorer state.
 * @param {() => void} cleanup Surface cleanup callback.
 * @returns {() => void}
 */
function trackMountCleanup(state, cleanup) {
    let executed = false;
    const wrapped = () => {
        if (executed) {
            return;
        }
        executed = true;
        state.mountCleanups.delete(wrapped);
        cleanup();
    };
    state.mountCleanups.add(wrapped);
    return wrapped;
}
