// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Stefan Stark

/**
 * Tile App Shell single-view window surface, opt-in Left/Right drawers, bottom status strip,
 * cross-window drop-target registration, and header metadata synchronization for
 * `stratomicon-files`.
 */

import { LEFT_DRAWER_VIEW_ID, PLUGIN_ID, RIGHT_DRAWER_VIEW_ID } from "../domain/file_browser_constants.js";
import { computeSelectionByteSummary, formatFileSize } from "../domain/file_browser_formatters.js";
import { getExplorerViewState, resolveWindowShellHeaderMeta } from "../domain/file_browser_model.js";
import {
    findVisibleEntry,
    getSelectedEntries,
    resolvePaneViewMode,
    usesStratomiconFileHandling,
} from "../domain/file_browser_state.js";
import {
    EMPTY_STRING_SET,
    getExplorerStyleScope,
    resolveEventElement,
} from "../domain/file_browser_ui_helpers.js";
import { resolveDisplayedOperation } from "../ops/file_browser_jobs.js";
import {
    buildLeftFooterDom,
    buildLeftPanelDom,
    buildRightInspectorDom,
    renderLeftFooterState,
    renderLeftSidebar,
} from "../views/file_browser_chrome_view.js";
import { disposeInspectorThumbnails, renderDetailsInspector } from "../views/file_browser_inspector_view.js";
import { disposePaneVirtualizer, syncPaneSelectionDom } from "../views/file_browser_pane_content.js";
import { buildPaneDom, renderPane } from "../views/file_browser_pane_view.js";
import { createExplorerCommandManager } from "./file_browser_commands.js";
import { bindPaneInteractions } from "./file_browser_interactions.js";

/** @type {WeakMap<WindowSurfaceRefs, number>} */
const HEADER_ACTIONS_EPOCHS = new WeakMap();

/**
 * Mounts one `files-browser` Tile Window surface (single pane host, bottom status bar, Left Places
 * + footer drawer, Right Details Inspector drawer, cross-window drop target, external OS drop hook,
 * and host-routed Command Palette / Action Registry registrations).
 * @param {WindowSurfaceMountDeps} deps Window mount dependencies.
 * @returns {{ cleanup: () => void }}
 */
export function mountExplorerWindowSurface(deps) {
    const {
        controller, documentObject, dragController, globalObject, onCaptureCloseState = null,
        renderChromeOnly, renderPaneOnly, shell, state,
        transferDrag = null, windowContext,
    } = deps;
    const { container, windowShell } = windowContext;
    const scope = getExplorerStyleScope(state.ui);
    const windowScope = state.ui.dom.createDisposableScope(windowContext.signal ?? null);
    /** @type {Array<() => void>} */
    const disposers = [];

    const surfaceRefs = buildWindowShellDom(documentObject, state.ui, scope);
    container.replaceChildren(surfaceRefs.root);
    state.windowSurfaceRefs = surfaceRefs;
    state.windowShell = windowShell;
    state.windowMounted = true;
    state.statusNode = surfaceRefs.statusSummary;

    windowScope.on(surfaceRefs.operationCancelButton, "click", () => {
        controller.actions.cancelActiveOperation?.();
    });

    windowScope.on(surfaceRefs.statusUndoButton, "click", () => {
        const undoHandler = state.statusUndoHandler;
        if (typeof undoHandler === "function") {
            controller.clearStatusFeedback();
            renderChromeOnly();
            undoHandler();
        }
    });

    const paneCleanup = mountWindowPane({
        container: surfaceRefs.paneHost, controller, documentObject, dragController,
        globalObject, renderPaneOnly, state, transferDrag,
    });
    const commandManager = createExplorerCommandManager({
        controller, shell, signal: windowScope.signal, state,
    });

    const cleanupWindowSurface = () => {
        windowScope.dispose();
        state.windowMounted = false;
        commandManager.dispose();
        paneCleanup();
        for (const disposeEntry of disposers) {
            disposeEntry();
        }
        disposers.length = 0;
        if (state.windowSurfaceRefs === surfaceRefs) {
            state.windowSurfaceRefs = null;
            state.windowShell = null;
            state.statusNode = null;
        }
        if (surfaceRefs.root.parentNode === container) {
            container.replaceChildren();
        }
    };

    try {
        renderStatusChrome(state);
        registerWindowShellHooks({
            controller, disposers, documentObject, dragController,
            onCaptureCloseState, state, transferDrag, windowShell,
        });
        commandManager.start();
    } catch (error) {
        cleanupWindowSurface();
        throw error;
    }

    return {
        cleanup: trackMountCleanup(state, cleanupWindowSurface),
    };
}

