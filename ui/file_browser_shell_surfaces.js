// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * App Shell surface mounts, reactive Core/Shell event subscriptions, and mounted-view
 * render dispatchers for `stratomicon-files`.
 */

import {
    buildLeftFooterDom, buildLeftPanelDom, buildRightInspectorDom, buildSettingsDom,
    renderLeftFooterState, renderLeftSidebar, renderSettingsState,
} from "./file_browser_chrome_view.js";
import { renderDetailsInspector } from "./file_browser_inspector_view.js";
import { bindPaneInteractions } from "./file_browser_interactions.js";
import {
    computeSelectionByteSummary, formatFileSize, getExplorerTabState, VIEWPORT_ID,
} from "./file_browser_model.js";
import { buildPaneDom, disposePaneVirtualizer, renderPane, syncPaneSelectionDom } from "./file_browser_pane_view.js";
import { findVisibleEntry, getSelectedEntries, resolvePaneViewMode } from "./file_browser_state.js";
import { EMPTY_STRING_SET, resolveEventElement } from "./file_browser_ui_helpers.js";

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
 * Registers all seven App Shell surfaces (`ribbon`, `viewport`, `left_panel`, `left_panel_footer`,
 * `right_panel`, `status_bar`, `settings`).
 * @param {ShellSurfaceDeps} deps Registration dependencies.
 */
export function registerShellContributions(deps) {
    const {
        controller, disposers, documentObject, dragController, globalObject,
        recentlyMountedPanes, renderChromeOnly, renderPaneOnly, shell, state,
    } = deps;
    disposers.push(
        shell.registerRibbonAction({
            icon: "folder",
            id: RIBBON_ACTION_ID,
            isActive: () => shell.getActiveViewportId() === VIEWPORT_ID,
            onClick: () => shell.activateViewport(VIEWPORT_ID),
            order: 35,
            title: "Files",
            tooltip: "Open Stratomicon files",
        })
    );
    disposers.push(
        shell.registerViewport({
            default: false,
            id: VIEWPORT_ID,
            mount: (mountContext) =>
                mountViewportPaneSurface(mountContext, {
                    controller, documentObject, dragController, globalObject,
                    recentlyMountedPanes, renderPaneOnly, state,
                }),
            onExternalFileDrop: (payload) => controller.actions.handleExternalFileDrop(payload),
            onFocusPane(paneId) {
                state.workspace.focusedPaneId = paneId;
                renderChromeOnly();
            },
            order: 35,
            splittable: true,
            tabs: true,
            title: "Stratomicon files",
        })
    );
    disposers.push(
        shell.registerPanelView("left", {
            default: true,
            icon: "folder",
            id: LEFT_PANEL_VIEW_ID,
            mount: (container) =>
                mountLeftPanelSurface(container, documentObject, state, controller, dragController, renderChromeOnly),
            order: 10,
            title: "Places",
        })
    );
    disposers.push(
        shell.registerPanelFooter("left", {
            id: LEFT_FOOTER_ID,
            mount: (container) => mountLeftFooterSurface(container, documentObject, state, controller, renderChromeOnly),
            order: 10,
        })
    );
    disposers.push(
        shell.registerPanelView("right", {
            default: true,
            icon: "file-text",
            id: RIGHT_PANEL_VIEW_ID,
            mount: (container) => mountRightInspectorSurface(container, documentObject, state, controller, renderChromeOnly),
            order: 10,
            title: "Details",
        })
    );
    disposers.push(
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
                    if (badge.parentNode === container) {
                        container.replaceChildren();
                    }
                });
            },
            order: 40,
        })
    );
    disposers.push(
        shell.registerSettingsSection({
            id: SETTINGS_SECTION_ID,
            mount: (container) => mountSettingsSurface(container, documentObject, state, controller),
            order: 40,
            title: "Stratomicon files",
        })
    );
}

/**
 * Re-renders status badge, pane focus ring, sidebar, footer, inspector, and settings controls.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 */