/**
 * Re-renders status bar, Left drawer sidebar + footer, and Right drawer Details Inspector.
 * @param {Document} documentObject DOM document factory.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 */
export function renderChromeViews(documentObject, state) {
    renderStatusChrome(state);
    renderLeftDrawerViews(documentObject, state);
    renderRightInspectorView(documentObject, state);
}

/**
 * Re-renders only the Left drawer Places sidebar and footer when mounted.
 * @param {Document} documentObject DOM document factory.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 */
export function renderLeftDrawerViews(documentObject, state) {
    const ui = state.ui;
    if (state.leftRefs) {
        renderLeftSidebar(documentObject, ui, state.leftRefs, {
            activeLocation: state.navigation.location,
            capabilities: state.capabilities,
            places: state.places,
        });
    }
    if (state.leftFooterRefs) {
        renderLeftFooterState(documentObject, ui, state.leftFooterRefs, resolvePaneViewMode(state));
    }
}

/**
 * Re-renders only the Right drawer Details Inspector when mounted.
 * @param {Document} documentObject DOM document factory.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 */
export function renderRightInspectorView(documentObject, state) {
    if (!state.rightInspectorRefs) {
        return;
    }
    const selected = getSelectedEntries(state);
    const paneState = state.pane;
    renderDetailsInspector(documentObject, state.ui, state.rightInspectorRefs.body, {
        capabilities: state.capabilities,
        openWithApps: resolveMatchedOpenWithApps(paneState, selected),
        preview: resolveMatchedInspectorPreview(paneState, selected),
        selectedAppId: paneState.selectedOpenWithAppId,
        selectedEntries: selected,
        thumbnailService: state.thumbnailService ?? null,
        useFileHandling: selected.length === 1 && usesStratomiconFileHandling(selected[0], state),
    });
}

/**
 * Re-renders only the bottom operation progress bar and status strip without touching side drawers.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 */
export function renderStatusChrome(state) {
    renderOperationBar(state);
    renderStatusBar(state);
}

/**
 * Renders the mounted explorer pane when its DOM refs exist.
 * @param {Document} documentObject DOM document factory.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 * @param {Record<string, unknown>} [globalObject] Optional host global object for virtualizer observers.
 */
export function renderMountedPane(documentObject, state, controller, globalObject = undefined) {
    const paneState = state.pane;
    if (!paneState.refs) {
        return;
    }
    const viewState = getExplorerViewState(state.navigation);
    renderPane(documentObject, state.ui, paneState.refs, {
        canGoBack: controller.canGoBack(),
        canGoForward: controller.canGoForward(),
        canGoUp: controller.canGoUp(),
        capabilities: state.capabilities,
        cursorId: paneState.selection.cursorId,
        cutPaths: buildCutPathsSet(state),
        editingAddress: paneState.editingAddress,
        globalObject,
        location: state.navigation.location,
        searchOpen: viewState.searchOpen,
        searchQuery: viewState.searchQuery,
        selectedIds: paneState.selection.selectedIds,
        sortBy: state.config.sortBy,
        sortDirection: state.config.sortDirection,
        thumbnailService: state.thumbnailService ?? null,
        truncated: paneState.truncated,
        viewMode: resolvePaneViewMode(state),
        visibleRows: paneState.visibleRows,
    });
}

/**
 * Synchronizes selection, cursor, and cut classes in place on the mounted pane.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 */
export function syncMountedPaneSelection(state) {
    const paneState = state.pane;
    if (!paneState.refs) {
        return;
    }
    syncPaneSelectionDom(paneState.refs, {
        cursorId: paneState.selection.cursorId,
        cutPaths: buildCutPathsSet(state),
        selectedIds: paneState.selection.selectedIds,
    });
}

/**
 * Synchronizes `windowShell` title, subtitle, badge, and structured header actions.
 * Stratomicon `0.5.0` deduplicates and microtask-coalesces header RPCs in `sandbox_window_shell.js`;
 * `headerActions` binds once per mounted window surface with rejection rollback.
 * @param {import("../domain/file_browser_state.js").ExplorerRuntimeState} state Explorer state.
 * @param {import("./file_browser_controller.js").FileExplorerController} controller Explorer controller.
 */