export function renderChromeViews(documentObject, state) {
    const ui = state.ui;
    renderStatusBadge(state);
    state.panes.left.refs?.root.classList.toggle("sf-pane-focused", state.workspace.focusedPaneId === "left");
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
}

/**
 * Renders one mounted Viewport pane when its DOM refs and active tab exist.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {ViewportPaneId} paneId Pane identifier.
 * @param {Record<string, unknown>} [globalObject] Optional host global object for virtualizer observers.
 */
export function renderMountedPane(documentObject, state, controller, paneId, globalObject = undefined) {
    const paneState = state.panes[paneId];
    const tab = state.ui.splitWorkspace.getActiveTab(state.workspace, paneId);
    if (!paneState.refs || !tab) {
        return;
    }
    const tabState = getExplorerTabState(tab);
    const selectedEntries = getSelectedEntries(state, paneId);
    renderPane(documentObject, state.ui, paneState.refs, {
        canGoBack: controller.canGoBack(paneId),
        canGoForward: controller.canGoForward(paneId),
        canGoUp: controller.canGoUp(paneId),
        capabilities: state.capabilities,
        cursorId: paneState.selection.cursorId,
        cutPaths: buildCutPathsSet(state),
        editingAddress: paneState.editingAddress,
        globalObject,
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
        sortBy: state.config.sortBy,
        sortDirection: state.config.sortDirection,
        truncated: paneState.truncated,
        viewMode: resolvePaneViewMode(state, paneId),
        visibleRows: paneState.visibleRows,
    });
}

/**
 * Subscribes to Core reactive topics and Shell split/focus/viewport lifecycle events.
 * @param {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   disposers: Array<() => void>,
 *   dragController: UiPointerDragController,
 *   lifecycleSignal: AbortSignal,
 *   onViewportLeave?: () => void,
 *   overlays: UiOverlayService,
 *   recentlyMountedPanes: Set<ViewportPaneId>,
 *   renderChromeOnly: () => void,
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} deps Subscription dependencies.
 */