export function syncWindowShellHeader(state, controller) {
    const windowShell = state.windowShell;
    const refs = state.windowSurfaceRefs;
    if (!windowShell || !refs) {
        return;
    }
    if (!refs.headerActionsBound) {
        const actionsEpoch = (HEADER_ACTIONS_EPOCHS.get(refs) ?? 0) + 1;
        HEADER_ACTIONS_EPOCHS.set(refs, actionsEpoch);
        refs.headerActionsBound = true;
        invokeHeaderRpc(
            () =>
                windowShell.setHeaderActions?.([
                    {
                        icon: "plus",
                        id: `${PLUGIN_ID}-new-window`,
                        onClick: () => controller.actions.openNewWindow(),
                        title: "New Files window",
                    },
                    {
                        icon: "help",
                        id: `${PLUGIN_ID}-shortcuts`,
                        onClick: () => controller.actions.openShortcutsModal(),
                        title: "Keyboard shortcuts (?)",
                    },
                ]),
            () => {
                if (state.windowSurfaceRefs === refs && HEADER_ACTIONS_EPOCHS.get(refs) === actionsEpoch) {
                    refs.headerActionsBound = false;
                }
            }
        );
    }
    if (!state.initialized) {
        return;
    }
    const { subtitle, title } = resolveWindowShellHeaderMeta(
        state.navigation.location,
        state.capabilities,
        state.places
    );
    const badgeText = state.capabilities.mode === "vault" ? "Vault" : null;
    invokeHeaderRpc(() => windowShell.setTitle?.(title));
    invokeHeaderRpc(() => windowShell.setSubtitle?.(subtitle));
    invokeHeaderRpc(() => windowShell.setHeaderBadge?.(badgeText, "info"));
}

function bindSidebarPlaceList(listElement, controller, signal, dragController = null) {
    if (!listElement) {
        return;
    }
    listElement.addEventListener("click", (event) => {
        if (dragController?.shouldSuppressClick() || controller.isInteractionBlocked()) {
            return;
        }
        const item = resolveEventElement(event.target)?.closest?.("[data-sf-place-path]");
        if (item) {
            controller.actions.navigateToPlace(item.getAttribute("data-sf-place-path") ?? "");
        }
    }, { signal });
    listElement.addEventListener("contextmenu", (event) => {
        const item = resolveEventElement(event.target)?.closest?.("[data-sf-place-path]");
        if (item) {
            controller.actions.openPlaceContextMenu(item.getAttribute("data-sf-place-path") ?? "", event);
        }
    }, { signal });
}

function buildCutPathsSet(state) {
    if (state.clipboard.mode !== "cut") {
        return EMPTY_STRING_SET;
    }
    if (Array.isArray(state.clipboard.paths) && state.clipboard.paths.length > 0) {
        return new Set(state.clipboard.paths);
    }
    return state.clipboard.entries.length === 0
        ? EMPTY_STRING_SET
        : new Set(state.clipboard.entries.map((entry) => entry.path));
}