export function subscribeToShellEvents(deps) {
    const {
        controller, disposers, dragController, lifecycleSignal, onViewportLeave,
        overlays, recentlyMountedPanes, renderChromeOnly, shell, state,
    } = deps;
    for (const topic of CORE_REFRESH_TOPICS) {
        if (topic === "core:vault:closed") {
            disposers.push(
                shell.on(topic, () => {
                    if (state.capabilities.mode !== "vault") {
                        return;
                    }
                    controller.resetForVaultChange({ clearPlaces: true, resetTabsToRoot: true });
                    controller.syncAllViews();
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
        })
    );
    disposers.push(
        shell.on("viewport:changed", () => {
            if (!controller.isActiveOwner()) {
                dragController.cancel();
                overlays.closeAll();
                onViewportLeave?.();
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
            if (
                state.config.startSplit &&
                !state.startSplitApplied &&
                !state.sessionRestoreApplied &&
                !state.workspace.split
            ) {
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
        })
    );
    disposers.push(
        shell.on("viewport:split-changed", (rawPayload) => {
            if (!controller.isActiveOwner()) {
                return;
            }
            const payload = /** @type {{ focusedPaneId?: ViewportPaneId, split?: boolean } | null} */ (rawPayload);
            if (payload?.split === true) {
                const openedSplit = !state.workspace.split;
                if (openedSplit) {
                    state.ui.splitWorkspace.openSplit(state.workspace);
                }
                if (payload.focusedPaneId === "left" || payload.focusedPaneId === "right") {
                    state.workspace.focusedPaneId = payload.focusedPaneId;
                }
                if (openedSplit || !recentlyMountedPanes.has("right")) {
                    controller.syncShellTabs();
                    void controller.refreshPane("right");
                }
                renderChromeOnly();
            } else if (payload?.split === false && state.workspace.split) {
                state.ui.splitWorkspace.closeSplit(state.workspace, "left");
                void controller.releaseRightPaneResources();
                controller.syncAllViews();
            }
        })
    );
    disposers.push(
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
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {ViewportPaneId} paneId Pane identifier.
 */
export function syncMountedPaneSelection(documentObject, state, paneId) {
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
 * Delegates `click` and `contextmenu` place actions on one sidebar place list container.
 * @param {HTMLElement | null | undefined} listElement Sidebar place list element.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {AbortSignal} signal Cleanup abort signal.
 * @param {UiPointerDragController | null} [dragController] Optional drag controller for click suppression.
 */
function bindSidebarPlaceList(listElement, controller, signal, dragController = null) {
    if (!listElement) {
        return;
    }
    listElement.addEventListener(
        "click",
        (event) => {
            if (dragController?.shouldSuppressClick() || controller.isInteractionBlocked()) {
                return;
            }
            const item = resolveEventElement(event.target)?.closest?.("[data-sf-place-path]");
            if (item) {
                controller.actions.navigateToPlace(item.getAttribute("data-sf-place-path") ?? "");
            }
        },
        { signal }
    );
    listElement.addEventListener(
        "contextmenu",
        (event) => {
            const item = resolveEventElement(event.target)?.closest?.("[data-sf-place-path]");
            if (item) {
                controller.actions.openPlaceContextMenu(item.getAttribute("data-sf-place-path") ?? "", event);
            }
        },
        { signal }
    );
}

/**
 * Returns the set of entry paths currently queued for Cut, reusing frozen `EMPTY_STRING_SET` otherwise.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @returns {ReadonlySet<string>}
 */
function buildCutPathsSet(state) {
    if (state.clipboard.mode !== "cut" || state.clipboard.entries.length === 0) {
        return EMPTY_STRING_SET;
    }
    return new Set(state.clipboard.entries.map((entry) => entry.path));
}

/**
 * Mounts the Left panel footer (`?`, view-mode cycle, Sort popover trigger).
 * @param {HTMLElement} container Host container.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {() => void} onMounted Post-mount render callback.
 * @returns {() => void}
 */
function mountLeftFooterSurface(container, documentObject, state, controller, onMounted) {
    const viewController = new AbortController();
    const refs = buildLeftFooterDom(documentObject, state.ui);
    container.replaceChildren(refs.root);
    state.leftFooterRefs = refs;

    refs.helpButton.addEventListener("click", () => {
        if (!controller.isInteractionBlocked()) {
            controller.actions.openShortcutsModal();
        }
    }, { signal: viewController.signal });
    refs.viewModeButton.addEventListener("click", () => {
        if (!controller.isInteractionBlocked()) {
            controller.actions.cycleViewMode();
        }
    }, { signal: viewController.signal });
    refs.sortButton.addEventListener("click", () => {
        if (!controller.isInteractionBlocked()) {
            controller.actions.openSortPopover(refs.sortButton);
        }
    }, { signal: viewController.signal });

    onMounted();
    return trackMountCleanup(state, () => {
        viewController.abort();
        if (state.leftFooterRefs === refs) {
            state.leftFooterRefs = null;
        }
        if (refs.root.parentNode === container) {
            container.replaceChildren();
        }
    });
}

/**
 * Mounts the Left panel (`HOME`, `PINNED`, `DEVICES`, and `VIEWS` Recents/Trash) surface.
 * @param {HTMLElement} container Host container.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {UiPointerDragController} dragController Pointer drag controller for pinned reorder and click suppression.
 * @param {() => void} onMounted Post-mount render callback.
 * @returns {() => void}
 */
function mountLeftPanelSurface(container, documentObject, state, controller, dragController, onMounted) {
    const viewController = new AbortController();
    const refs = buildLeftPanelDom(documentObject, state.ui);
    container.replaceChildren(refs.root);
    state.leftRefs = refs;

    bindSidebarPlaceList(refs.placesList, controller, viewController.signal, dragController);
    bindSidebarPlaceList(refs.pinnedList, controller, viewController.signal, dragController);
    bindSidebarPlaceList(refs.devicesList, controller, viewController.signal, dragController);
    refs.pinnedList?.addEventListener(
        "pointerdown",
        (event) => {
            const pointerEvent = /** @type {PointerEvent} */ (event);
            if (controller.isInteractionBlocked() || pointerEvent.button !== 0) {
                return;
            }
            const pinnedButton = /** @type {HTMLElement | null} */ (
                resolveEventElement(pointerEvent.target)?.closest?.("[data-sf-pinned-path]") ?? null
            );
            const pinnedPath = pinnedButton?.getAttribute("data-sf-pinned-path");
            if (!pinnedPath) {
                return;
            }
            dragController.beginDrag(pointerEvent, {
                items: [pinnedPath],
                label: pinnedButton.textContent?.trim() || pinnedPath,
                sourceElement: pinnedButton,
                sourceZone: "sidebar-pins",
            });
        },
        { signal: viewController.signal }
    );
    refs.viewsList.addEventListener(
        "click",
        (event) => {
            if (dragController.shouldSuppressClick() || controller.isInteractionBlocked()) {
                return;
            }
            const item = resolveEventElement(event.target)?.closest?.("[data-sf-view-kind]");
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
        if (refs.root.parentNode === container) {
            container.replaceChildren();
        }
    });
}

/**
 * Mounts the optional Right panel Details Inspector surface.
 * @param {HTMLElement} container Host container.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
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
            if (controller.isInteractionBlocked()) {
                return;
            }
            const selectElement = /** @type {HTMLSelectElement | null} */ (
                resolveEventElement(event.target)?.closest?.("[data-sf-opens-with]")
            );
            if (selectElement) {
                controller.actions.setInspectorSelectedApp(state.workspace.focusedPaneId, selectElement.value);
            }
        },
        { signal: viewController.signal }
    );
    refs.body.addEventListener(
        "click",
        (event) => {
            if (controller.isInteractionBlocked()) {
                return;
            }
            const openButton = resolveEventElement(event.target)?.closest?.("[data-sf-inspector-open]");
            if (!openButton) {
                return;
            }
            const paneId = state.workspace.focusedPaneId;
            const entry = findVisibleEntry(state.panes[paneId], openButton.getAttribute("data-sf-inspector-open"));
            if (entry) {
                const selectElement = /** @type {HTMLSelectElement | null} */ (
                    refs.body.querySelector("[data-sf-opens-with]")
                );
                const chosenAppId =
                    selectElement && typeof selectElement.value === "string" && selectElement.value.length > 0
                        ? selectElement.value
                        : null;
                controller.actions.menuActions.openEntry(paneId, entry, chosenAppId);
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
        if (refs.root.parentNode === container) {
            container.replaceChildren();
        }
    });
}

/**
 * Mounts the Settings -> Plugin options -> Stratomicon files card.
 * @param {HTMLElement} container Host container.
 * @param {Document} documentObject DOM document factory.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @returns {() => void}
 */
function mountSettingsSurface(container, documentObject, state, controller) {
    const viewController = new AbortController();
    const listenerOptions = { signal: viewController.signal };
    const refs = buildSettingsDom(documentObject, state.ui);
    container.replaceChildren(refs.root);
    state.settingsRefs = refs;
    renderSettingsState(refs, { capabilities: state.capabilities, config: state.config });

    refs.sortSelect.addEventListener("change", () => void controller.actions.setSortBy(refs.sortSelect.value), listenerOptions);
    refs.viewModeSelect.addEventListener("change", () => void controller.actions.setViewMode(refs.viewModeSelect.value), listenerOptions);
    refs.foldersFirstToggle.button.addEventListener("click", () => void controller.actions.setFoldersFirst(refs.foldersFirstToggle.isChecked()), listenerOptions);
    refs.hiddenToggle.button.addEventListener("click", () => void controller.actions.setShowHidden(refs.hiddenToggle.isChecked()), listenerOptions);
    refs.startSplitToggle.button.addEventListener("click", () => void controller.actions.setStartSplit(refs.startSplitToggle.isChecked()), listenerOptions);
    refs.restoreSessionToggle.button.addEventListener("click", () => void controller.actions.setRestoreSession(refs.restoreSessionToggle.isChecked()), listenerOptions);
    refs.resetHiddenButton.addEventListener("click", () => void controller.actions.resetHiddenPlaces(), listenerOptions);

    return trackMountCleanup(state, () => {
        viewController.abort();
        if (state.settingsRefs === refs) {
            state.settingsRefs = null;
        }
        if (refs.root.parentNode === container) {
            container.replaceChildren();
        }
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
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} deps Mount dependencies.
 * @returns {() => void}
 */
function mountViewportPaneSurface(mountContext, deps) {
    const {
        controller, documentObject, dragController, globalObject,
        recentlyMountedPanes, renderPaneOnly, state,
    } = deps;
    const isModernContext =
        mountContext && typeof mountContext === "object" && "container" in mountContext;
    const container = /** @type {HTMLElement} */ (isModernContext ? mountContext.container : mountContext);
    const paneId = /** @type {ViewportPaneId} */ (
        isModernContext && mountContext.paneId === "right" ? "right" : "left"
    );

    const viewController = new AbortController();
    const refs = buildPaneDom(documentObject, state.ui, paneId);
    container.replaceChildren(refs.root);
    state.panes[paneId].refs = refs;

    bindPaneInteractions({
        controller, documentObject, dragController, globalObject,
        paneId, refs, signal: viewController.signal, state,
    });

    controller.syncShellTabs();
    renderPaneOnly(paneId);
    recentlyMountedPanes.add(paneId);
    void Promise.resolve().then(() => recentlyMountedPanes.delete(paneId));
    void controller.refreshPane(paneId);

    return trackMountCleanup(state, () => {
        viewController.abort();
        disposePaneVirtualizer(refs.contentHost);
        if (state.panes[paneId].refs === refs) {
            state.panes[paneId].refs = null;
        }
        if (refs.root.parentNode === container) {
            container.replaceChildren();
        }
    });
}

/**
 * Updates the global status bar item with active pane item count and selection summary.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Current explorer state.
 */
function renderStatusBadge(state) {
    if (!state.statusNode) {
        return;
    }
    const focusedPaneId = state.workspace.focusedPaneId;
    const paneState = state.panes[focusedPaneId];
    const itemCount = paneState.visibleRows.length;
    const selectedCount = paneState.selection.selectedIds.size;
    const modeTag = state.capabilities.mode === "system" ? "System" : "Vault";
    if (selectedCount === 0) {
        state.statusNode.textContent = `Files (${modeTag}): ${itemCount} items`;
        return;
    }
    const selectedEntries = getSelectedEntries(state, focusedPaneId);
    const summary = computeSelectionByteSummary(selectedEntries);
    state.statusNode.textContent =
        summary.fileCount > 0
            ? `Files (${modeTag}): ${selectedCount} selected (${formatFileSize(summary.totalBytes)}) / ${itemCount} items`
            : `Files (${modeTag}): ${selectedCount} selected / ${itemCount} items`;
}

/**
 * Returns `paneState.openWithApps` strictly when it matches the single currently selected entry path.
 * @param {import("./file_browser_state.js").PaneRuntimeState} paneState Pane state.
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
 * Wraps a surface unmount callback so it runs at most once and cleans up automatically on `dispose()`.
 * @param {import("./file_browser_state.js").ExplorerRuntimeState} state Explorer state.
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

/**
 * @typedef {{
 *   controller: import("./file_browser_controller.js").FileExplorerController,
 *   disposers: Array<() => void>,
 *   documentObject: Document,
 *   dragController: UiPointerDragController,
 *   globalObject: Record<string, unknown>,
 *   recentlyMountedPanes: Set<ViewportPaneId>,
 *   renderChromeOnly: () => void,
 *   renderPaneOnly: (paneId: ViewportPaneId) => void,
 *   shell: ShellPluginApi,
 *   state: import("./file_browser_state.js").ExplorerRuntimeState,
 * }} ShellSurfaceDeps
 */