function buildWindowShellDom(documentObject, ui, scope) {
    const uiDom = ui.dom;
    const root = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-window-root": "true" },
        className: scope.className("window-shell"),
    });
    const paneHost = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-pane-host": "true" },
        className: scope.className("pane-host"),
    });
    const operationBar = uiDom.createElement(documentObject, "div", {
        attrs: { "data-sf-operation-bar": "true", role: "status" },
        className: scope.className("operation-bar"),
        hidden: true,
    });
    const operationProgress = ui.components.createProgressBar(documentObject, {
        attrs: { "data-sf-operation-progress": "true" },
        className: scope.className("operation-progress"),
        label: "",
        tone: "accent",
        value: null,
    });
    const operationCancelButton = ui.components.createButton(documentObject, {
        ariaLabel: "Cancel active operation",
        attrs: { "data-sf-operation-cancel": "true" },
        className: scope.className("operation-cancel-btn"),
        label: "Cancel",
        size: "xs",
        title: "Cancel operation (Escape)",
        variant: "default",
    });
    operationBar.append(operationProgress.root, operationCancelButton);
    const statusBar = uiDom.createElement(documentObject, "footer", {
        attrs: { "data-sf-status-bar": "true" },
        className: scope.className("status-bar"),
    });
    const statusSummary = uiDom.createElement(documentObject, "span", {
        attrs: { "data-sf-status-summary": "true" },
        className: "sf-status-text skit-tabular",
    });
    const statusFeedback = uiDom.createElement(documentObject, "span", {
        attrs: { "aria-live": "polite", "data-sf-status-feedback": "true" },
        className: scope.className("status-feedback"),
        hidden: true,
    });
    const statusUndoButton = ui.components.createButton(documentObject, {
        attrs: { "data-sf-status-undo": "true" },
        className: scope.className("status-undo-btn"),
        label: "Undo",
        size: "xs",
        variant: "ghost",
    });
    statusUndoButton.hidden = true;
    statusBar.append(statusSummary, statusFeedback, statusUndoButton);
    root.append(paneHost, operationBar, statusBar);
    return {
        headerActionsBound: false,
        lastOperationCancelDisabled: false,
        lastOperationLabel: "",
        lastOperationTone: /** @type {"accent" | "warn"} */ ("accent"),
        lastOperationVisible: false,
        operationBar,
        operationCancelButton,
        operationProgress,
        paneHost,
        root,
        statusBar,
        statusFeedback,
        statusSummary,
        statusUndoButton,
    };
}

function invokeHeaderRpc(callFn, onFail = null) {
    try {
        const result = callFn();
        if (result && typeof (/** @type {Promise<unknown>} */ (result)).then === "function") {
            void Promise.resolve(result).catch(() => {
                onFail?.();
            });
        }
    } catch {
        onFail?.();
    }
}

function mountCombinedLeftDrawer(container, documentObject, state, controller, dragController, onMounted) {
    const viewScope = state.ui.dom.createDisposableScope();
    const scope = getExplorerStyleScope(state.ui);
    const wrapper = state.ui.dom.createElement(documentObject, "div", {
        className: scope.className("left-drawer-shell"),
    });
    const leftRefs = buildLeftPanelDom(documentObject, state.ui);
    const footerRefs = buildLeftFooterDom(documentObject, state.ui);
    wrapper.append(leftRefs.root, footerRefs.root);
    container.replaceChildren(wrapper);
    state.leftRefs = leftRefs;
    state.leftFooterRefs = footerRefs;

    const signal = viewScope.signal;
    bindSidebarPlaceList(leftRefs.placesList, controller, signal, dragController);
    bindSidebarPlaceList(leftRefs.pinnedList, controller, signal, dragController);
    bindSidebarPlaceList(leftRefs.devicesList, controller, signal, dragController);
    viewScope.on(leftRefs.pinnedList, "pointerdown", (event) => {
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
    });
    viewScope.on(leftRefs.viewsList, "click", (event) => {
        if (dragController.shouldSuppressClick() || controller.isInteractionBlocked()) {
            return;
        }
        const item = resolveEventElement(event.target)?.closest?.("[data-sf-view-kind]");
        if (item) {
            controller.actions.navigateToSpecialView(item.getAttribute("data-sf-view-kind"));
        }
    });

    viewScope.on(footerRefs.helpButton, "click", () => {
        if (!controller.isInteractionBlocked()) {
            controller.actions.openShortcutsModal();
        }
    });
    viewScope.on(footerRefs.viewModeButton, "click", () => {
        if (!controller.isInteractionBlocked()) {
            controller.actions.cycleViewMode();
        }
    });
    viewScope.on(footerRefs.sortButton, "click", () => {
        if (!controller.isInteractionBlocked()) {
            controller.actions.openSortPopover(footerRefs.sortButton);
        }
    });

    onMounted();
    return trackMountCleanup(state, () => {
        viewScope.dispose();
        if (state.leftRefs === leftRefs) {
            state.leftRefs = null;
        }
        if (state.leftFooterRefs === footerRefs) {
            state.leftFooterRefs = null;
        }
        if (wrapper.parentNode === container) {
            container.replaceChildren();
        }
    });
}

function mountRightInspectorSurface(container, documentObject, state, controller, onMounted) {
    const viewScope = state.ui.dom.createDisposableScope();
    const refs = buildRightInspectorDom(documentObject, state.ui);
    container.replaceChildren(refs.root);
    state.rightInspectorRefs = refs;

    viewScope.on(refs.body, "change", (event) => {
        if (controller.isInteractionBlocked()) {
            return;
        }
        const selectElement = /** @type {HTMLSelectElement | null} */ (
            resolveEventElement(event.target)?.closest?.("[data-sf-opens-with]")
        );
        if (selectElement) {
            controller.actions.setInspectorSelectedApp(selectElement.value);
        }
    });
    viewScope.on(refs.body, "click", (event) => {
        if (controller.isInteractionBlocked()) {
            return;
        }
        const openButton = resolveEventElement(event.target)?.closest?.("[data-sf-inspector-open]");
        if (!openButton) {
            return;
        }
        const entry = findVisibleEntry(state.pane, openButton.getAttribute("data-sf-inspector-open"));
        if (!entry) {
            return;
        }
        const selectElement = /** @type {HTMLSelectElement | null} */ (refs.body.querySelector("[data-sf-opens-with]"));
        const chosenAppId =
            selectElement && typeof selectElement.value === "string" && selectElement.value.length > 0
                ? selectElement.value
                : null;
        controller.actions.menuActions.openEntry(entry, chosenAppId);
    });

    onMounted();
    return trackMountCleanup(state, () => {
        viewScope.dispose();
        disposeInspectorThumbnails(refs.body);
        if (state.rightInspectorRefs === refs) {
            state.rightInspectorRefs = null;
        }
        if (refs.root.parentNode === container) {
            container.replaceChildren();
        }
    });
}

function mountWindowPane(deps) {
    const { container, controller, documentObject, dragController, globalObject, renderPaneOnly, state, transferDrag } = deps;
    const viewScope = state.ui.dom.createDisposableScope();
    const refs = buildPaneDom(documentObject, state.ui);
    container.replaceChildren(refs.root);
    state.pane.refs = refs;

    bindPaneInteractions({
        controller, documentObject, dragController, globalObject,
        refs, signal: viewScope.signal, state, transferDrag,
    });
    renderPaneOnly();

    return trackMountCleanup(state, () => {
        viewScope.dispose();
        disposePaneVirtualizer(refs.contentHost);
        if (state.pane.refs === refs) {
            state.pane.refs = null;
        }
        if (refs.root.parentNode === container) {
            container.replaceChildren();
        }
    });
}

function registerWindowShellHooks(deps) {
    const {
        controller, disposers, documentObject, dragController,
        onCaptureCloseState, state, transferDrag, windowShell,
    } = deps;
    if (typeof windowShell?.registerDrawerView === "function") {
        disposers.push(
            windowShell.registerDrawerView("left", {
                default: true,
                icon: "folder",
                id: LEFT_DRAWER_VIEW_ID,
                mount: (drawerContainer) =>
                    mountCombinedLeftDrawer(
                        drawerContainer,
                        documentObject,
                        state,
                        controller,
                        dragController,
                        () => renderLeftDrawerViews(documentObject, state)
                    ),
                order: 10,
                title: "Places",
            })
        );
        disposers.push(
            windowShell.registerDrawerView("right", {
                default: true,
                icon: "file-text",
                id: RIGHT_DRAWER_VIEW_ID,
                mount: (drawerContainer) =>
                    mountRightInspectorSurface(
                        drawerContainer,
                        documentObject,
                        state,
                        controller,
                        () => renderRightInspectorView(documentObject, state)
                    ),
                onActivate: () => state.thumbnailService?.restoreTrimmed({ requireVisible: true }),
                order: 10,
                title: "Details",
            })
        );
    }
    if (transferDrag && typeof windowShell?.registerDropTarget === "function") {
        disposers.push(transferDrag.registerDropTarget(windowShell));
    }
    if (controller.clipboard && typeof windowShell?.registerClipboardTarget === "function") {
        disposers.push(controller.clipboard.registerWindowClipboardTarget(windowShell));
    }
    if (typeof windowShell?.onExternalFileDrop === "function") {
        disposers.push(
            windowShell.onExternalFileDrop((payload) => controller.actions.handleExternalFileDrop(payload))
        );
    }
    if (typeof windowShell?.onCaptureCloseState === "function") {
        disposers.push(
            windowShell.onCaptureCloseState(() =>
                typeof onCaptureCloseState === "function"
                    ? onCaptureCloseState()
                    : controller.captureCloseState()
            )
        );
    }
}

function renderOperationBar(state) {
    const refs = state.windowSurfaceRefs;
    if (!refs) {
        return;
    }
    const displayed = resolveDisplayedOperation(state.activeOperations);
    if (!displayed) {
        if (refs.lastOperationVisible) {
            refs.operationBar.hidden = true;
            refs.lastOperationVisible = false;
        }
        return;
    }
    if (!refs.lastOperationVisible) {
        refs.operationBar.hidden = false;
        refs.lastOperationVisible = true;
    }
    if (refs.lastOperationLabel !== displayed.label) {
        refs.operationProgress.setLabel(displayed.label);
        refs.lastOperationLabel = displayed.label;
    }
    if (refs.lastOperationTone !== displayed.tone) {
        refs.operationProgress.setTone(displayed.tone);
        refs.lastOperationTone = displayed.tone;
    }
    if (refs.lastOperationCancelDisabled !== displayed.cancelRequested) {
        refs.operationCancelButton.disabled = displayed.cancelRequested;
        refs.lastOperationCancelDisabled = displayed.cancelRequested;
    }
}

function renderStatusBar(state) {
    const refs = state.windowSurfaceRefs;
    const summaryNode = refs?.statusSummary ?? state.statusNode;
    if (summaryNode) {
        const paneState = state.pane;
        const itemCount = paneState.visibleRows.length;
        const selectedCount = paneState.selection.selectedIds.size;
        const modeTag = state.capabilities.mode === "system" ? "System" : "Vault";
        if (selectedCount === 0) {
            summaryNode.textContent = `Files (${modeTag}): ${itemCount} items`;
        } else {
            const summary = computeSelectionByteSummary(getSelectedEntries(state));
            summaryNode.textContent =
                summary.fileCount > 0
                    ? `Files (${modeTag}): ${selectedCount} selected (${formatFileSize(summary.totalBytes)}) / ${itemCount} items`
                    : `Files (${modeTag}): ${selectedCount} selected / ${itemCount} items`;
        }
    }
    if (!refs) {
        return;
    }
    if (state.statusMessage && state.statusMessage.text.length > 0) {
        refs.statusFeedback.hidden = false;
        refs.statusFeedback.textContent = state.statusMessage.text;
        refs.statusFeedback.setAttribute("data-sf-tone", state.statusMessage.tone);
    } else {
        refs.statusFeedback.hidden = true;
        refs.statusFeedback.textContent = "";
        refs.statusFeedback.removeAttribute("data-sf-tone");
    }
    refs.statusUndoButton.hidden = typeof state.statusUndoHandler !== "function";
}

function resolveMatchedInspectorPreview(paneState, selectedEntries) {
    return selectedEntries.length === 1 && paneState.inspectorPreviewPath === selectedEntries[0].path
        ? paneState.inspectorPreview
        : null;
}

function resolveMatchedOpenWithApps(paneState, selectedEntries) {
    return selectedEntries.length === 1 && paneState.openWithAppsPath === selectedEntries[0].path
        ? paneState.openWithApps
        : [];
}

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
 *   documentObject: Document,
 *   dragController: UiPointerDragController,
 *   globalObject: Record<string, any>,
 *   onCaptureCloseState?: (() => unknown) | null,
 *   renderChromeOnly: () => void,
 *   renderPaneOnly: () => void,
 *   shell: ShellPluginApi,
 *   state: import("../domain/file_browser_state.js").ExplorerRuntimeState,
 *   transferDrag?: import("./file_browser_transfer_drag.js").ExplorerTransferDragController | null,
 *   windowContext: Readonly<WindowMountContext>,
 * }} WindowSurfaceMountDeps
 */

/**
 * @typedef {{
 *   headerActionsBound: boolean,
 *   lastOperationCancelDisabled: boolean,
 *   lastOperationLabel: string,
 *   lastOperationTone: "accent" | "warn",
 *   lastOperationVisible: boolean,
 *   operationBar: HTMLElement,
 *   operationCancelButton: HTMLButtonElement,
 *   operationProgress: UiProgressBarHandle,
 *   paneHost: HTMLElement,
 *   root: HTMLElement,
 *   statusBar: HTMLElement,
 *   statusFeedback: HTMLElement,
 *   statusSummary: HTMLElement,
 *   statusUndoButton: HTMLButtonElement,
 * }} WindowSurfaceRefs
 */
